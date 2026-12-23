import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { defineTool, readOnlyTool, toolError, writeTool } from '@agnes/plugin-runtime'
import { requireStore } from './workflow.mjs'
import { currentSettings, workflowParts } from './workflow-state.mjs'
import { legacyServiceFor } from './generated/cicd-backend.mjs'

const kind = Symbol.for('TypeBox.Kind')
const workflowName = { [kind]: 'String', type: 'string', minLength: 1, maxLength: 100 }
const identifier = { [kind]: 'String', type: 'string', minLength: 1, maxLength: 64 }
const revisionNumber = { [kind]: 'Integer', type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const planTokenSchema = { [kind]: 'String', type: 'string', pattern: '^[a-f0-9]{64}$' }
const imageReference = { [kind]: 'String', type: 'string', minLength: 1, maxLength: 512 }
const choice = (values) => ({
  [kind]: 'Union',
  anyOf: values.map((value) => ({ [kind]: 'Literal', type: 'string', const: value })),
})
const object = (properties, required = []) => ({
  [kind]: 'Object',
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const stageNames = { source: '获取代码', build: '构建镜像', storage: '存放镜像', deploy: '部署' }
const operations = [
  {
    toolName: 'cicd_workflow_run',
    label: '运行工作流',
    description:
      '按已保存配置执行完整 CI/CD 工作流。先用 cicd_workflow_list 按名称准备完整运行，再传入它返回的 runInput。',
  },
  {
    toolName: 'cicd_image_build',
    mode: 'build',
    label: '只构建镜像',
    description:
      '只取代码、构建并存放镜像。先用 cicd_workflow_list 传配置来源的工作流名称及 mode=build，再传入返回的 runInput。用 cicd_workflow_logs 读取构建结果和镜像标签。',
  },
  {
    toolName: 'cicd_image_deploy',
    mode: 'deploy',
    label: '部署已有镜像',
    description:
      '只部署用户指定的已有镜像。先用 cicd_workflow_list 传配置来源的工作流名称、mode=deploy 和原样的镜像引用 imageRef，再传入返回的 runInput。目标不明确时请询问用户。',
  },
]

function matchingWorkflows(settings, name) {
  return name === undefined
    ? settings.workflows
    : settings.workflows.filter((workflow) => workflow.name.trim() === name.trim())
}


const configLabels = {
  workspace: '项目配置',
  build: '构建配置',
  image: '镜像存储配置',
  environment: '部署配置',
  workflow: '工作流',
}
const collectionFor = {
  workspace: 'workspaces',
  build: 'builds',
  image: 'images',
  environment: 'environments',
  workflow: 'workflows',
}
const errorText = (error) => (error instanceof Error ? error.message : String(error))
const text = (maxLength = 128) => ({ [kind]: 'String', type: 'string', minLength: 1, maxLength })
const looseText = (maxLength = 512) => ({ [kind]: 'String', type: 'string', maxLength })
const int = (minimum, maximum) => ({ [kind]: 'Integer', type: 'integer', minimum, maximum })
const deploymentStateLabel = { running: '运行中', stopped: '已停止', missing: '容器缺失' }

function deploymentLine(row) {
  return `${row.environmentName}（environmentId=${row.environmentId}）：${deploymentStateLabel[row.state] ?? row.state}，工作流=${row.workflowName}，容器=${row.container}，主机=${row.host}${row.url ? `，url=${row.url}` : ''}${row.deployedAt ? `，部署于 ${row.deployedAt}` : ''}${row.stoppedAt ? `，停止于 ${row.stoppedAt}` : ''}`
}

function resolveDeployment(state, ref) {
  const value = String(ref ?? '').trim()
  if (!value) throw new Error('缺少部署环境名称或环境 ID（environment）')
  const deployments = state.deployments ?? []
  const byId = deployments.find((row) => row.environmentId === value)
  if (byId) return byId
  const byName = deployments.filter((row) => row.environmentName === value)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new Error(`部署环境名称「${value}」不唯一，请改用 environmentId`)
  const environment = state.settings.environments.find((row) => row.id === value || row.name === value)
  if (environment)
    throw new Error(`部署环境「${environment.name}」当前没有已部署的服务（请先运行工作流完成部署）`)
  throw new Error(`找不到已部署服务「${value}」，请先调用 cicd_workflow_deployments 查看已部署服务`)
}

function findRow(rows, id, label) {
  const row = rows.find((item) => item.id === id)
  if (!row) throw new Error(`${label}不存在：${id}，请先调用 cicd_workflow_config_list 刷新`)
  return row
}

function resolveRow(rows, ref, label) {
  const value = String(ref ?? '').trim()
  if (!value) throw new Error(`缺少${label}（请传名称或 ID）`)
  const byId = rows.find((item) => item.id === value)
  if (byId) return byId
  const byName = rows.filter((item) => item.name === value)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new Error(`${label}名称「${value}」不唯一，请改用 ID`)
  throw new Error(`找不到${label}「${value}」，请先调用 cicd_workflow_config_list 查看已保存配置`)
}

function resolveHost(runners, ref) {
  const value = String(ref ?? '').trim()
  if (!value || value === 'local' || value === '本机') return 'local'
  const byId = runners.find((item) => item.id === value)
  if (byId) return byId.id
  const byName = runners.filter((item) => item.name === value)
  if (byName.length === 1) return byName[0].id
  if (byName.length > 1) throw new Error(`服务器名称「${value}」不唯一，请改用 ID`)
  const available = runners.map((item) => `${item.name}（${item.id}）`).join('、') || '无'
  throw new Error(`找不到服务器「${value}」；可用值：local 或 ${available}`)
}

function deleteTarget(rows, input, label) {
  if (input.id) {
    const row = rows.find((item) => item.id === input.id)
    if (!row) throw new Error(`${label}不存在：${input.id}，请先调用 cicd_workflow_config_list 刷新`)
    if (input.name && input.name.trim() && input.name.trim() !== row.name)
      throw new Error(`id 与名称不一致：${input.id} 对应的名称为「${row.name}」`)
    return row
  }
  if (!input.name) throw new Error(`请提供要删除的${label}的 name 或 id`)
  return resolveRow(rows, input.name, label)
}

function listText(title, rows, format) {
  if (!rows.length) return `${title}：无`
  return `${title}：\n${rows.map((row) => `- ${format(row)}`).join('\n')}`
}

function result(text, structured) {
  return { content: [{ type: 'text', text }], structured }
}

export function registerWorkflowTools(tools, api) {
  const { runtime, prepareRun, startRun, operations: workflowOps } = api
  // The internal revision also binds SSH credentials. Only a keyed token goes to the model.
  const tokenKey = randomBytes(32)
  const planTokenFor = (revision) => createHmac('sha256', tokenKey).update(revision).digest('hex')
  tools.register(
    defineTool({
      name: 'cicd_workflow_list',
      description:
        '查询新版 CI/CD 工作流及最近运行。执行操作前按精确名称 name 或 workflowId 准备目标。省略 mode 时准备完整运行；只构建传 mode=build；只部署传 mode=deploy 及指定镜像 imageRef。把返回的 runInput 传给 nextTool。名称或目标有歧义时请用户明确。List saved workflows or prepare one exact CI/CD operation.',
      parameters: object({
        name: workflowName,
        workflowId: identifier,
        mode: choice(['build', 'deploy']),
        imageRef: imageReference,
      }),
      meta: readOnlyTool,
      async execute({ name, workflowId, mode, imageRef }, context) {
        context.signal.throwIfAborted()
        if (name !== undefined && workflowId !== undefined) return toolError('请选择按名称或 ID 查询')
        if (mode && name === undefined && workflowId === undefined)
          return toolError('请先明确要使用哪条工作流中的配置')
        if (mode === 'deploy' && !imageRef) return toolError('请指定要部署的镜像标签或 ID')
        if (mode !== 'deploy' && imageRef !== undefined) return toolError('镜像引用只用于部署已有镜像')
        const settings = currentSettings(requireStore(context))
        const rows = workflowId
          ? settings.workflows.filter(({ id }) => id === workflowId)
          : matchingWorkflows(settings, name)
        if (!rows.length) return result('没有找到已保存的 CI/CD 工作流。', { workflows: [] })
        const worker = await runtime.get()
        context.signal.throwIfAborted()
        const latestRuns = new Map()
        for (const run of worker.history()) {
          const key = `${run.workflowId}:${run.mode ?? 'full'}`
          if (!latestRuns.has(key)) latestRuns.set(key, run)
        }
        const workflows = rows.map(({ id, name: workflowName }) => ({
          id,
          name: workflowName,
          latestRun: latestRuns.get(`${id}:full`) ?? null,
          latestBuild: latestRuns.get(`${id}:build`) ?? null,
          latestDeployment: latestRuns.get(`${id}:deploy`) ?? null,
        }))
        const lines = workflows.map(
          ({ id, name, latestRun }) =>
            `${name} (${id})${latestRun ? ` · 最近运行 ${latestRun.id} (${latestRun.state})` : ''}`,
        )
        if (workflows.length !== 1 || (name === undefined && workflowId === undefined))
          return result(lines.join('\n'), { workflows })
        const selected = workflows[0]
        const input = {
          workflowId: selected.id,
          revision: settings.revision,
          ...(mode && { mode }),
          ...(imageRef && { imageRef }),
        }
        try {
          const prepared = await prepareRun(input, context)
          context.signal.throwIfAborted()
          const runInput = {
            workflowId: selected.id,
            name: selected.name,
            revision: settings.revision,
            planToken: planTokenFor(prepared.resourceRevision),
            ...(imageRef && { imageRef }),
          }
          const target = prepared.presentation
          const nextTool = operations.find((operation) => operation.mode === mode).toolName
          return result(
            [
              ...lines,
              `调用 ${nextTool}，参数 ${JSON.stringify(runInput)}`,
              `执行目标 ${JSON.stringify(target)}`,
            ].join('\n'),
            { workflows, runInput, nextTool, target },
          )
        } catch (error) {
          context.signal.throwIfAborted()
          const runError = error instanceof Error ? error.message : '无法准备工作流'
          return result([...lines, runError].join('\n'), { workflows, runError })
        }
      },
    }),
  )

  for (const { toolName, mode, label, description } of operations)
    tools.register(
      defineTool({
        name: toolName,
        description: `${description} 宿主按会话权限处理审批，启动后用同一个 runId 调用只读的 cicd_workflow_logs 等待结果。`,
        parameters: object(
          {
            name: workflowName,
            workflowId: identifier,
            revision: revisionNumber,
            planToken: planTokenSchema,
            ...(mode === 'deploy' && { imageRef: imageReference }),
          },
          ['name', 'workflowId', 'revision', 'planToken', ...(mode === 'deploy' ? ['imageRef'] : [])],
        ),
        meta: {
          isReadOnly: false,
          isDestructive: true,
          isConcurrencySafe: false,
          isOpenWorld: true,
          replay: 'never',
          requiresApproval: 'always',
        },
        async execute({ name, workflowId, revision, planToken, imageRef }, context) {
          context.signal.throwIfAborted()
          try {
            const settings = currentSettings(requireStore(context))
            const selected = settings.workflows.find(({ id }) => id === workflowId)
            if (selected?.name !== name || settings.revision !== revision)
              return toolError('工作流已变化，请重新查询并发起运行')
            const input = { workflowId, revision, ...(mode && { mode }), ...(imageRef && { imageRef }) }
            const prepared = await prepareRun(input, context)
            if (planTokenFor(prepared.resourceRevision) !== planToken)
              return toolError('工作流目标已变化，请重新查询并发起运行')
            const outcome = await startRun(input, context, prepared.resourceRevision)
            return outcome.ok
              ? result(
                  `${label}已启动，配置来自「${name}」。运行 ID ${outcome.runId}。请用这个 runId 调 cicd_workflow_logs，等待最终状态后汇报。`,
                  outcome,
                )
              : toolError(outcome.error)
          } catch (error) {
            context.signal.throwIfAborted()
            return toolError(error instanceof Error ? error.message : '工作流未能启动')
          }
        },
      }),
    )

  tools.register(
    defineTool({
      name: 'cicd_workflow_logs',
      description:
        '只读查询 CI/CD 运行结果。默认等待当前运行完成或最多 20 秒，传 waitSeconds=0 可立即查询。仍在运行时，只需用同一个 runId 再调用本工具等待。向用户汇报时，以 source、commit、image、containerName、containerId 字段为准，缺字段时省略。部署失败时汇报 recovery 里的旧服务恢复结果。stage 可用于筛选阶段日志。',
      parameters: object(
        {
          runId: identifier,
          stage: choice(Object.keys(stageNames)),
          waitSeconds: { [kind]: 'Integer', type: 'integer', minimum: 0, maximum: 30 },
        },
        ['runId'],
      ),
      meta: readOnlyTool,
      async execute({ runId, stage, waitSeconds = 20 }, context) {
        context.signal.throwIfAborted()
        const started = Date.now()
        const worker = await runtime.get()
        const deadline = Math.min(
          started + (context.timeoutMs ?? 30_000),
          context.turnTimeLimit?.deadlineAt ?? Infinity,
        )
        const waitMs = Math.max(0, Math.min(waitSeconds * 1000, deadline - Date.now() - 1000))
        const run = await worker.waitForRun(runId, waitMs, context.signal)
        context.signal.throwIfAborted()
        if (!run) return toolError('找不到该次工作流运行记录，请从工作流列表核对运行 ID')
        const {
          id, workflowName, mode, state, startedAt, finishedAt, url, error, stages, image, imageId,
          source, commit, containerName, containerId, recovery,
        } = run
        const details = stages.filter((item) => !stage || item.name === stage)
        return result(
          [
            `${workflowName ?? 'CI/CD 工作流'} · ${state}`,
            source?.kind === 'github' && `GitHub 仓库 ${source.repository}（${source.ref}）`,
            source?.kind === 'local' && `本地源码 ${source.directory}`,
            commit && `Git 提交 ${commit}`,
            image && `镜像 ${image}`,
            containerName && `本次部署容器 ${containerName}`,
            containerId && `本次部署容器 ID ${containerId}`,
            url,
            error,
            recovery,
            state === 'running' && '运行尚未结束。继续等待时，再用同一个 runId 调用 cicd_workflow_logs。',
            ...details.map(
              ({ name, state, log }) => `${stageNames[name]} · ${state}${log ? `\n${log}` : ''}`,
            ),
          ]
            .filter(Boolean)
            .join('\n\n'),
          {
            id,
            state,
            startedAt,
            stages: details,
            ...(workflowName && { workflowName }),
            ...(mode && { mode }),
            ...(image && { image }),
            ...(imageId && { imageId }),
            ...(source && { source }),
            ...(commit && { commit }),
            ...(containerName && { containerName }),
            ...(containerId && { containerId }),
            ...(finishedAt && { finishedAt }),
            ...(url && { url }),
            ...(error && { error }),
            ...(recovery && { recovery }),
          },
        )
      },
    }),
  )

  // ---- read-only diagnostics -------------------------------------------------

  tools.register(
    defineTool({
      name: 'cicd_workflow_config_list',
      description:
        'Read all saved CI/CD configurations with the current revision: workspace (project source), build, image storage, deployment environment, workflows, SSH runners (no credentials), deployed services and DevOps platform connection status (no token). Call this before creating, updating or deleting anything to obtain exact IDs, names and revision. / 读取已保存的 CI/CD 配置与当前 revision（项目、构建、镜像存储、部署环境、工作流、SSH Runner 摘要、已部署服务与平台连接状态，不含凭据）；创建、修改或删除前先调用以取得准确 ID、名称与 revision。',
      parameters: object({}, []),
      meta: readOnlyTool,
      async execute(_input, context) {
        try {
          const state = await workflowOps.state({}, context)
          const settings = state.settings
          const status = legacyServiceFor(context).configStatus()
          const workspaces = settings.workspaces.map(({ id, name, value }) => ({
            id,
            name,
            kind: value?.kind ?? 'local',
            ...(value?.kind === 'github'
              ? { repository: value.repository, ref: value.ref }
              : { directory: value?.directory ?? '' }),
          }))
          const builds = settings.builds.map(({ id, name, value }) => ({
            id,
            name,
            host: value?.host ?? '',
            context: value?.context ?? '',
            dockerfile: value?.dockerfile ?? '',
          }))
          const images = settings.images.map(({ id, name, value }) => ({
            id,
            name,
            kind: value?.kind ?? 'local',
            imageName: value?.name ?? '',
            ...(value?.kind === 'server' ? { host: value.host } : {}),
            ...(value?.kind === 'registry' ? { registry: value.registry } : {}),
          }))
          const environments = settings.environments.map((environment) => ({ ...environment }))
          const workflows = settings.workflows.map((row) => ({
            id: row.id,
            name: row.name,
            ...workflowParts(row),
            environment: row.environment,
          }))
          const platform = {
            cloudReady: status.cloudReady,
            hasToken: status.hasToken,
            ...(status.endpoint && { endpoint: status.endpoint }),
            ...(status.account && { account: status.account }),
            ...(status.registryHost && { registryHost: status.registryHost }),
            localReady: status.localReady,
            local: status.local,
          }
          const deployments = state.deployments ?? []
          const data = {
            revision: settings.revision,
            workspaces,
            builds,
            images,
            environments,
            workflows,
            runners: state.runners,
            deployments,
            platform,
          }
          const lines = [
            `CI/CD 配置（revision=${settings.revision}）。修改或删除时请使用此 revision。`,
            listText(
              '项目配置',
              workspaces,
              (row) =>
                `${row.name}（id=${row.id}）：${row.kind === 'github' ? `${row.repository}@${row.ref}` : row.directory}`,
            ),
            listText(
              '构建配置',
              builds,
              (row) =>
                `${row.name}（id=${row.id}）：host=${row.host}，context=${row.context}，dockerfile=${row.dockerfile}`,
            ),
            listText(
              '镜像存储配置',
              images,
              (row) =>
                `${row.name}（id=${row.id}）：${row.kind}，镜像名=${row.imageName}${row.host ? `，host=${row.host}` : ''}${row.registry ? `，registry=${row.registry}` : ''}`,
            ),
            listText(
              '部署配置',
              environments,
              (row) =>
                `${row.name}（id=${row.id}）：host=${row.host}，${row.bind}:${row.port} → 容器 ${row.containerPort}${row.url ? `，url=${row.url}` : ''}${row.healthPath ? `，healthPath=${row.healthPath}` : ''}`,
            ),
            listText(
              '工作流',
              workflows,
              (row) =>
                `${row.name}（id=${row.id}）：workspace=${row.workspace}，build=${row.build}，image=${row.image}，environment=${row.environment}`,
            ),
            listText(
              'SSH Runner',
              state.runners,
              (row) => `${row.name}（id=${row.id}）：${row.host}，指纹${row.verified ? '已确认' : '未确认'}`,
            ),
            listText('已部署服务', deployments, deploymentLine),
            `平台接入：${platform.cloudReady ? `已连接 ${platform.endpoint}（账号 ${platform.account}）` : '未连接（请在 CI/CD 页面「平台接入」配置）'}；本机工作区：${platform.localReady ? platform.local.workspaceRoot : '未配置'}`,
          ]
          return result(lines.join('\n'), data)
        } catch (error) {
          return toolError(`读取 CI/CD 配置失败：${errorText(error)}`)
        }
      },
    }),
  )

  // ---- deployed service lifecycle and container logs --------------------------

  tools.register(
    defineTool({
      name: 'cicd_workflow_deployments',
      description:
        'List deployed services per deployment environment: environment name/ID, workflow, state (running/stopped/missing), host, container, access URL and timestamps. Read-only; no approval. / 列出各部署环境的已部署服务（环境名称/ID、所属工作流、运行状态 running/stopped/missing、主机、容器、访问地址与时间）。只读，无需审批。',
      parameters: object({}, []),
      meta: readOnlyTool,
      async execute(_input, context) {
        try {
          const state = await workflowOps.state({}, context)
          const deployments = state.deployments ?? []
          const lines = deployments.length
            ? deployments.map((row) => `- ${deploymentLine(row)}`)
            : ['当前没有已部署的服务。运行工作流完成部署后，可在这里查看并启动、关闭或读取容器日志。']
          return result([`已部署服务（${deployments.length} 个）：`, ...lines].join('\n'), { deployments })
        } catch (error) {
          return toolError(`读取已部署服务失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_service_stop',
      description:
        'Stop an already deployed service container (docker stop, keeping the container and image so it can be started again). Target is a deployment environment by name or environmentId. Every call requires a separate person confirmation even in Full access sessions. / 关闭已部署服务的容器（docker stop，保留容器与镜像，可稍后重新启动）；按部署环境名称或 environmentId 指定目标；每次调用即使完全访问会话也需人工单独确认。',
      parameters: object({ environment: text(128) }, ['environment']),
      meta: { ...writeTool, isOpenWorld: true, outward: true },
      async execute({ environment }, context) {
        try {
          const state = await workflowOps.state({}, context)
          const deployment = resolveDeployment(state, environment)
          const outcome = await workflowOps.stop({ environmentId: deployment.environmentId }, context)
          if (!outcome?.ok) return toolError(`关闭服务失败：${outcome?.error ?? '未知错误'}`)
          return result(
            `已关闭服务「${outcome.deployment.environmentName}」的部署容器 ${outcome.deployment.container}（容器与镜像保留，可用 cicd_workflow_service_start 重新启动）。`,
            outcome,
          )
        } catch (error) {
          return toolError(`关闭服务失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_service_start',
      description:
        'Start a stopped deployed service container again (docker start) and briefly wait for its health check when configured. Target is a deployment environment by name or environmentId. / 重新启动已关闭的部署服务容器（docker start），配置了健康检查时会短暂等待就绪；按部署环境名称或 environmentId 指定目标。',
      parameters: object({ environment: text(128) }, ['environment']),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ environment }, context) {
        try {
          const state = await workflowOps.state({}, context)
          const deployment = resolveDeployment(state, environment)
          const outcome = await workflowOps.start({ environmentId: deployment.environmentId }, context)
          if (!outcome?.ok) return toolError(`启动服务失败：${outcome?.error ?? '未知错误'}`)
          const summary = outcome.warning
            ? `已启动服务「${outcome.deployment.environmentName}」（容器 ${outcome.deployment.container}），但请注意：${outcome.warning}`
            : `已启动服务「${outcome.deployment.environmentName}」（容器 ${outcome.deployment.container}），当前状态：运行中。`
          return result(summary, outcome)
        } catch (error) {
          return toolError(`启动服务失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_container_logs',
      description:
        'Read the container output logs of a deployed service (docker logs) for a deployment environment by name or environmentId. Supports tail lines (default 200, max 2000) and optional since (e.g. 30m or an RFC3339 timestamp). Works for running and stopped containers while the container still exists. Read-only; no approval. / 读取已部署服务容器的输出日志（docker logs）；按部署环境名称或 environmentId 指定，支持 tail 行数（默认 200，最大 2000）与可选 since（如 30m 或 RFC3339 时间）；容器仍存在时运行中或已停止都可读取。只读，无需审批。',
      parameters: object(
        { environment: text(128), tail: int(1, 2000), since: text(64) },
        ['environment'],
      ),
      meta: readOnlyTool,
      async execute({ environment, tail, since }, context) {
        try {
          const state = await workflowOps.state({}, context)
          const deployment = resolveDeployment(state, environment)
          const outcome = await workflowOps.logs(
            {
              environmentId: deployment.environmentId,
              ...(tail !== undefined && { tail }),
              ...(since && { since }),
            },
            context,
          )
          if (!outcome?.ok) return toolError(`读取容器日志失败：${outcome?.error ?? '未知错误'}`)
          const label = deploymentStateLabel[outcome.state] ?? outcome.state
          const logs = String(outcome.logs ?? '').slice(-30_000)
          const summary = logs
            ? `服务「${deployment.environmentName}」容器 ${outcome.container}（状态：${label}，最近 ${outcome.tail ?? tail ?? 200} 行）：\n${logs}`
            : `服务「${deployment.environmentName}」容器 ${outcome.container}（状态：${label}）暂无日志输出。`
          return result(summary, {
            environmentId: deployment.environmentId,
            environmentName: deployment.environmentName,
            container: outcome.container,
            state: outcome.state,
            tail: outcome.tail ?? tail ?? 200,
            logs,
          })
        } catch (error) {
          return toolError(`读取容器日志失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_quota',
      description:
        'Read DevOps platform connection status and quota usage (repositories, build concurrency, deployment replicas). Never returns the token. / 查询 DevOps 平台连接状态与配额（仓库、构建并发、部署副本），不返回令牌。',
      parameters: object({}, []),
      meta: readOnlyTool,
      async execute(_input, context) {
        try {
          const service = legacyServiceFor(context)
          const status = service.configStatus()
          const platform = {
            cloudReady: status.cloudReady,
            hasToken: status.hasToken,
            ...(status.endpoint && { endpoint: status.endpoint }),
            ...(status.account && { account: status.account }),
          }
          if (!status.cloudReady)
            return result('DevOps 平台尚未配置，无法读取平台配额。请通过 CI/CD 页面「平台接入」连接。', {
              platform,
              quota: null,
            })
          const quota = await service.quota()
          return result(
            `平台配额：仓库 ${quota.repos.used}/${quota.repos.limit}，构建并发 ${quota.buildConcurrency.used}/${quota.buildConcurrency.limit}（排队 ${quota.buildConcurrency.queued}），部署副本 ${quota.deployReplicas.used}/${quota.deployReplicas.limit}。`,
            { platform, quota },
          )
        } catch (error) {
          return toolError(`查询平台配额失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_docker',
      description:
        'Check whether Docker is available on the AGH machine and return its engine version. / 检查本机 Docker 是否可用并返回引擎版本。',
      parameters: object({}, []),
      meta: readOnlyTool,
      async execute(_input, context) {
        try {
          const outcome = await workflowOps.docker({}, context)
          if (outcome?.error) return result(`本机 Docker 不可用：${outcome.error}`, outcome)
          return result(`本机 Docker 可用：${outcome.version}`, outcome)
        } catch (error) {
          return toolError(`检查本机 Docker 失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_preflight',
      description:
        'Preflight a workflow source and build: check that the local directory or GitHub repository is readable and that the Dockerfile and build context exist. Local directories must already be saved as a workspace configuration. / 预检工作流代码来源与构建配置：检查本地目录或 GitHub 仓库、Dockerfile 与构建目录是否存在；本地目录需先保存为项目配置。',
      parameters: object(
        {
          kind: choice(['local', 'github']),
          directory: text(1024),
          repository: text(512),
          ref: text(128),
          context: text(512),
          dockerfile: text(512),
        },
        ['kind'],
      ),
      meta: readOnlyTool,
      async execute(input, context) {
        try {
          const source =
            input.kind === 'local'
              ? { kind: 'local', directory: (input.directory ?? '').trim() }
              : {
                  kind: 'github',
                  repository: (input.repository ?? '').trim(),
                  ref: (input.ref ?? '').trim(),
                }
          const build = {
            host: 'local',
            context: (input.context ?? '.').trim(),
            dockerfile: (input.dockerfile ?? 'Dockerfile').trim(),
          }
          const outcome = await workflowOps.preflight({ source, build }, context)
          const errors = Object.entries(outcome?.errors ?? {})
          if (!errors.length)
            return result('预检通过：代码来源、Dockerfile 与构建目录均可用。', { ok: true, errors: {} })
          return result(
            `预检发现问题：\n${errors.map(([key, message]) => `- ${key}：${message}`).join('\n')}`,
            { ok: false, errors: outcome.errors },
          )
        } catch (error) {
          return toolError(`预检失败：${errorText(error)}`)
        }
      },
    }),
  )

  // ---- typed configuration writes (approval by host; full access allows) -------

  function registerPartSave({ kindName, toolName, description, parameters, build }) {
    const label = configLabels[kindName]
    tools.register(
      defineTool({
        name: toolName,
        description,
        parameters,
        meta: writeTool,
        async execute(input, context) {
          try {
            const state = await workflowOps.state({}, context)
            const part = build(input, state)
            const outcome = await workflowOps.part(
              { revision: input.revision, configuration: { kind: kindName, part } },
              context,
            )
            if (!outcome?.ok) return toolError(`${label}保存失败：${outcome?.error ?? '未知错误'}`)
            return result(
              `${label}「${part.name}」已保存（id=${part.id}，当前 revision=${outcome.settings.revision}）。`,
              { id: part.id, name: part.name, revision: outcome.settings.revision },
            )
          } catch (error) {
            return toolError(`${label}保存失败：${errorText(error)}`)
          }
        },
      }),
    )
  }

  registerPartSave({
    kindName: 'workspace',
    toolName: 'cicd_workflow_workspace_save',
    description:
      'Create or update a workspace (project source) configuration: local directory or GitHub repository. Pass id to update an existing configuration (unspecified fields keep their saved values); omit id to create a new one. Requires the current revision from cicd_workflow_config_list. / 新建或修改项目配置（本地目录或 GitHub 仓库）：更新时传 id（未填字段保留已保存值），新建时不传 id；需传 cicd_workflow_config_list 返回的当前 revision。',
    parameters: object(
      {
        revision: revisionNumber,
        id: identifier,
        name: workflowName,
        kind: choice(['local', 'github']),
        directory: text(1024),
        repository: text(512),
        ref: text(128),
      },
      ['revision', 'kind'],
    ),
    build(input, { settings }) {
      const existing = input.id ? findRow(settings.workspaces, input.id, '项目配置') : undefined
      const name = (input.name ?? existing?.name ?? '').trim()
      if (!name) throw new Error('缺少项目配置名称 name')
      const previous = existing?.value?.kind === input.kind ? existing.value : undefined
      const value =
        input.kind === 'local'
          ? { kind: 'local', directory: (input.directory ?? previous?.directory ?? '').trim() }
          : {
              kind: 'github',
              repository: (input.repository ?? previous?.repository ?? '').trim(),
              ref: (input.ref ?? previous?.ref ?? '').trim(),
            }
      return { id: existing?.id ?? randomUUID(), name, value }
    },
  })

  registerPartSave({
    kindName: 'build',
    toolName: 'cicd_workflow_build_save',
    description:
      'Create or update a build configuration: build machine host (local or SSH runner name/ID), build context directory and Dockerfile path. Pass id to update. Requires the current revision from cicd_workflow_config_list. / 新建或修改构建配置：构建机器 host（local 或 SSH Runner 名称/ID）、构建目录 context、Dockerfile 路径；更新时传 id；需传 cicd_workflow_config_list 返回的当前 revision。',
    parameters: object(
      {
        revision: revisionNumber,
        id: identifier,
        name: workflowName,
        host: text(128),
        context: text(512),
        dockerfile: text(512),
      },
      ['revision'],
    ),
    build(input, { settings, runners }) {
      const existing = input.id ? findRow(settings.builds, input.id, '构建配置') : undefined
      const name = (input.name ?? existing?.name ?? '').trim()
      if (!name) throw new Error('缺少构建配置名称 name')
      const hostRef = input.host ?? existing?.value?.host
      if (!hostRef) throw new Error('缺少构建机器 host（local 或 SSH Runner 名称/ID）')
      return {
        id: existing?.id ?? randomUUID(),
        name,
        value: {
          host: resolveHost(runners, hostRef),
          context: (input.context ?? existing?.value?.context ?? '.').trim(),
          dockerfile: (input.dockerfile ?? existing?.value?.dockerfile ?? 'Dockerfile').trim(),
        },
      }
    },
  })

  registerPartSave({
    kindName: 'image',
    toolName: 'cicd_workflow_image_save',
    description:
      'Create or update an image storage configuration: kind local (local Docker), server (SSH runner Docker, host required) or registry (registry prefix required), plus the image name (imageName, lowercase, e.g. web-app). Pass id to update. Requires the current revision from cicd_workflow_config_list. / 新建或修改镜像存储配置：kind 为 local、server（需 host）或 registry（需 registry 前缀），镜像名称用 imageName（小写，如 web-app）；更新时传 id；需传 cicd_workflow_config_list 返回的当前 revision。',
    parameters: object(
      {
        revision: revisionNumber,
        id: identifier,
        name: workflowName,
        kind: choice(['local', 'server', 'registry']),
        imageName: text(160),
        host: text(128),
        registry: text(240),
      },
      ['revision', 'kind'],
    ),
    build(input, { settings, runners }) {
      const existing = input.id ? findRow(settings.images, input.id, '镜像存储配置') : undefined
      const name = (input.name ?? existing?.name ?? '').trim()
      if (!name) throw new Error('缺少镜像存储配置名称 name')
      const previous = existing?.value?.kind === input.kind ? existing.value : undefined
      const imageName = (input.imageName ?? previous?.name ?? '').trim()
      if (!imageName) throw new Error('缺少镜像名称 imageName（小写，例如 web-app）')
      const value = { kind: input.kind, name: imageName }
      if (input.kind === 'server') {
        const hostRef = input.host ?? previous?.host
        if (!hostRef) throw new Error('镜像存放在 SSH 服务器时必须提供 host')
        value.host = resolveHost(runners, hostRef)
      }
      if (input.kind === 'registry') {
        value.registry = (input.registry ?? previous?.registry ?? '').trim()
        if (!value.registry)
          throw new Error('镜像推送到仓库时必须提供 registry，例如 ghcr.io/example-org')
      }
      return { id: existing?.id ?? randomUUID(), name, value }
    },
  })

  tools.register(
    defineTool({
      name: 'cicd_workflow_environment_save',
      description:
        'Create or update a deployment environment: deployment machine host (local or SSH runner name/ID), bind address, exposed port, container port, optional access URL and health path. Pass id to update (omitted fields keep saved values). Requires the current revision from cicd_workflow_config_list. / 新建或修改部署配置：部署机器 host（local 或 SSH Runner 名称/ID）、监听地址、对外端口、容器端口，可选访问地址与健康检查路径；更新时传 id（未填字段保留已保存值）；需传 cicd_workflow_config_list 返回的当前 revision。',
      parameters: object(
        {
          revision: revisionNumber,
          id: identifier,
          name: workflowName,
          host: text(128),
          bind: choice(['127.0.0.1', '0.0.0.0']),
          port: int(1, 65535),
          containerPort: int(1, 65535),
          url: looseText(512),
          healthPath: looseText(256),
        },
        ['revision'],
      ),
      meta: writeTool,
      async execute(input, context) {
        try {
          const state = await workflowOps.state({}, context)
          const settings = state.settings
          const existing = input.id ? findRow(settings.environments, input.id, '部署配置') : undefined
          const name = (input.name ?? existing?.name ?? '').trim()
          if (!name) throw new Error('缺少部署配置名称 name')
          const hostRef = input.host ?? existing?.host
          if (!hostRef) throw new Error('缺少部署机器 host（local 或 SSH Runner 名称/ID）')
          const port = input.port ?? existing?.port
          const containerPort = input.containerPort ?? existing?.containerPort
          if (port === undefined || containerPort === undefined)
            throw new Error('缺少端口 port 或 containerPort')
          const environment = {
            id: existing?.id ?? randomUUID(),
            name,
            host: resolveHost(state.runners, hostRef),
            bind: input.bind ?? existing?.bind ?? '127.0.0.1',
            port: Number(port),
            containerPort: Number(containerPort),
            url: (input.url ?? existing?.url ?? '').trim(),
            healthPath: (input.healthPath ?? existing?.healthPath ?? '').trim(),
          }
          const outcome = await workflowOps.environment(
            { revision: input.revision, environment },
            context,
          )
          if (!outcome?.ok) return toolError(`部署配置保存失败：${outcome?.error ?? '未知错误'}`)
          return result(
            `部署配置「${environment.name}」已保存（id=${environment.id}，当前 revision=${outcome.settings.revision}）。`,
            { id: environment.id, name: environment.name, revision: outcome.settings.revision },
          )
        } catch (error) {
          return toolError(`部署配置保存失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_save',
      description:
        'Create or update a workflow that combines a workspace, build, image storage and deployment environment. Each part may be given by name or ID; pass id to update an existing workflow (omitted parts keep their saved values). Requires the current revision from cicd_workflow_config_list. / 新建或修改工作流：组合项目配置、构建配置、镜像存储配置与部署配置（各配置可传名称或 ID）；更新时传 id（未填项保留已保存值）；需传 cicd_workflow_config_list 返回的当前 revision。',
      parameters: object(
        {
          revision: revisionNumber,
          id: identifier,
          name: workflowName,
          workspace: text(128),
          build: text(128),
          image: text(128),
          environment: text(128),
        },
        ['revision'],
      ),
      meta: writeTool,
      async execute(input, context) {
        try {
          const state = await workflowOps.state({}, context)
          const settings = state.settings
          const existing = input.id ? findRow(settings.workflows, input.id, '工作流') : undefined
          const name = (input.name ?? existing?.name ?? '').trim()
          if (!name) throw new Error('缺少工作流名称 name')
          const previous = existing ? workflowParts(existing) : {}
          const pick = (partKind, field, rows) => {
            const ref = input[field] ?? previous[partKind]
            if (!ref) throw new Error(`缺少${configLabels[partKind]}（${field}）`)
            return resolveRow(rows, ref, configLabels[partKind]).id
          }
          const environmentRef = input.environment ?? existing?.environment
          if (!environmentRef) throw new Error('缺少部署配置（environment）')
          const workflow = {
            id: existing?.id ?? randomUUID(),
            name,
            workspace: pick('workspace', 'workspace', settings.workspaces),
            build: pick('build', 'build', settings.builds),
            image: pick('image', 'image', settings.images),
            environment: resolveRow(settings.environments, environmentRef, configLabels.environment).id,
          }
          const outcome = await workflowOps.manage({ revision: input.revision, workflow }, context)
          if (!outcome?.ok) return toolError(`工作流保存失败：${outcome?.error ?? '未知错误'}`)
          return result(
            `工作流「${workflow.name}」已保存（id=${workflow.id}，当前 revision=${outcome.settings.revision}）。`,
            { id: workflow.id, name: workflow.name, workflow, revision: outcome.settings.revision },
          )
        } catch (error) {
          return toolError(`工作流保存失败：${errorText(error)}`)
        }
      },
    }),
  )

  tools.register(
    defineTool({
      name: 'cicd_workflow_cancel',
      description:
        'Cancel an in-flight CI/CD workflow run (abort build/deploy) by its runId. Only works while the run is still running; to stop or close an already deployed service, use cicd_workflow_service_stop instead. / 取消正在进行中的 CI/CD 工作流运行（中止构建/部署）；仅对运行中的 runId 有效，已部署服务的关闭请改用 cicd_workflow_service_stop。',
      parameters: object({ runId: identifier }, ['runId']),
      meta: { ...writeTool, isOpenWorld: true },
      async execute({ runId }, context) {
        try {
          const outcome = await workflowOps.cancel({ runId }, context)
          if (!outcome?.ok)
            return toolError(
              `无法取消该运行：${outcome?.error ?? '该工作流不在运行中'}。若运行已结束且服务已部署，请使用 cicd_workflow_service_stop 关闭已部署服务。`,
            )
          return result(
            `已请求停止运行 ${runId}。请调用 cicd_workflow_logs（同一个 runId）确认最终状态。`,
            { runId, ...outcome },
          )
        } catch (error) {
          return toolError(`停止运行失败：${errorText(error)}`)
        }
      },
    }),
  )

  // ---- typed deletes: person approval every time (outward checkpoint) + confirmName ----

  function registerDelete({ kindName, toolName, description }) {
    const label = configLabels[kindName]
    const collection = collectionFor[kindName]
    tools.register(
      defineTool({
        name: toolName,
        description: `${description} After approval, the tool asks the person to type the exact saved name in a question form and waits up to 60 seconds; the delete runs only when the typed name matches exactly. Every call is confirmed by a person separately even in full-access sessions. Blocked while the item is referenced. / 删除${label}：审批后会弹出名称输入确认，需人工在 60 秒内输入与当前名称完全一致的文字才会执行；每次调用即使在完全访问会话下也需要人工单独确认；仍被引用时无法删除。`,
        parameters: object({ id: identifier, name: text(128) }, []),
        meta: { ...writeTool, isOpenWorld: true, outward: true, requiresUser: true },
        async execute(input, context) {
          try {
            const state = await workflowOps.state({}, context)
            const rows = state.settings[collection]
            const row = deleteTarget(rows, input, label)
            const check = await workflowOps.removal({ kind: kindName, id: row.id }, context)
            if (check.references?.length)
              return toolError(
                `无法删除${label}「${check.name}」：仍被引用：${check.references.join('；')}。请先解除引用或结束相关运行。`,
              )
            if (!context.tools || typeof context.tools.invoke !== 'function')
              return toolError(`当前会话无法弹出名称确认输入框，删除${label}「${check.name}」已取消（未执行）。`)
            let typed
            try {
              const asked = await context.tools.invoke(
                'ask_user_question',
                {
                  timeoutMs: 60000,
                  context: `即将删除${label}「${check.name}」（id=${row.id}）。此操作仅删除本地配置记录，不可撤销。`,
                  questions: [
                    {
                      id: 'confirmName',
                      label: '输入名称确认',
                      question: `请输入要删除的${label}完整名称以确认删除：`,
                    },
                  ],
                },
                { signal: context.signal },
              )
              if (asked?.isError)
                return toolError(
                  `无法弹出名称确认输入框，删除${label}「${check.name}」已取消（未执行）：${asked?.content?.[0]?.text ?? '确认提问不可用'}`,
                )
              const details = asked?.details && typeof asked.details === 'object' ? asked.details : undefined
              const answers =
                details?.answers && typeof details.answers === 'object' ? details.answers : undefined
              const answer = answers?.confirmName
              typed =
                typeof answer === 'string'
                  ? answer.trim()
                  : Array.isArray(answer) && typeof answer[0] === 'string'
                    ? answer[0].trim()
                    : undefined
            } catch (error) {
              context.signal.throwIfAborted()
              return toolError(
                `无法弹出名称确认输入框，删除${label}「${check.name}」已取消（未执行）：${errorText(error)}`,
              )
            }
            if (!typed)
              return toolError(
                `未在 60 秒内收到名称确认，删除${label}「${check.name}」已取消（未执行）。请重新发起删除。`,
              )
            if (typed !== check.name)
              return toolError(
                `名称不匹配：你输入的是「${typed}」，需要与当前名称「${check.name}」完全一致；删除已取消（未执行）。`,
              )
            const fresh = await workflowOps.removal({ kind: kindName, id: row.id }, context)
            if (fresh.name !== check.name)
              return toolError(
                `删除对象名称已变化（当前为「${fresh.name}」），删除已取消，请重新发起删除。`,
              )
            if (fresh.references?.length)
              return toolError(
                `无法删除${label}「${fresh.name}」：仍被引用：${fresh.references.join('；')}。请先解除引用或结束相关运行。`,
              )
            const outcome = await workflowOps.remove(
              { revision: fresh.revision, kind: kindName, id: row.id },
              context,
            )
            if (!outcome?.ok)
              return toolError(`删除${label}「${check.name}」失败：${outcome?.error ?? '未知错误'}`)
            return result(
              `已删除${label}「${check.name}」（id=${row.id}，当前 revision=${outcome.settings.revision}）。`,
              { id: row.id, name: check.name, revision: outcome.settings.revision },
            )
          } catch (error) {
            return toolError(`删除${label}失败：${errorText(error)}`)
          }
        },
      }),
    )
  }

  registerDelete({
    kindName: 'workspace',
    toolName: 'cicd_workflow_workspace_delete',
    description: 'Delete a workspace (project source) configuration.',
  })
  registerDelete({
    kindName: 'build',
    toolName: 'cicd_workflow_build_delete',
    description: 'Delete a build configuration.',
  })
  registerDelete({
    kindName: 'image',
    toolName: 'cicd_workflow_image_delete',
    description: 'Delete an image storage configuration.',
  })
  registerDelete({
    kindName: 'environment',
    toolName: 'cicd_workflow_environment_delete',
    description: 'Delete a deployment environment.',
  })
  registerDelete({
    kindName: 'workflow',
    toolName: 'cicd_workflow_delete',
    description: 'Delete a saved workflow.',
  })
}
