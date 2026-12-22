import { createHmac, randomBytes } from 'node:crypto'
import { defineTool, readOnlyTool, toolError } from '@agnes/plugin-runtime'
import { requireStore } from './workflow.mjs'
import { currentSettings } from './workflow-state.mjs'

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

function result(text, structured) {
  return { content: [{ type: 'text', text }], structured }
}

export function registerWorkflowTools(tools, { runtime, prepareRun, startRun }) {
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
}
