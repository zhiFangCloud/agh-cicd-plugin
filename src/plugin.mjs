import { readFileSync } from 'node:fs'
import {
  PIPELINE_SERVICES,
  PIPELINE_RUNTIME_ID,
} from './pipeline-contract.mjs'
import { compilePipeline } from './pipeline-definition.mjs'
import { startPipelineRuntime } from './pipeline-engine.mjs'
import {
  deleteEnvironment,
  deleteNotificationChannel,
  deletePipeline,
  deleteRunner,
  ensureSchema,
  getPipeline,
  importLegacyResources,
  listPipelines,
  maskPipeline,
  normalizeRunnerInput,
  pipelineSummary,
  readEnvironments,
  readNotificationChannels,
  readRunners,
  readRun,
  restorePipelineSecrets,
  safeNotificationChannel,
  safeRunner,
  saveEnvironment,
  saveNotificationChannel,
  savePipeline,
  saveRunner,
} from './pipeline-store.mjs'

function pluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : ''
  } catch {
    return ''
  }
}

const workflowRuntimeCapability = {
  id: PIPELINE_RUNTIME_ID,
  scope: 'profile',
  artifact: { kind: 'in-process' },
  healthPath: '/health',
  listeners: [],
  startupTimeoutMs: 10_000,
  shutdownTimeoutMs: 5000,
  apiVersion: '1.0.0',
  requires: [],
}

export { workflowRuntimeCapability }

function messageOf(error) {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object') {
    for (const key of ['message', 'reason', 'error']) {
      if (typeof error[key] === 'string' && error[key]) return error[key]
    }
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error)
}

async function testRunnerConnection(store, input, options = {}) {
  const runners = readRunners(store)
  const existing = typeof input?.id === 'string' ? runners.find((runner) => runner.id === input.id) : undefined
  if (input?.id && !existing) return { ok: false, verified: false, error: '机器不存在或已被删除' }
  let candidate
  try {
    candidate = normalizeRunnerInput(input, existing)
  } catch (error) {
    return { ok: false, verified: false, error: messageOf(error) }
  }
  if (existing) {
    const addressChanged =
      candidate.host !== existing.host || candidate.port !== existing.port || candidate.username !== existing.username
    const jumpChanged =
      (existing.jump?.host ?? '') !== (candidate.jump?.host ?? '') ||
      (existing.jump?.port ?? 0) !== (candidate.jump?.port ?? 0) ||
      (existing.jump?.username ?? '') !== (candidate.jump?.username ?? '')
    if (addressChanged || jumpChanged)
      return {
        ok: false,
        verified: false,
        error: '测试已保存的机器时不能修改连接地址或跳板机；请先保存配置并重新确认主机指纹',
      }
    if (
      existing.fingerprint !== undefined &&
      (options.expectedFingerprint !== undefined || candidate.fingerprint !== existing.fingerprint)
    )
      return { ok: false, verified: false, error: '不得覆盖已保存的主机指纹' }
    if (
      existing.jump?.fingerprint !== undefined &&
      (options.expectedJumpFingerprint !== undefined || candidate.jump?.fingerprint !== existing.jump.fingerprint)
    )
      return { ok: false, verified: false, error: '不得覆盖已保存的跳板机主机指纹' }
  }
  const expected = options.expectedFingerprint ?? candidate.fingerprint
  const expectedJump = candidate.jump ? options.expectedJumpFingerprint ?? candidate.jump.fingerprint : undefined
  const { Ssh2Transport } = await import('./generated/cicd-backend.mjs')
  const transport = new Ssh2Transport()
  let session
  try {
    session = await transport.connect(candidate, expected, expectedJump)
    const fingerprint = session.fingerprint
    const jumpFingerprint = session.jumpFingerprint
    const targetVerified = expected !== undefined && fingerprint === expected
    const jumpVerified = candidate.jump === undefined || (expectedJump !== undefined && jumpFingerprint === expectedJump)
    const verified = targetVerified && jumpVerified
    const docker = await session.exec('docker version --format "{{.Server.Version}}"', { timeoutMs: 15_000 })
    if (docker.code !== 0 || !docker.stdout.trim())
      return {
        ok: true,
        fingerprint,
        ...(jumpFingerprint ? { jumpFingerprint } : {}),
        verified,
        error: `Runner 上 Docker 不可用：${(docker.stderr || docker.stdout).trim().split('\n')[0] || 'docker version 失败'}`,
      }
    return {
      ok: true,
      fingerprint,
      ...(jumpFingerprint ? { jumpFingerprint } : {}),
      verified,
      dockerVersion: docker.stdout.trim(),
    }
  } catch (error) {
    if (error && typeof error === 'object' && error.actual && (error.role === 'runner' || error.role === 'jump')) {
      return error.role === 'jump'
        ? { ok: false, verified: false, jumpFingerprint: error.actual, error: messageOf(error) }
        : { ok: false, verified: false, fingerprint: error.actual, error: messageOf(error) }
    }
    return { ok: false, verified: false, error: messageOf(error) }
  } finally {
    session?.close()
  }
}

export function registerPlugin(ctx) {
  // 每个注册闭包只绑定当前 profile 的托管运行时存储，避免同进程多 profile 互相串读。
  let runtimeStore = null
  let legacyChecked = false
  const storeOf = (context) => {
    const store = runtimeStore ?? context?.store
    if (!store) throw new Error('CI/CD 配置存储不可用')
    if (runtimeStore && !legacyChecked && context?.store && context.store !== runtimeStore) {
      legacyChecked = true
      importLegacyResources(runtimeStore, context.store)
    }
    return store
  }

  const runtime = ctx.profileRuntime.register({
    id: PIPELINE_RUNTIME_ID,
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    defaultConfig: {},
    async start(init) {
      ensureSchema(init.store)
      runtimeStore = init.store
      return startPipelineRuntime(init)
    },
  })

  const operations = {
    async state(_input, context) {
      const store = storeOf(context)
      const worker = await runtime.get()
      context.signal.throwIfAborted()
      // 列表只返回摘要与脱敏后的字段，避免超过输出上限以及明文暴露流水线密钥。
      const pipelines = listPipelines(store).map(pipelineSummary)
      const environments = readEnvironments(store)
      const runners = readRunners(store).map(safeRunner)
      const notificationChannels = readNotificationChannels(store).map(safeNotificationChannel)
      const deployments = await worker.deployments(false)
      // 宿主对 query 输出做纯 JSON 校验（不允许 undefined），这里统一清洗一次。
      return JSON.parse(
        JSON.stringify({
          ok: true,
          version: pluginVersion(),
          pipelines,
          environments,
          runners,
          notificationChannels,
          deployments,
          runHistory: worker.history().slice(0, 30),
        }),
      )
    },
    async 'pipeline.get'({ id }, context) {
      const store = storeOf(context)
      await runtime.get()
      const pipeline = getPipeline(store, id)
      if (!pipeline) throw new Error('流水线不存在或已被删除')
      return { ok: true, pipeline: maskPipeline(pipeline) }
    },
    async 'pipeline.validate'({ pipeline }, context) {
      const store = storeOf(context)
      await runtime.get()
      // 页面/工具读取到的已保存流水线可能含脱敏占位，先用已保存的旧值还原再校验。
      const existing = typeof pipeline?.id === 'string' && pipeline.id ? getPipeline(store, pipeline.id) : null
      const compiled = compilePipeline(restorePipelineSecrets(pipeline, existing), {
        runners: readRunners(store),
        notificationChannels: readNotificationChannels(store),
      })
      return {
        ok: true,
        errors: compiled.errors,
        graph: compiled.graph,
        pipeline: maskPipeline(compiled.pipeline),
        nodes: compiled.nodes.map((node) => ({
          id: node.id,
          name: node.name,
          type: node.type,
          dependsOn: node.dependsOn,
        })),
      }
    },
    async 'pipeline.save'({ pipeline }, context) {
      const store = storeOf(context)
      await runtime.get()
      if (typeof pipeline?.id === 'string' && pipeline.id) {
        const existing = getPipeline(store, pipeline.id)
        if (existing && pipeline.revision !== undefined && pipeline.revision !== existing.revision)
          return { ok: false, error: '流水线已在另一窗口修改，请重新加载后再保存' }
      }
      const saved = savePipeline(store, pipeline)
      return { ok: true, pipeline: maskPipeline(saved), errors: [] }
    },
    async 'pipeline.delete'({ id }, context) {
      const store = storeOf(context)
      const worker = await runtime.get()
      const active = worker
        .activeRunIds()
        .map((runId) => worker.status(runId))
        .filter((run) => run?.pipelineId === id)
      if (active.length) return { ok: false, error: '该流水线有运行正在进行，请先取消或等待结束' }
      deletePipeline(store, id)
      return { ok: true }
    },
    async 'pipeline.run'({ pipelineId, variables }, context) {
      const worker = await runtime.get()
      context.signal.throwIfAborted()
      const started = worker.start(pipelineId, variables ?? {})
      return { ok: true, ...started }
    },
    async 'run.status'({ runId }, context) {
      const store = storeOf(context)
      const run = readRun(store, runId)
      if (!run) throw new Error('运行不存在或已被删除')
      return { ok: true, run }
    },
    async 'run.list'({ limit }, context) {
      const worker = await runtime.get()
      const count = Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 20))
      return JSON.parse(JSON.stringify({ ok: true, runs: worker.history().slice(0, count) }))
    },
    async 'run.cancel'({ runId }) {
      const worker = await runtime.get()
      return worker.cancel(runId)
    },
    async 'run.approve'({ runId, approvalId, decision, note }) {
      const worker = await runtime.get()
      return worker.approve(runId, approvalId, decision, note)
    },
    async 'runner.save'({ runner }, context) {
      const store = storeOf(context)
      const saved = saveRunner(store, runner)
      return { ok: true, runner: saved }
    },
    async 'runner.delete'({ id }, context) {
      const store = storeOf(context)
      deleteRunner(store, id)
      return { ok: true }
    },
    async 'runner.test'({ runner, expectedFingerprint, expectedJumpFingerprint }, context) {
      const store = storeOf(context)
      context.signal.throwIfAborted()
      const test = await testRunnerConnection(store, runner, { expectedFingerprint, expectedJumpFingerprint })
      return { ok: true, test }
    },
    async 'environment.save'({ environment }, context) {
      const store = storeOf(context)
      const saved = saveEnvironment(store, environment, { runners: readRunners(store) })
      return { ok: true, environment: saved }
    },
    async 'environment.delete'({ id }, context) {
      const store = storeOf(context)
      const worker = await runtime.get()
      deleteEnvironment(store, id, { activeEnvironmentIds: worker.activeEnvironmentIds() })
      return { ok: true }
    },
    async 'deployment.list'({ refresh }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return { ok: true, deployments: await worker.deployments(Boolean(refresh)) }
    },
    async 'deployment.stop'({ environmentId }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return worker.stopDeployment(environmentId, { signal: context.signal })
    },
    async 'deployment.start'({ environmentId }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return worker.startDeployment(environmentId, { signal: context.signal })
    },
    async 'deployment.logs'({ environmentId, tail, since }, context) {
      storeOf(context)
      const worker = await runtime.get()
      const result = await worker.deploymentLogs(environmentId, { tail, since })
      return { ok: true, ...result }
    },
    async 'deployment.history'({ environmentId }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return { ok: true, ...worker.deploymentHistory(environmentId) }
    },
    async 'deployment.rollback'({ environmentId, deploymentId }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return worker.rollback(environmentId, deploymentId, { signal: context.signal })
    },
    async 'deployment.health'({ environmentId }, context) {
      storeOf(context)
      const worker = await runtime.get()
      return worker.healthCheck(environmentId, { signal: context.signal })
    },
    async 'notificationChannel.save'({ channel }, context) {
      const store = storeOf(context)
      const saved = saveNotificationChannel(store, channel)
      return { ok: true, channel: saved }
    },
    async 'notificationChannel.delete'({ id }, context) {
      const store = storeOf(context)
      deleteNotificationChannel(store, id)
      return { ok: true }
    },
  }

  const handlers = new Map(Object.entries(operations))
  for (const definition of PIPELINE_SERVICES) {
    const short = definition.name.replace(/^cicd\./u, '')
    const handler = handlers.get(short)
    if (!handler) throw new Error(`服务 ${definition.name} 缺少处理器`)
    ctx.services.register({
      ...definition,
      async handler(input, context) {
        context.signal?.throwIfAborted?.()
        try {
          // 确保托管运行时已启动并绑定其存储，服务处理器才能读到与引擎一致的数据。
          await runtime.get()
          return await handler(input ?? {}, context)
        } catch (error) {
          return {
            ok: false,
            error: messageOf(error),
            ...(error?.errors && { errors: error.errors }),
          }
        }
      },
    })
  }

  return { runtime, testRunnerConnection }
}

export function registerSkills(skillsApi) {
  // 由 skills.mjs 提供具体内容，这里保持兼容导出入口。
  void skillsApi
}
