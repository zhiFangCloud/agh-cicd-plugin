import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  resolveDockerBinary,
  runnerRemovalReferences,
  Ssh2Transport,
  Store,
} from './generated/cicd-backend.mjs'
import { legacyWorkflowId, workflowRuntimeId, workflowServices } from './workflow-contract.mjs'
import {
  checkLocalBuild,
  checkLocalWorkflowDocker,
  checkWorkflowSource,
  executeWorkflow,
} from './workflow-run.mjs'
import {
  currentSettings,
  latestKey,
  partCollections,
  partLabels,
  removalBlocked,
  runKey,
  settingsKey,
  withLegacyConfigurations,
  workflowParts,
  workflowReferences,
} from './workflow-state.mjs'
import {
  buildFieldErrors,
  environmentFieldErrors,
  imageFieldErrors,
  imageReferenceError,
  imageStorageHost,
  sourceBuildFieldErrors,
  sourceFieldErrors,
  workflowFieldErrors,
} from './workflow-validation.mjs'

const deploymentKey = (id) => `deployment:${id}`
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const stages = ['source', 'build', 'storage', 'deploy']
const removalCollections = {
  ...partCollections,
  environment: 'environments',
  workflow: 'workflows',
}

export function requireStore(context) {
  if (!context.store) throw new Error('CI/CD 配置存储不可用')
  return context.store
}

function readRunners(store) {
  return new Store(store).readRunners().filter((runner) => runner.id !== 'local')
}

function checkedHost(runners, id) {
  if (id === 'local') return null
  const runner = runners.find((item) => item.id === id)
  if (!runner?.fingerprint || (runner.jump && !runner.jump.fingerprint)) {
    throw new Error('所选服务器不可用，请在服务器管理中验证 SSH 指纹')
  }
  return runner
}

function validateWorkflow(workflow) {
  const [error] = Object.values(workflowFieldErrors(workflow, isAbsolute))
  if (error) throw new Error(error)
}

function saveLegacyParts(settings, { id, name, source, build, image }) {
  return {
    workspaces: replaceRow(settings.workspaces, { id, name, value: source }, 16, partLabels.workspace),
    builds: replaceRow(settings.builds, { id, name, value: build }, 16, partLabels.build),
    images: replaceRow(settings.images, { id, name, value: image }, 16, partLabels.image),
  }
}

function replaceRow(rows, row, limit, label) {
  const index = rows.findIndex(({ id }) => id === row.id)
  if (index >= 0) return rows.with(index, row)
  if (rows.length >= limit) throw new Error(`${label}已达 ${limit} 个`)
  return [...rows, row]
}

function validateEnvironment(environment) {
  if (!/^[a-z0-9-]{1,64}$/u.test(environment.id)) throw new Error('部署环境标识无效')
  const [error] = Object.values(environmentFieldErrors(environment))
  if (error) throw new Error(error)
}

function saveSettings(store, revision, update) {
  return store.transaction(() => {
    const current = currentSettings(store)
    if (current.revision !== revision) return { ok: false, error: '配置已在另一窗口修改，请重新加载后再保存' }
    let next
    try {
      next = { ...current, ...update(current), revision: current.revision + 1 }
    } catch (error) {
      return { ok: false, error: error.message }
    }
    if (Buffer.byteLength(JSON.stringify(next)) > 48 * 1024)
      return { ok: false, error: '已保存配置超出容量，请缩短配置内容' }
    store.set(settingsKey, next)
    return { ok: true, settings: withLegacyConfigurations(next) }
  })
}

function selectParts(settings, row) {
  const ids = workflowParts(row)
  const parts = {}
  for (const [kind, collection] of Object.entries(partCollections)) {
    const part = settings[collection].find(({ id }) => id === ids[kind])
    if (!part) throw new Error(`请选择已保存的${partLabels[kind]}`)
    parts[kind] = part.value
  }
  return { ids, parts }
}

function loadPlan(store, { revision, workflowId = legacyWorkflowId, mode, imageRef }) {
  const settings = currentSettings(store)
  const { workflows, environments, revision: current } = settings
  const selected = workflows.find((row) => row.id === workflowId)
  if (!selected || revision !== current) throw new Error('请先保存或刷新工作流配置')
  const { ids, parts } = selectParts(settings, selected)
  const workflow = {
    ...(selected.configuration && { id: selected.configuration }),
    source: parts.workspace,
    build: parts.build,
    image: parts.image,
    name: selected.name,
    environment: selected.environment,
  }
  const environment = environments.find((row) => row.id === selected.environment)
  if (mode !== 'deploy') validateWorkflow(workflow)
  if (mode !== 'build') {
    if (!environment) throw new Error('请选择有效的部署环境')
    validateEnvironment(environment)
  }
  if (mode === 'deploy') {
    const error = imageReferenceError(imageRef, workflow.image)
    if (error) throw new Error(error)
  } else if (imageRef !== undefined) {
    throw new Error('只有部署已有镜像时才需要镜像引用')
  }
  const runners = readRunners(store)
  const storageHost = imageStorageHost(workflow.image)
  const hosts = {}
  if (mode !== 'deploy') hosts[workflow.build.host] = checkedHost(runners, workflow.build.host)
  if (mode !== 'build') hosts[environment.host] = checkedHost(runners, environment.host)
  if (workflow.image.kind !== 'registry') hosts[storageHost] = checkedHost(runners, storageHost)
  const targetRevision = mode === 'build' ? undefined : digest([environment.host, hosts[environment.host]])
  return {
    workflow,
    workflowId,
    partIds: ids,
    environment,
    ...(mode && { mode }),
    ...(imageRef && { imageRef }),
    targetRevision,
    hosts,
    revision: digest([current, workflowId, ids, workflow, environment, hosts, mode, imageRef]),
  }
}

async function executeWithInstalledTools(plan, id, signal, record, previous) {
  return executeWorkflow(plan, id, signal, record, previous, {
    docker: (await resolveDockerBinary()) ?? 'docker',
    transport: new Ssh2Transport(),
  })
}

export function startWorkflowRuntime(init, runWorkflow = executeWithInstalledTools) {
  const { store } = init
  let active
  let checkingSource = false
  const readRun = (runId = store.get(latestKey)) => (runId ? (store.get(runKey(runId)) ?? null) : null)
  const previousRunId = store.get(latestKey)
  const previousRun = previousRunId && store.get(runKey(previousRunId))
  if (previousRun?.state === 'running') {
    store.set(runKey(previousRunId), { ...previousRun, state: 'unknown', error: '插件重启前未确认运行结果' })
  }
  init.onShutdown(async () => {
    const task = active
    if (!task) return { state: 'settled' }
    task.controller.abort()
    const cutoff = new AbortController()
    try {
      return await Promise.race([
        task.finished.then(() => ({ state: 'settled' })),
        delay(4500, { state: 'unknown' }, { signal: cutoff.signal }),
      ])
    } finally {
      cutoff.abort()
    }
  })
  init.assertCurrent()
  init.ready()
  return {
    async preflight(source, build, signal) {
      init.assertCurrent()
      if (checkingSource) throw new Error('已有预检在进行，请稍候再试')
      checkingSource = true
      try {
        return await checkWorkflowSource(
          source,
          build,
          AbortSignal.any([init.signal, signal, AbortSignal.timeout(24_000)]),
        )
      } finally {
        checkingSource = false
      }
    },
    state: readRun,
    async waitForRun(runId, timeoutMs, signal) {
      signal.throwIfAborted()
      const task = active
      if (task?.runId === runId && timeoutMs > 0) {
        const cutoff = new AbortController()
        try {
          await Promise.race([
            task.finished,
            delay(timeoutMs, undefined, { signal: AbortSignal.any([signal, cutoff.signal]) }),
          ])
        } finally {
          cutoff.abort()
        }
        signal.throwIfAborted()
      }
      return readRun(runId)
    },
    history() {
      return (store.get('run-history') ?? []).flatMap((id) => {
        const run = store.get(runKey(id))
        return run
          ? [
              {
                id,
                workflowId: run.workflowId ?? legacyWorkflowId,
                ...(run.workflowName && { workflowName: run.workflowName }),
                ...(run.mode && { mode: run.mode }),
                state: run.state,
                startedAt: run.startedAt,
              },
            ]
          : []
      })
    },
    cancel(runId) {
      if (active?.runId !== runId) return { ok: false, error: '该工作流不在运行中' }
      active.controller.abort()
      return { ok: true }
    },
    start(plan) {
      if (active) return { ok: false, error: '已有工作流在运行' }
      init.assertCurrent()
      const id = randomUUID()
      const run = {
        id,
        workflowId: plan.workflowId,
        ...(plan.workflow?.name && { workflowName: plan.workflow.name }),
        ...(plan.workflow?.id && { configurationId: plan.workflow.id }),
        ...(plan.partIds && { partIds: plan.partIds }),
        ...(plan.environment && { environmentId: plan.environment.id, environment: plan.environment.name }),
        ...(plan.mode && { mode: plan.mode }),
        runnerIds: Object.keys(plan.hosts ?? {}).filter((host) => host !== 'local'),
        state: 'running',
        stages: stages
          .filter((name) => plan.mode === 'build' ? name !== 'deploy' : plan.mode !== 'deploy' || name === 'deploy')
          .map((name) => ({ name, state: 'waiting', log: '' })),
        startedAt: new Date().toISOString(),
      }
      const persist = () => store.set(runKey(id), run)
      store.transaction(() => {
        const history = store.get('run-history') ?? []
        for (const older of history.slice(19)) store.delete(runKey(older))
        store.set('run-history', [id, ...history.slice(0, 19)])
        store.set(latestKey, id)
        persist()
      })
      const controller = new AbortController()
      const signal = AbortSignal.any([init.signal, controller.signal])
      let current
      const deployed = plan.mode === 'build' ? null : deploymentKey(plan.environment.id)
      const record = {
        stage(name) {
          current = run.stages.find((stage) => stage.name === name)
          current.state = 'running'
          persist()
        },
        done() {
          current.state = 'succeeded'
          persist()
        },
        update(value) {
          Object.assign(run, value)
          persist()
        },
        log(value) {
          if (current) {
            current.log = `${current.log}\n${value}`.trim().slice(-3500)
            persist()
          }
        },
      }
      const finished = Promise.resolve().then(async () => {
        try {
          const previous = deployed ? store.get(deployed) : undefined
          const previousWorkflow = previous?.workflowId ?? legacyWorkflowId
          const result = await runWorkflow(
            plan,
            id,
            signal,
            record,
            previousWorkflow === plan.workflowId ? previous : undefined,
          )
          if (deployed) {
            store.set(deployed, { ...result, workflowId: plan.workflowId })
            run.url = result.url
            if (result.container) run.containerName = result.container
            if (result.containerId) run.containerId = result.containerId
          }
          run.state = 'succeeded'
        } catch (reason) {
          run.state = signal.aborted ? 'unknown' : 'failed'
          run.error = signal.aborted
            ? '已请求停止，请核对构建机和部署机上的最终状态'
            : String(reason.message ?? reason).slice(0, 2048)
          if (current?.state === 'running') current.state = run.state
        } finally {
          run.finishedAt = new Date().toISOString()
          try {
            persist()
          } finally {
            active = undefined
          }
        }
      })
      active = { runId: id, controller, finished }
      void finished.catch(() => {})
      return { ok: true, runId: id }
    },
  }
}

export function registerWorkflow(ctx) {
  const runtime = ctx.profileRuntime.register({
    id: workflowRuntimeId,
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    defaultConfig: {},
    async start(init) {
      return startWorkflowRuntime(init)
    },
  })
  const register = (name, handler, prepare) =>
    ctx.services.register({
      ...workflowServices[name],
      handler,
      ...(prepare ? { prepare } : {}),
    })
  register('state', async (_input, context) => {
    const store = requireStore(context)
    return {
      settings: withLegacyConfigurations(currentSettings(store)),
      history: (await runtime.get()).history(),
      runners: readRunners(store).map(({ id, name, host, fingerprint, jump }) => ({
        id,
        name,
        host,
        verified: Boolean(fingerprint && (!jump || jump.fingerprint)),
      })),
    }
  })
  register('save', async (input, context) => {
    const store = requireStore(context)
    try {
      validateWorkflow(input.workflow)
      const runners = readRunners(store)
      checkedHost(runners, input.workflow.build.host)
      checkedHost(runners, imageStorageHost(input.workflow.image))
      return saveSettings(store, input.revision, (current) => {
        const { name, source, build, image, environment } = input.workflow
        if (!current.environments.some((env) => env.id === environment)) throw new Error('部署环境不存在')
        return {
          ...saveLegacyParts(current, { id: legacyWorkflowId, name, source, build, image }),
          workflows: replaceRow(
            current.workflows,
            { id: legacyWorkflowId, name, configuration: legacyWorkflowId, environment },
            24,
            '工作流',
          ),
        }
      })
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  register('configuration', async ({ revision, configuration }, context) => {
    const store = requireStore(context)
    try {
      validateWorkflow(configuration)
      const runners = readRunners(store)
      checkedHost(runners, configuration.build.host)
      checkedHost(runners, imageStorageHost(configuration.image))
      return saveSettings(store, revision, (current) => saveLegacyParts(current, configuration))
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  register('part', async ({ revision, configuration: { kind, part } }, context) => {
    const store = requireStore(context)
    const { value } = part
    try {
      if (!part.name.trim()) throw new Error('请输入配置名称')
      const errors =
        kind === 'workspace'
          ? sourceFieldErrors(value, isAbsolute)
          : kind === 'build'
            ? buildFieldErrors(value)
            : imageFieldErrors(value)
      const [error] = Object.values(errors)
      if (error) throw new Error(error)
      if (kind === 'workspace' && value.kind === 'local') {
        const directory = await stat(value.directory).catch(() => null)
        if (!directory?.isDirectory()) throw new Error('项目目录不存在或无法读取')
        context.signal.throwIfAborted()
      }
      return saveSettings(store, revision, (current) => {
        if (kind === 'build' || kind === 'image') {
          checkedHost(readRunners(store), kind === 'build' ? value.host : imageStorageHost(value))
        }
        const collection = partCollections[kind]
        return { [collection]: replaceRow(current[collection], part, 16, partLabels[kind]) }
      })
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  register('manage', async ({ revision, workflow }, context) =>
    saveSettings(requireStore(context), revision, (current) => {
      if (!workflow.name.trim()) throw new Error('请输入工作流名称')
      selectParts(current, workflow)
      if (!current.environments.some(({ id }) => id === workflow.environment))
        throw new Error('请选择已保存的部署环境')
      return { workflows: replaceRow(current.workflows, workflow, 24, '工作流') }
    }),
  )
  register('docker', async (_input, context) => {
    try {
      const docker = await resolveDockerBinary()
      return docker
        ? { version: await checkLocalWorkflowDocker(docker, context.signal) }
        : { error: '本机未检测到 Docker' }
    } catch (error) {
      context.signal.throwIfAborted()
      return { error: error.message }
    }
  })
  register('preflight', async ({ source, build }, context) => {
    const errors = sourceBuildFieldErrors(source, build, isAbsolute)
    if (Object.keys(errors).length) return { errors }
    if (source.kind === 'local') {
      // 只读预检仅允许检查已登记的项目配置/构建配置/工作流引用的本地目录，
      // 避免被用来探测任意路径下文件是否存在。
      const store = requireStore(context)
      const settings = withLegacyConfigurations(currentSettings(store))
      const workspaceDirs = settings.workspaces
        .filter((row) => row?.value?.kind === 'local')
        .map((row) => row.value.directory)
      const configurationDirs = settings.configurations
        .filter((row) => row?.source?.kind === 'local')
        .map((row) => row.source.directory)
      const workflowDirs = settings.workflows
        .filter((row) => row?.source?.kind === 'local')
        .map((row) => row.source.directory)
      const allowed = new Set([...workspaceDirs, ...configurationDirs, ...workflowDirs])
      if (!allowed.has(source.directory)) {
        return { errors: { directory: '该目录未登记为已保存的项目，请先在项目配置中保存后再预检' } }
      }
    }
    return { errors: await (await runtime.get()).preflight(source, build, context.signal) }
  })
  register('environment', async (input, context) => {
    const store = requireStore(context)
    try {
      validateEnvironment(input.environment)
      checkedHost(readRunners(store), input.environment.host)
      return saveSettings(store, input.revision, (current) => {
        const environments = current.environments.filter((env) => env.id !== input.environment.id)
        if (environments.length >= 24) throw new Error('部署环境已达 24 个')
        return { environments: [...environments, input.environment] }
      })
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  register('removal', async ({ kind, id }, context) => {
    const store = requireStore(context)
    const settings = currentSettings(store)
    const items =
      kind === 'runner'
        ? readRunners(store)
        : kind === 'configuration'
          ? withLegacyConfigurations(settings).configurations
          : settings[removalCollections[kind]]
    const item = items?.find((row) => row.id === id)
    if (!item) throw new Error('该配置已不存在，请刷新列表')
    const references =
      kind === 'runner' ? runnerRemovalReferences(store, id) : workflowReferences(store, kind, id)
    return { name: item.name, revision: settings.revision, references }
  })
  register('remove', async ({ revision, kind, id }, context) => {
    const store = requireStore(context)
    return saveSettings(store, revision, (current) => {
      const collection = removalCollections[kind]
      const items =
        kind === 'configuration' ? withLegacyConfigurations(current).configurations : current[collection]
      if (!items?.some((row) => row.id === id)) throw new Error('该配置已不存在，请刷新列表')
      const references = workflowReferences(store, kind, id)
      if (references.length) throw new Error(removalBlocked(references))
      if (kind === 'configuration') {
        return Object.fromEntries(
          Object.values(partCollections).map((key) => [key, current[key].filter((row) => row.id !== id)]),
        )
      }
      return { [collection]: items.filter((row) => row.id !== id) }
    })
  })
  const prepareRun = async (input, context) => {
    const { workflow, environment, hosts, revision, mode, imageRef } = loadPlan(requireStore(context), input)
    if (mode !== 'deploy' && workflow.source.kind === 'local') {
      const [error] = Object.values(
        await checkLocalBuild(workflow.source.directory, workflow.build, context.signal),
      )
      if (error) throw new Error(error)
    }
    const displayHost = (id) => (id === 'local' ? '本机 Docker' : `${hosts[id].name} (${hosts[id].host})`)
    return {
      input,
      resourceRevision: revision,
      presentation: {
        workflow: workflow.name,
        ...(mode !== 'deploy' && {
          source: workflow.source.kind === 'local'
            ? workflow.source.directory : `${workflow.source.repository} @ ${workflow.source.ref}`,
          builder: displayHost(workflow.build.host),
          dockerfile: workflow.build.dockerfile,
          context: workflow.build.context,
        }),
        image: imageRef ?? `${workflow.image.kind === 'registry' ? workflow.image.registry : displayHost(imageStorageHost(workflow.image))}/${workflow.image.name}`,
        ...(mode !== 'build' && {
          environment: environment.name,
          deployHost: displayHost(environment.host),
          bind: `${environment.bind}:${environment.port}`,
          containerPort: environment.containerPort,
          url: environment.url,
        }),
      },
    }
  }
  const startRun = async (input, context, resourceRevision) => {
    const worker = await runtime.get()
    const plan = loadPlan(requireStore(context), input)
    if (resourceRevision !== plan.revision) return { ok: false, error: '配置已变化，请重新确认运行' }
    context.signal.throwIfAborted()
    return worker.start(plan)
  }
  register(
    'run',
    (input, context) => startRun(input, context, context.admission?.prepared.resourceRevision),
    prepareRun,
  )
  register('status', async ({ runId }) => ({ run: (await runtime.get()).state(runId) }))
  register('cancel', async ({ runId }) => (await runtime.get()).cancel(runId))
  return { runtime, prepareRun, startRun }
}
