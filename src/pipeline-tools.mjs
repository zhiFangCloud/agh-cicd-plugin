import { Type } from '@sinclair/typebox'
import { defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { compilePipeline, TERMINAL_RUN_STATES } from './pipeline-definition.mjs'
import { maskPipeline, restorePipelineSecrets, safeRunner } from './pipeline-store.mjs'

const AnyObject = Type.Object({}, { additionalProperties: true })
// Host 用 isJsonValue 校验工具结果：structured 里出现 undefined 字段会被判为非法 ToolResult（E_ENVELOPE）。
const plainJson = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const textResult = (text, structured) => {
  const clean = plainJson(structured)
  return clean === undefined
    ? { content: [{ type: 'text', text }] }
    : { content: [{ type: 'text', text }], structured: clean }
}
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))

function resolvePipeline(data, { pipelineId, name }) {
  if (pipelineId) {
    const pipeline = data.getPipeline(pipelineId)
    if (!pipeline) throw new Error('流水线不存在或已被删除')
    return pipeline
  }
  if (!name) throw new Error('请提供 pipelineId 或 name')
  const matches = data.listPipelines().filter((item) => item.name === name.trim())
  if (!matches.length) throw new Error(`没有找到名为「${name}」的流水线，请先用 cicd_pipeline_list 查询`)
  if (matches.length > 1) throw new Error('存在多条同名流水线，请使用 pipelineId')
  return matches[0]
}

// 免审批的运行状态接口只返回安全摘要；节点原始 stdout/body/content 等完整输出统一走需审批的 cicd_run_logs。
const BRIEF_OUTPUT_KEYS = ['image', 'url', 'host', 'port', 'container', 'status', 'ok', 'path', 'bytes', 'objectKey', 'action']
function briefOutputs(outputs) {
  if (!outputs || typeof outputs !== 'object') return undefined
  const picked = {}
  for (const key of BRIEF_OUTPUT_KEYS) {
    if (outputs[key] !== undefined) picked[key] = outputs[key]
  }
  return Object.keys(picked).length ? picked : undefined
}

function runBrief(run) {
  return {
    id: run.id,
    pipelineId: run.pipelineId,
    pipelineName: run.pipelineName,
    state: run.state,
    startedAt: run.startedAt,
    ...(run.finishedAt !== undefined && { finishedAt: run.finishedAt }),
    ...(run.error !== undefined && { error: run.error }),
    nodes: (run.nodes ?? []).map((node) => {
      const outputs = briefOutputs(node.outputs)
      return {
        id: node.id,
        name: node.name,
        type: node.type,
        state: node.state,
        ...(node.attempts !== undefined && { attempts: node.attempts }),
        ...(node.durationMs !== undefined && { durationMs: node.durationMs }),
        ...(node.error !== undefined && { error: node.error }),
        ...(outputs !== undefined && { outputs }),
      }
    }),
    approvals: (run.approvals ?? []).map((approval) => ({
      id: approval.id,
      nodeName: approval.nodeName,
      message: approval.message,
      status: approval.status,
    })),
    ...(Array.isArray(run.notifications) &&
      run.notifications.length > 0 && {
        notifications: run.notifications.map((item) => ({
          event: item.event,
          channelName: item.channelName,
          channelType: item.channelType,
          ok: item.ok,
          sentAt: item.sentAt,
          ...(item.detail !== undefined && { detail: item.detail }),
          ...(item.error !== undefined && { error: item.error }),
        })),
      }),
  }
}

function runText(run) {
  const lines = [
    `运行 ${run.id}（流水线「${run.pipelineName}」，状态 ${run.state}，开始 ${run.startedAt}${run.finishedAt ? `，结束 ${run.finishedAt}` : ''}）`,
  ]
  for (const node of run.nodes ?? []) {
    const extras = [
      node.attempts > 1 ? `第 ${node.attempts} 次尝试` : '',
      node.durationMs !== undefined ? `${(node.durationMs / 1000).toFixed(1)}s` : '',
      node.error ? `错误：${node.error}` : '',
      node.outputs?.image ? `镜像：${node.outputs.image}` : '',
      node.outputs?.url ? `地址：${node.outputs.url}` : '',
    ]
      .filter(Boolean)
      .join('，')
    lines.push(`- [${node.type}] ${node.name}：${node.state}${extras ? `（${extras}）` : ''}`)
  }
  for (const approval of run.approvals ?? []) {
    if (approval.status === 'pending')
      lines.push(`待审批：${approval.nodeName}（approvalId=${approval.id}）—— ${approval.message}`)
  }
  if (run.error) lines.push(`错误：${run.error}`)
  return lines.join('\n')
}

export function registerPipelineTools(tools, api) {
  const { runtime } = api
  const worker = () => runtime.get()
  const dataOf = async () => (await worker()).data

  tools.register(
    defineTool({
      name: 'cicd_pipeline_list',
      description: 'List CI/CD pipelines with basic info and latest run. / 列出平台保存的流水线（阶段/节点数量、最近一次运行）。',
      parameters: Type.Object({}, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute(_input, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const data = workerApi.data
          const latest = new Map()
          for (const summary of workerApi.history()) {
            if (!latest.has(summary.pipelineId)) latest.set(summary.pipelineId, summary)
          }
          const pipelines = data.listPipelines().map((pipeline) => ({
            id: pipeline.id,
            name: pipeline.name,
            description: pipeline.description,
            source: pipeline.source,
            stages: pipeline.stages.map((stage) => ({ name: stage.name, nodes: stage.nodes.map((node) => ({ name: node.name, type: node.type })) })),
            updatedAt: pipeline.updatedAt,
            latestRun: latest.get(pipeline.id) ?? null,
          }))
          if (!pipelines.length)
            return textResult('当前没有保存的流水线。可在 CI/CD 页面新建，或用 cicd_pipeline_save 保存。', { pipelines })
          const text = pipelines
            .map((item) => {
              const nodeCount = item.stages.reduce((sum, stage) => sum + stage.nodes.length, 0)
              return `${item.name}（id=${item.id}）· ${item.stages.length} 个阶段 / ${nodeCount} 个节点${item.latestRun ? ` · 最近运行 ${item.latestRun.id} (${item.latestRun.state})` : ''}`
            })
            .join('\n')
          return textResult(text, { pipelines })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_pipeline_get',
      description: 'Get one pipeline full definition by id or exact name. / 读取一条流水线的完整定义。',
      parameters: Type.Object(
        { pipelineId: Type.Optional(Type.String({ maxLength: 128 })), name: Type.Optional(Type.String({ maxLength: 100 })) },
        { additionalProperties: false },
      ),
      meta: readOnlyTool,
      async execute(input, context) {
        context.signal.throwIfAborted()
        try {
          const data = await dataOf()
          const pipeline = maskPipeline(resolvePipeline(data, input))
          return textResult(JSON.stringify(pipeline, null, 2).slice(0, 24_000), { pipeline })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_pipeline_validate',
      description:
        'Validate a pipeline draft (stages, nodes, params, dependsOn, expressions, runner/environment references) without saving. / 校验流水线草稿定义，返回错误列表。',
      parameters: Type.Object({ pipeline: AnyObject }, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute({ pipeline }, context) {
        context.signal.throwIfAborted()
        try {
          const data = await dataOf()
          const existing = typeof pipeline?.id === 'string' && pipeline.id ? data.getPipeline(pipeline.id) : null
          const compiled = compilePipeline(restorePipelineSecrets(pipeline, existing), {
            runners: data.readRunners(),
            notificationChannels: data.readNotificationChannels(),
          })
          const text = compiled.errors.length
            ? compiled.errors.map((item) => `${item.path ? `${item.path}: ` : ''}${item.message}`).join('\n')
            : `校验通过：${compiled.nodes.length} 个节点。`
          return textResult(text, {
            errors: compiled.errors,
            nodes: compiled.nodes.map((node) => ({ id: node.id, name: node.name, type: node.type, dependsOn: node.dependsOn })),
          })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_pipeline_save',
      description:
        'Create or update a pipeline definition. Omit pipeline.id to create; include existing id (and current revision) to update. Pass the full stages/nodes structure. / 保存流水线定义（新建不带 id，更新带 id 与 revision）。',
      parameters: Type.Object({ pipeline: AnyObject }, { additionalProperties: false }),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ pipeline }, context) {
        context.signal.throwIfAborted()
        try {
          const data = await dataOf()
          if (typeof pipeline?.id === 'string' && pipeline.id) {
            const existing = data.getPipeline(pipeline.id)
            if (existing && pipeline.revision !== undefined && pipeline.revision !== existing.revision)
              return toolError('流水线已在另一处修改，请先用 cicd_pipeline_get 重新读取后再更新')
          }
          const saved = data.savePipeline(pipeline)
          const masked = maskPipeline(saved)
          return textResult(`已保存流水线「${saved.name}」（id=${saved.id}，revision=${saved.revision}）。`, { pipeline: masked })
        } catch (error) {
          context.signal.throwIfAborted()
          const details = error?.errors?.length
            ? `：\n${error.errors.map((item) => `${item.path ? `${item.path}: ` : ''}${item.message}`).join('\n')}`
            : ''
          return toolError(`${errorMessage(error)}${details}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_pipeline_delete',
      description: 'Delete a saved pipeline by id or exact name. / 删除流水线（有运行进行中时会被阻止）。',
      parameters: Type.Object(
        { pipelineId: Type.Optional(Type.String({ maxLength: 128 })), name: Type.Optional(Type.String({ maxLength: 100 })) },
        { additionalProperties: false },
      ),
      meta: { ...writeTool, isOpenWorld: false },
      async execute(input, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const data = workerApi.data
          const pipeline = resolvePipeline(data, input)
          const busy = workerApi
            .activeRunIds()
            .map((runId) => workerApi.status(runId))
            .some((run) => run?.pipelineId === pipeline.id)
          if (busy) return toolError('该流水线有运行正在进行，请先取消或等待结束')
          data.deletePipeline(pipeline.id)
          return textResult(`已删除流水线「${pipeline.name}」。`, { deleted: pipeline.id })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_pipeline_run',
      description:
        'Trigger a pipeline run manually by id or exact name, optionally passing variables values. Returns runId; use cicd_run_wait / cicd_run_status to follow it. / 手动触发流水线运行。',
      parameters: Type.Object(
        {
          pipelineId: Type.Optional(Type.String({ maxLength: 128 })),
          name: Type.Optional(Type.String({ maxLength: 100 })),
          variables: Type.Optional(Type.Record(Type.String(), Type.String())),
        },
        { additionalProperties: false },
      ),
      meta: { ...writeTool, isOpenWorld: true },
      async execute(input, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const pipeline = resolvePipeline(workerApi.data, input)
          const started = workerApi.start(pipeline.id, input.variables ?? {})
          return textResult(
            `已触发流水线「${pipeline.name}」运行：runId=${started.runId}。用 cicd_run_wait 等待结束或 cicd_run_status 查询状态；如遇审批节点用 cicd_run_approve 批准或拒绝。`,
            { ...started, pipelineId: pipeline.id, pipelineName: pipeline.name },
          )
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_run_status',
      description: 'Show a run status with node states, outputs and pending approvals. Omit runId for the latest run. / 查看运行状态与各节点结果。',
      parameters: Type.Object({ runId: Type.Optional(Type.String({ maxLength: 128 })) }, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute({ runId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const data = workerApi.data
          const id = runId ?? data.listRunIds()[0]
          if (!id) return toolError('当前还没有运行记录')
          const run = workerApi.status(id) ?? data.readRun(id)
          if (!run) return toolError('运行不存在或已被删除')
          return textResult(runText(run), { run: runBrief(run) })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_run_wait',
      description:
        'Wait up to 90 seconds for a run to reach a terminal state (succeeded/failed/cancelled/unknown). Returns settled=false when still running or waiting for approval. / 等待运行结束（单次最多 90 秒）。',
      parameters: Type.Object(
        { runId: Type.String({ minLength: 1, maxLength: 128 }), waitSeconds: Type.Optional(Type.Integer({ minimum: 5, maximum: 90 })) },
        { additionalProperties: false },
      ),
      meta: readOnlyTool,
      async execute({ runId, waitSeconds }, context) {
        const workerApi = await worker()
        const data = workerApi.data
        const budget = Math.min(Math.max(Math.trunc(waitSeconds ?? 60) || 60, 5), 90)
        const deadline = Date.now() + budget * 1000
        let run = null
        for (;;) {
          context.signal.throwIfAborted()
          run = workerApi.status(runId) ?? data.readRun(runId)
          if (run && TERMINAL_RUN_STATES.has(run.state)) break
          if (Date.now() + 1500 > deadline) break
          await new Promise((resolve) => setTimeout(resolve, 1500))
        }
        if (!run) return toolError('运行不存在或已被删除')
        const settled = TERMINAL_RUN_STATES.has(run.state)
        const text = `${runText(run)}${settled ? '' : '\n仍在进行中：继续调用 cicd_run_wait，或等待审批/处理。'}`
        return textResult(text, { settled, run: runBrief(run) })
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_run_logs',
      description: 'Read node logs of a run, optionally filtered by node name or id. / 查看运行日志，可按节点名称或 ID 过滤。',
      parameters: Type.Object(
        { runId: Type.String({ minLength: 1, maxLength: 128 }), node: Type.Optional(Type.String({ maxLength: 100 })) },
        { additionalProperties: false },
      ),
      meta: { ...readOnlyTool, requiresApproval: 'always' },
      async execute({ runId, node }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const data = workerApi.data
          const run = workerApi.status(runId) ?? data.readRun(runId)
          if (!run) return toolError('运行不存在或已被删除')
          const nodes = node ? run.nodes.filter((item) => item.id === node || item.name === node) : run.nodes
          if (!nodes.length) return toolError('没有找到指定节点')
          const logs = nodes.map((item) => ({
            nodeId: item.id,
            nodeName: item.name,
            state: item.state,
            log: item.log ?? '',
          }))
          const text = logs
            .map((item) => `[${item.nodeName} · ${item.state}]\n${item.log || '(无日志)'}`)
            .join('\n\n')
            .slice(-32_000)
          return textResult(text, { logs })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_run_cancel',
      description: 'Cancel an active run. / 取消正在进行的运行。',
      parameters: Type.Object({ runId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ runId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const outcome = workerApi.cancel(runId)
          if (!outcome.ok) return toolError(outcome.error ?? '取消失败')
          return textResult(`已请求取消运行 ${runId}，稍后用 cicd_run_status 或 cicd_run_wait 确认最终状态。`, outcome)
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_run_approve',
      description:
        'Approve or reject a pending approval node in a run. Omit approvalId when there is exactly one pending approval. / 批准或拒绝运行中的审批节点。',
      parameters: Type.Object(
        {
          runId: Type.String({ minLength: 1, maxLength: 128 }),
          approvalId: Type.Optional(Type.String({ maxLength: 128 })),
          decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
          note: Type.Optional(Type.String({ maxLength: 500 })),
        },
        { additionalProperties: false },
      ),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ runId, approvalId, decision, note }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const run = workerApi.data.readRun(runId)
          if (!run) return toolError('运行不存在或已被删除')
          const pending = (run.approvals ?? []).filter((item) => item.status === 'pending')
          const target = approvalId
            ? pending.find((item) => item.id === approvalId)
            : pending.length === 1
              ? pending[0]
              : undefined
          if (!target)
            return toolError(
              pending.length
                ? `当前有多个待审批项，请指定 approvalId：${pending.map((item) => `${item.nodeName}(${item.id})`).join('、')}`
                : '当前没有待处理的审批',
            )
          const outcome = workerApi.approve(runId, target.id, decision, note)
          if (!outcome.ok) return toolError(outcome.error ?? '审批失败')
          return textResult(
            `已${decision === 'approve' ? '批准' : '拒绝'}节点「${target.nodeName}」的审批（approvalId=${target.id}）。用 cicd_run_wait 查看后续结果。`,
            outcome,
          )
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_runner_list',
      description: 'List configured SSH Runner hosts (without credentials). / 列出已配置的 Runner 机器。',
      parameters: Type.Object({}, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute(_input, context) {
        context.signal.throwIfAborted()
        try {
          const data = await dataOf()
          const runners = data.readRunners().map(safeRunner)
          const text = runners.length
            ? runners
                .map(
                  (runner) =>
                    `${runner.name}（id=${runner.id}）：${runner.username}@${runner.host}:${runner.port}，${runner.authType === 'key' ? '私钥' : '密码'}认证，${runner.verified ? '指纹已确认' : '指纹未确认'}${runner.jump ? `，经跳板机 ${runner.jump.host}` : ''}`,
                )
                .join('\n')
            : '当前没有配置 Runner 机器，请在 CI/CD 页面「配置」中添加并验证。'
          return textResult(text, { runners })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_environment_list',
      description: 'List deployment environments. / 列出部署环境配置。',
      parameters: Type.Object({}, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute(_input, context) {
        context.signal.throwIfAborted()
        try {
          const data = await dataOf()
          const environments = data.readEnvironments()
          const text = environments
            .map(
              (env) =>
                `${env.name}（id=${env.id}）：${env.host === 'local' ? '本机 Docker' : `Runner(${env.host})`}，${env.bind}:${env.port} -> ${env.containerPort}${env.healthPath ? `，健康检查 ${env.healthPath}` : ''}`,
            )
            .join('\n')
          return textResult(text || '当前没有部署环境配置', { environments })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_list',
      description: 'List deployed services for every environment. Pass refresh=true to check live container state. / 查看各部署环境当前服务。',
      parameters: Type.Object({ refresh: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute({ refresh }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const deployments = await workerApi.deployments(Boolean(refresh))
          const text = deployments.length
            ? deployments
                .map(
                  (item) =>
                    `${item.environmentName}（${item.environmentId}）：${item.state}，镜像 ${item.image ?? '-'}，容器 ${item.container}${item.url ? `，地址 ${item.url}` : ''}`,
                )
                .join('\n')
            : '当前没有已部署的服务。'
          return textResult(text, { deployments })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_history',
      description: 'Read deployment history for an environment. / 查看部署环境的版本历史。',
      parameters: Type.Object({ environmentId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute({ environmentId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const history = workerApi.deploymentHistory(environmentId)
          const text = history.items.length
            ? history.items
                .map(
                  (item) =>
                    `${item.deploymentId}${item.deploymentId === history.currentDeploymentId ? '（当前）' : ''}：${item.kind === 'rollback' ? '回滚' : '部署'}，镜像 ${item.imageRef ?? item.image ?? '-'}，时间 ${item.deployedAt ?? '-'}，健康 ${item.healthStatus ?? '-'}`,
                )
                .join('\n')
            : '暂无部署历史。'
          return textResult(text, history)
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_health',
      description: 'Run a read-only health check for a deployed service. / 检查已部署服务的健康状态（只读）。',
      parameters: Type.Object({ environmentId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
      meta: readOnlyTool,
      async execute({ environmentId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const result = await workerApi.healthCheck(environmentId, { signal: context.signal })
          if (!result.ok) return toolError(result.error ?? '健康检查失败')
          const check = result.check
          const text = `环境 ${environmentId} 健康检查：${check.result}，容器状态 ${check.containerStatus ?? check.state}${check.http ? `，HTTP ${check.http.path} ${check.http.ok ? '通过' : '失败'}` : ''}${check.error ? `，错误：${check.error}` : ''}`
          return textResult(text, { check, history: result.history })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_rollback',
      description: 'Roll back an environment to a deployment history entry (image switch only). / 将部署环境回滚到指定历史版本。',
      parameters: Type.Object(
        { environmentId: Type.String({ minLength: 1, maxLength: 128 }), deploymentId: Type.String({ minLength: 1, maxLength: 128 }) },
        { additionalProperties: false },
      ),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ environmentId, deploymentId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const result = await workerApi.rollback(environmentId, deploymentId, { signal: context.signal })
          if (!result.ok) return toolError(result.error ?? '回滚失败')
          return textResult(
            `已回滚环境 ${environmentId} 到版本 ${deploymentId}，新容器 ${result.deployment.container}。`,
            { deployment: result.deployment, history: result.history },
          )
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_stop',
      description: 'Stop the deployed service container of an environment (keeps container and image). / 关闭部署环境的服务容器。',
      parameters: Type.Object({ environmentId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ environmentId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const result = await workerApi.stopDeployment(environmentId, { signal: context.signal })
          if (!result.ok) return toolError(result.error ?? '关闭失败')
          return textResult(`已停止环境 ${environmentId} 的服务容器。`, { deployment: result.deployment })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_deployment_start',
      description: 'Start a previously stopped service container of an environment. / 重新启动已关闭的服务容器。',
      parameters: Type.Object({ environmentId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ environmentId }, context) {
        context.signal.throwIfAborted()
        try {
          const workerApi = await worker()
          const result = await workerApi.startDeployment(environmentId, { signal: context.signal })
          if (!result.ok) return toolError(result.error ?? '启动失败')
          return textResult(`已启动环境 ${environmentId} 的服务容器。`, { deployment: result.deployment })
        } catch (error) {
          context.signal.throwIfAborted()
          return toolError(errorMessage(error))
        }
      },
    }),
  )
}

export { textResult }
