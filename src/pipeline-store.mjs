import { randomUUID } from 'node:crypto'
import { compilePipeline, MAX_RUN_HISTORY } from './pipeline-definition.mjs'
import {
  MAX_GLOBAL_NOTIFICATION_CHANNELS,
  NOTIFICATION_CHANNEL_DEFINITIONS,
  NOTIFICATION_EVENT_KEYS,
  normalizeNotifications,
  validateGlobalNotificationChannel,
} from './pipeline-notifications.mjs'

export const SCHEMA_VERSION = '1.0.0'

export const storeKeys = {
  schema: 'pl.schema',
  pipelineIndex: 'pl.pipelines',
  pipeline: (id) => `pl.pipeline:${id}`,
  runs: 'pl.runs',
  run: (id) => `pl.run:${id}`,
  environments: 'pl.environments',
  deploymentIndex: 'pl.deployments',
  deployment: (environmentId) => `pl.deployment:${environmentId}`,
  deploymentHistory: (environmentId) => `pl.deployment-history:${environmentId}`,
  healthHistory: (environmentId) => `pl.health-history:${environmentId}`,
  runners: 'runners',
  notificationChannels: 'pl.notification-channels',
}

export const initialEnvironment = {
  id: 'local',
  name: '本地预览',
  host: 'local',
  bind: '127.0.0.1',
  port: 18080,
  containerPort: 8080,
  url: '',
  healthPath: '',
  historyLimit: 20,
}

export const maxDeploymentHistory = 20
export const maxDeploymentHistoryLimit = 100
export const maxHealthHistory = 10

const legacyKeys = [
  'workflow-settings',
  'latest-run',
  'run-history',
  'deployed-environments',
  'config',
  'projects',
  'runs',
  'schemaVersion',
  'repos',
  'builds',
  'deploys',
  'pipelines',
  'pipelineRuns',
]

const hostPattern = /^[A-Za-z0-9._:-]{1,255}$/u
const fingerprintPattern = /^SHA256:[A-Za-z0-9+/]{43}=?$/u

// 托管运行时（profileRuntime）拿到的是 managed:<id> 命名空间，而服务调用上下文拿到的是
// profile:<profileId> 命名空间；两者不是同一份存储。服务层按注册闭包绑定当前 profile 的运行时存储，
// 首次访问时从旧命名空间导入 Runner/环境；旧数据导入标记写在各 profile 自己的 store 中，不使用模块级单例。
export function importLegacyResources(store, legacy) {
  if (!legacy || typeof legacy.get !== 'function') return
  if (store.get('pl.legacyImported')) return
  try {
    const legacyRunners = legacy.get(storeKeys.runners)
    if (
      Array.isArray(legacyRunners) &&
      legacyRunners.length &&
      !readArray(store, storeKeys.runners).length
    ) {
      store.set(storeKeys.runners, legacyRunners)
    }
    let legacyEnvs = legacy.get(storeKeys.environments)
    // 0.5.13 及更早版本把部署环境保存在 workflow-settings.environments 中。
    if (!Array.isArray(legacyEnvs) || !legacyEnvs.length) {
      const legacySettings = legacy.get('workflow-settings')
      if (Array.isArray(legacySettings?.environments)) {
        legacyEnvs = legacySettings.environments
          .map((row) => {
            try {
              return sanitizeEnvironment(
                { ...row, id: typeof row?.id === 'string' && row.id ? row.id : undefined },
                undefined,
              )
            } catch {
              return null
            }
          })
          .filter(Boolean)
      }
    }
    if (Array.isArray(legacyEnvs) && legacyEnvs.length) {
      const existing = readArray(store, storeKeys.environments)
      if (!existing.some((row) => row && row.id !== 'local')) {
        store.set(storeKeys.environments, legacyEnvs)
      }
    }
  } catch {
    // 旧命名空间不可读时忽略，运行时存储仍可独立工作。
  } finally {
    store.set('pl.legacyImported', true)
  }
}

const readArray = (store, key) => {
  const value = store.get(key)
  return Array.isArray(value) ? value : []
}
const readObject = (store, key) => {
  const value = store.get(key)
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function sanitizeEnvironment(input, existing) {
  const errors = []
  const name = String(input?.name ?? existing?.name ?? '').trim()
  if (!name) errors.push('请填写环境名称')
  else if (name.length > 100) errors.push('环境名称不能超过 100 个字符')
  const host = String(input?.host ?? existing?.host ?? 'local').trim() || 'local'
  if (host !== 'local' && !hostPattern.test(host)) errors.push('请选择有效的目标机器')
  const bind = input?.bind ?? existing?.bind ?? '127.0.0.1'
  if (!['127.0.0.1', '0.0.0.0'].includes(bind)) errors.push('绑定地址只能是 127.0.0.1 或 0.0.0.0')
  const port = Number(input?.port ?? existing?.port ?? 18080)
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('对外端口必须是 1–65535 的整数')
  const containerPort = Number(input?.containerPort ?? existing?.containerPort ?? 8080)
  if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535)
    errors.push('容器端口必须是 1–65535 的整数')
  const url = String(input?.url ?? existing?.url ?? '').trim()
  if (url) {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      parsed = null
    }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      errors.push('访问地址必须是有效的 HTTP 或 HTTPS 地址')
  }
  const healthPath = String(input?.healthPath ?? existing?.healthPath ?? '').trim()
  if (healthPath && !/^\/(?!\/)[\w./~%?&=+-]*$/u.test(healthPath))
    errors.push('健康检查路径必须以 / 开头，例如 /health')
  const rawLimit = input?.historyLimit ?? existing?.historyLimit ?? 20
  const historyLimit = Number(rawLimit)
  if (!Number.isInteger(historyLimit) || historyLimit < 1 || historyLimit > maxDeploymentHistoryLimit)
    errors.push('保留版本数必须是 1–100 的整数')
  if (errors.length) throw new Error(errors[0])
  return {
    id: existing?.id ?? (typeof input?.id === 'string' && input.id.trim() ? input.id.trim() : randomUUID()),
    name,
    host,
    bind,
    port,
    containerPort,
    url,
    healthPath,
    historyLimit,
  }
}

// 1.0.0 升级：清空旧工作流数据，保留 SSH Runner 凭据，并把旧部署环境迁移为新资源。
export function ensureSchema(store) {
  if (store.get(storeKeys.schema) === SCHEMA_VERSION) return false

  const oldSettings = readObject(store, 'workflow-settings')
  const migratedEnvironments = []
  if (Array.isArray(oldSettings.environments)) {
    for (const row of oldSettings.environments) {
      try {
        migratedEnvironments.push(
          sanitizeEnvironment(
            { ...row, id: typeof row?.id === 'string' && row.id ? row.id : undefined },
            undefined,
          ),
        )
      } catch {
        // 旧环境配置不完整时丢弃，不影响升级
      }
    }
  }
  if (!migratedEnvironments.some((row) => row.id === 'local'))
    migratedEnvironments.unshift({ ...initialEnvironment })

  // 清理旧运行、部署记录与配置组合。
  const oldRunHistory = readArray(store, 'run-history')
  for (const id of oldRunHistory) {
    if (typeof id === 'string') {
      store.delete(`run:${id}`)
      store.delete(storeKeys.run(id))
    }
  }
  const oldDeployed = readArray(store, 'deployed-environments')
  for (const id of oldDeployed) {
    if (typeof id === 'string') {
      store.delete(`deployment:${id}`)
      store.delete(`deployment-history:${id}`)
      store.delete(`health-history:${id}`)
    }
  }
  for (const key of legacyKeys) store.delete(key)

  store.set(storeKeys.environments, migratedEnvironments)
  store.set(storeKeys.pipelineIndex, [])
  store.set(storeKeys.runs, [])
  store.set(storeKeys.deploymentIndex, [])
  store.set(storeKeys.schema, SCHEMA_VERSION)
  if (!Array.isArray(store.get(storeKeys.runners))) store.set(storeKeys.runners, [])
  if (!Array.isArray(store.get(storeKeys.notificationChannels))) store.set(storeKeys.notificationChannels, [])
  return true
}

// ---- pipelines ---------------------------------------------------------------

export const SECRET_MASK = '••••••••'
const sensitiveHeaderPattern = /(?:authorization|cookie|token|secret|api[-_]?key|password|passwd|credential|session)/iu

function maskHeaderText(text) {
  return String(text ?? '')
    .split(/\r?\n/u)
    .map((raw) => {
      const line = raw.trim()
      if (!line) return raw
      const separator = line.indexOf(':')
      if (separator <= 0) return raw
      const name = line.slice(0, separator).trim()
      const value = line.slice(separator + 1).trim()
      if (value && sensitiveHeaderPattern.test(name)) return `${name}: ${SECRET_MASK}`
      return raw
    })
    .join('\n')
}

// 向页面、Agent 工具与运行快照输出前脱敏敏感参数（保留结构，供编辑时识别并沿用旧值）。
export function maskNodeParams(type, params) {
  const cloned = JSON.parse(JSON.stringify(params ?? {}))
  if (type === 'feishu' || type === 'dingtalk') {
    if (cloned.webhook) cloned.webhook = SECRET_MASK
    if (cloned.signSecret) cloned.signSecret = SECRET_MASK
  } else if (type === 'wecom') {
    if (cloned.webhook) cloned.webhook = SECRET_MASK
  } else if (type === 'cos') {
    if (cloned.secretId) cloned.secretId = SECRET_MASK
    if (cloned.secretKey) cloned.secretKey = SECRET_MASK
  } else if (type === 'http') {
    if (cloned.headers) cloned.headers = maskHeaderText(cloned.headers)
  }
  return cloned
}

export function maskNotifications(notifications) {
  return normalizeNotifications(notifications)
}

export function maskPipeline(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return pipeline
  const cloned = JSON.parse(JSON.stringify(pipeline))
  cloned.variables = (cloned.variables ?? []).map((variable) => ({
    ...variable,
    value: variable.secret ? (variable.value ? SECRET_MASK : '') : variable.value,
  }))
  cloned.stages = (cloned.stages ?? []).map((stage) => ({
    ...stage,
    nodes: (stage.nodes ?? []).map((node) => ({
      ...node,
      params: maskNodeParams(node.type, node.params),
    })),
  }))
  cloned.notifications = maskNotifications(cloned.notifications)
  return cloned
}

export function pipelineSummary(pipeline) {
  const masked = maskPipeline(pipeline)
  return {
    id: masked.id,
    name: masked.name,
    description: masked.description,
    source: masked.source,
    revision: masked.revision,
    createdAt: masked.createdAt,
    updatedAt: masked.updatedAt,
    maxParallelNodes: masked.maxParallelNodes,
    variables: masked.variables ?? [],
    notifications: masked.notifications,
    stages: (masked.stages ?? []).map((stage) => ({
      name: stage.name,
      nodes: (stage.nodes ?? []).map((node) => ({ id: node.id, name: node.name, type: node.type })),
    })),
  }
}

function keepSecretValue(incoming, existing) {
  const value = incoming === undefined || incoming === null ? '' : String(incoming)
  if ((value === '' || value === SECRET_MASK) && typeof existing === 'string' && existing !== '') return existing
  return value
}

function restoreHeaderSecrets(incomingHeaders, existingHeaders) {
  const existing = new Map()
  for (const raw of String(existingHeaders ?? '').split(/\r?\n/u)) {
    const line = raw.trim()
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    existing.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim())
  }
  return String(incomingHeaders ?? '')
    .split(/\r?\n/u)
    .map((raw) => {
      const line = raw.trim()
      if (!line) return raw
      const separator = line.indexOf(':')
      if (separator <= 0) return raw
      const name = line.slice(0, separator).trim()
      const value = line.slice(separator + 1).trim()
      if (!sensitiveHeaderPattern.test(name)) return raw
      return `${name}: ${keepSecretValue(value, existing.get(name.toLowerCase()))}`
    })
    .join('\n')
}

// 编辑保存时把脱敏占位/留空的敏感字段恢复为已保存的真实值，避免页面回写覆盖密钥。
export function restorePipelineSecrets(input, existing) {
  if (!existing || !input || typeof input !== 'object') return input
  const restored = JSON.parse(JSON.stringify(input))
  const existingVariables = new Map((existing.variables ?? []).map((variable) => [variable.name, variable]))
  restored.variables = (restored.variables ?? []).map((variable) => {
    if (!variable?.secret) return variable
    const previous = existingVariables.get(variable.name)
    return { ...variable, value: keepSecretValue(variable.value, previous?.value) }
  })
  const existingNodes = new Map()
  for (const stage of existing.stages ?? []) {
    for (const node of stage.nodes ?? []) existingNodes.set(node.id, node)
  }
  restored.stages = (restored.stages ?? []).map((stage) => ({
    ...stage,
    nodes: (stage.nodes ?? []).map((node) => {
      const previous = existingNodes.get(node.id)
      if (!previous || !node?.params) return node
      const params = { ...node.params }
      if (node.type === 'feishu' || node.type === 'dingtalk') {
        if ('webhook' in params) params.webhook = keepSecretValue(params.webhook, previous.params?.webhook)
        if ('signSecret' in params) params.signSecret = keepSecretValue(params.signSecret, previous.params?.signSecret)
      } else if (node.type === 'wecom') {
        if ('webhook' in params) params.webhook = keepSecretValue(params.webhook, previous.params?.webhook)
      } else if (node.type === 'cos') {
        if ('secretId' in params) params.secretId = keepSecretValue(params.secretId, previous.params?.secretId)
        if ('secretKey' in params) params.secretKey = keepSecretValue(params.secretKey, previous.params?.secretKey)
      } else if (node.type === 'http' && 'headers' in params) {
        params.headers = restoreHeaderSecrets(params.headers, previous.params?.headers)
      }
      return { ...node, params }
    }),
  }))
  return restored
}

export function listPipelines(store) {
  const ids = readArray(store, storeKeys.pipelineIndex)
  const rows = []
  for (const id of ids) {
    const pipeline = store.get(storeKeys.pipeline(id))
    if (pipeline?.id) rows.push(pipeline)
  }
  return rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
}

export function getPipeline(store, id) {
  const pipeline = store.get(storeKeys.pipeline(id))
  return pipeline?.id ? pipeline : null
}

export function savePipeline(store, input) {
  const now = new Date().toISOString()
  const existing = typeof input?.id === 'string' ? getPipeline(store, input.id) : null
  if (input?.id && !existing) throw new Error('流水线不存在或已被删除')
  const effectiveInput = restorePipelineSecrets(input, existing)
  const compiled = compilePipeline(effectiveInput, {
    runners: readRunners(store),
    environments: readEnvironments(store),
    notificationChannels: readNotificationChannels(store),
  })
  if (compiled.errors.length) {
    const error = new Error(compiled.errors[0].message)
    error.errors = compiled.errors
    throw error
  }
  const name = compiled.pipeline.name
  const duplicate = listPipelines(store).find(
    (row) => row.id !== existing?.id && row.name.trim().toLowerCase() === name.toLowerCase(),
  )
  if (duplicate) throw new Error(`已存在同名流水线「${name}」`)

  const id = existing?.id ?? randomUUID()
  const pipeline = {
    ...compiled.pipeline,
    id,
    revision: (existing?.revision ?? 0) + 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  const index = readArray(store, storeKeys.pipelineIndex)
  store.set(storeKeys.pipeline(id), pipeline)
  if (!index.includes(id)) store.set(storeKeys.pipelineIndex, [id, ...index])
  return pipeline
}

export function deletePipeline(store, id) {
  const index = readArray(store, storeKeys.pipelineIndex)
  if (!index.includes(id)) throw new Error('流水线不存在或已被删除')
  store.delete(storeKeys.pipeline(id))
  store.set(
    storeKeys.pipelineIndex,
    index.filter((item) => item !== id),
  )
}

// ---- runners -----------------------------------------------------------------

export function readRunners(store) {
  const rows = readArray(store, storeKeys.runners)
  return rows.filter((row) => row && typeof row.id === 'string')
}

export function safeRunner(runner) {
  return {
    id: runner.id,
    name: runner.name,
    host: runner.host,
    port: runner.port,
    username: runner.username,
    authType: runner.authType,
    workdir: runner.workdir,
    verified: Boolean(runner.fingerprint && (!runner.jump || runner.jump.fingerprint)),
    hasFingerprint: Boolean(runner.fingerprint),
    ...(runner.jump && {
      jump: {
        host: runner.jump.host,
        port: runner.jump.port,
        username: runner.jump.username,
        authType: runner.jump.authType,
        verified: Boolean(runner.jump.fingerprint),
      },
    }),
  }
}

function resolveJump(inputJump, removeJump, existingJump) {
  if (removeJump || inputJump === null) return undefined
  if (inputJump === undefined && existingJump === undefined) return undefined
  const base = existingJump
  const host = String(inputJump?.host ?? base?.host ?? '').trim()
  if (!hostPattern.test(host)) throw new Error('跳板机主机地址格式不正确')
  const port = Number(inputJump?.port ?? base?.port ?? 22)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('跳板机 SSH 端口需为 1~65535 的整数')
  const username = String(inputJump?.username ?? base?.username ?? '').trim()
  if (!username || /\s/u.test(username)) throw new Error('跳板机用户名不能为空且不能含空白')
  const authType = inputJump?.authType ?? base?.authType ?? 'key'
  if (!['key', 'password'].includes(authType)) throw new Error('跳板机认证方式只能是 key 或 password')
  const addressChanged =
    base !== undefined && (base.host !== host || base.port !== port || base.username !== username)
  const privateKey =
    inputJump?.privateKey && String(inputJump.privateKey).trim()
      ? String(inputJump.privateKey)
      : addressChanged
        ? undefined
        : base?.privateKey
  const password =
    inputJump?.password && String(inputJump.password).trim()
      ? String(inputJump.password)
      : addressChanged
        ? undefined
        : base?.password
  if (addressChanged && !privateKey && !password)
    throw new Error('修改跳板机地址或用户名时需要重新填写凭据，不会沿用已保存的凭据')
  if (authType === 'key') {
    if (!privateKey || !/BEGIN [A-Z ]*PRIVATE KEY/u.test(privateKey))
      throw new Error('跳板机私钥认证需要填写有效的 PEM / OpenSSH 私钥')
  } else if (!password) {
    throw new Error('跳板机密码认证需要填写 SSH 密码')
  }
  const fingerprint = String(inputJump?.fingerprint ?? '').trim() || undefined
  if (fingerprint && !fingerprintPattern.test(fingerprint))
    throw new Error('跳板机主机指纹格式应为 SHA256:<base64>')
  // 跳板机地址或用户名变化后必须重新确认主机指纹，不能沿用旧指纹。
  const effectiveFingerprint = addressChanged ? undefined : (fingerprint ?? base?.fingerprint)
  return {
    host,
    port,
    username,
    authType,
    ...(privateKey ? { privateKey } : {}),
    ...(password ? { password } : {}),
    ...(effectiveFingerprint ? { fingerprint: effectiveFingerprint } : {}),
  }
}

// 规范化成可直接入库的 Runner 记录（与 SSH 传输层字段一致），编辑时保留未重填的凭据。
export function normalizeRunnerInput(input, existing) {
  const name = String(input?.name ?? existing?.name ?? '').trim()
  if (!name) throw new Error('请填写机器名称')
  if (name.length > 100) throw new Error('机器名称不能超过 100 个字符')
  const host = String(input?.host ?? existing?.host ?? '').trim()
  if (!hostPattern.test(host)) throw new Error('主机地址格式不正确')
  const port = Number(input?.port ?? existing?.port ?? 22)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SSH 端口需为 1~65535 的整数')
  const username = String(input?.username ?? existing?.username ?? '').trim()
  if (!username || /\s/u.test(username)) throw new Error('SSH 用户名不能为空且不能含空白')
  const authType = input?.authType ?? existing?.authType ?? 'key'
  if (!['key', 'password'].includes(authType)) throw new Error('认证方式只能是 key 或 password')
  const addressChanged =
    existing !== undefined && (existing.host !== host || existing.port !== port || existing.username !== username)
  const privateKey =
    input?.privateKey && String(input.privateKey).trim()
      ? String(input.privateKey)
      : addressChanged
        ? undefined
        : existing?.privateKey
  const password =
    input?.password && String(input.password).trim()
      ? String(input.password)
      : addressChanged
        ? undefined
        : existing?.password
  if (addressChanged && !privateKey && !password)
    throw new Error('修改连接地址或用户名时需要重新填写密码或私钥，不会沿用已保存的凭据')
  if (authType === 'key') {
    if (!privateKey || !/BEGIN [A-Z ]*PRIVATE KEY/u.test(privateKey))
      throw new Error('私钥认证需要填写有效的 PEM / OpenSSH 私钥')
  } else if (!password) {
    throw new Error('密码认证需要填写 SSH 密码')
  }
  const workdir = String(input?.workdir ?? existing?.workdir ?? '/tmp/agh-runner').trim() || '/tmp/agh-runner'
  if (!workdir.startsWith('/') || /[\r\n\0]/u.test(workdir)) throw new Error('工作目录必须是 Linux 绝对路径')
  const fingerprint = String(input?.fingerprint ?? '').trim() || undefined
  if (fingerprint && !fingerprintPattern.test(fingerprint))
    throw new Error('主机指纹格式应为 SHA256:<base64>')
  // 主机地址或用户名变化后旧指纹失效，需保存后重新测试并确认新指纹。
  const effectiveFingerprint = addressChanged ? undefined : (fingerprint ?? existing?.fingerprint)
  const jump = resolveJump(input?.jump, input?.removeJump === true, existing?.jump)
  return {
    id: existing?.id ?? (typeof input?.id === 'string' && input.id.trim() ? input.id.trim() : randomUUID()),
    name,
    host,
    port,
    username,
    authType,
    ...(privateKey ? { privateKey } : {}),
    ...(password ? { password } : {}),
    workdir,
    ...(effectiveFingerprint ? { fingerprint: effectiveFingerprint } : {}),
    ...(jump ? { jump } : {}),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  }
}

export function saveRunner(store, input) {
  const runners = readRunners(store)
  const existing = typeof input?.id === 'string' ? runners.find((row) => row.id === input.id) : undefined
  if (input?.id && !existing) throw new Error('机器不存在或已被删除')
  const runner = normalizeRunnerInput(input, existing)
  if (existing?.fingerprint && runner.fingerprint && runner.fingerprint !== existing.fingerprint)
    throw new Error('不得覆盖已保存的主机指纹；如需更换主机请新建机器')
  if (
    existing?.jump?.fingerprint &&
    runner.jump?.fingerprint &&
    runner.jump.fingerprint !== existing.jump.fingerprint
  )
    throw new Error('不得覆盖已保存的跳板机主机指纹；如需更换跳板机请新建机器')
  if (runners.some((row) => row.id !== runner.id && row.name.toLowerCase() === runner.name.toLowerCase()))
    throw new Error('已存在同名机器')
  const next = existing ? runners.map((row) => (row.id === runner.id ? runner : row)) : [...runners, runner]
  store.set(storeKeys.runners, next)
  return safeRunner(runner)
}

export function pipelineReferencesRunner(pipelines, runnerId, environments = []) {
  const refs = []
  for (const pipeline of pipelines) {
    for (const stage of pipeline.stages ?? []) {
      for (const node of stage.nodes ?? []) {
        if (node.type === 'runner' && node.params?.runnerId === runnerId)
          refs.push(`流水线「${pipeline.name}」节点「${node.name}」`)
        if (node.type === 'deploy' && node.params?.host === runnerId)
          refs.push(`流水线「${pipeline.name}」节点「${node.name}」`)
      }
    }
  }
  for (const environment of environments) {
    if (environment.host === runnerId) refs.push(`部署环境「${environment.name}」`)
  }
  return refs
}

export function deleteRunner(store, id) {
  const runners = readRunners(store)
  if (!runners.some((row) => row.id === id)) throw new Error('机器不存在或已被删除')
  const refs = pipelineReferencesRunner(listPipelines(store), id, readEnvironments(store))
  if (refs.length) throw new Error(`此机器正在被使用，请先解除绑定：${refs.join('、')}`)
  store.set(
    storeKeys.runners,
    runners.filter((row) => row.id !== id),
  )
}

// ---- global notification channels -------------------------------------------

export function readNotificationChannels(store) {
  const rows = readArray(store, storeKeys.notificationChannels)
  return rows.filter((row) => row && typeof row.id === 'string')
}

export function safeNotificationChannel(channel) {
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    hasWebhook: Boolean(channel.webhook),
    hasSignSecret: Boolean(channel.signSecret),
    hasSecretToken: Boolean(channel.secretToken),
    webhook: channel.webhook ? SECRET_MASK : '',
    signSecret: channel.signSecret ? SECRET_MASK : '',
    secretToken: channel.secretToken ? SECRET_MASK : '',
    ...(channel.updatedAt ? { updatedAt: channel.updatedAt } : {}),
  }
}

export function saveNotificationChannel(store, input) {
  const channels = readNotificationChannels(store)
  const existing = typeof input?.id === 'string' && input.id ? channels.find((row) => row.id === input.id) : undefined
  if (input?.id && !existing) throw new Error('通知渠道不存在或已被删除')
  if (!existing && channels.length >= MAX_GLOBAL_NOTIFICATION_CHANNELS) {
    throw new Error(`全局通知渠道不能超过 ${MAX_GLOBAL_NOTIFICATION_CHANNELS} 个`)
  }

  const type = String(input?.type ?? existing?.type ?? 'wecom').trim() || 'wecom'
  const def = NOTIFICATION_CHANNEL_DEFINITIONS[type]
  const sameType = existing !== undefined && existing.type === type
  const name = String(input?.name ?? existing?.name ?? '').trim()

  const rawWebhook = input?.webhook === undefined || input?.webhook === null ? '' : String(input.webhook).trim()
  const webhook = sameType ? keepSecretValue(rawWebhook, existing.webhook) : rawWebhook

  const rawSignSecret =
    input?.signSecret === undefined || input?.signSecret === null ? '' : String(input.signSecret).trim()
  const signSecret = !def?.hasSignSecret
    ? ''
    : input?.clearSignSecret
      ? ''
      : sameType
        ? keepSecretValue(rawSignSecret, existing.signSecret)
        : rawSignSecret

  const rawSecretToken =
    input?.secretToken === undefined || input?.secretToken === null ? '' : String(input.secretToken).trim()
  const secretToken = !def?.hasSecretToken
    ? ''
    : input?.clearSecretToken
      ? ''
      : sameType
        ? keepSecretValue(rawSecretToken, existing.secretToken)
        : rawSecretToken

  const candidate = {
    id: existing?.id ?? `ch_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    name,
    type,
    webhook,
    ...(signSecret ? { signSecret } : {}),
    ...(secretToken ? { secretToken } : {}),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  const errors = validateGlobalNotificationChannel(candidate)
  if (errors.length) throw new Error(errors[0])

  if (channels.some((row) => row.id !== candidate.id && row.name.toLowerCase() === candidate.name.toLowerCase())) {
    throw new Error(`已存在同名通知渠道「${candidate.name}」`)
  }

  const next = existing ? channels.map((row) => (row.id === candidate.id ? candidate : row)) : [...channels, candidate]
  store.set(storeKeys.notificationChannels, next)
  return safeNotificationChannel(candidate)
}

export function pipelineReferencesNotificationChannel(pipelines, channelId) {
  const refs = []
  for (const pipeline of pipelines) {
    const events = pipeline.notifications?.events
    if (!events || typeof events !== 'object') continue
    const used = NOTIFICATION_EVENT_KEYS.some(
      (key) => Array.isArray(events[key]?.channelIds) && events[key].channelIds.includes(channelId),
    )
    if (used) refs.push(`流水线「${pipeline.name}」`)
  }
  return refs
}

export function deleteNotificationChannel(store, id) {
  const channels = readNotificationChannels(store)
  if (!channels.some((row) => row.id === id)) throw new Error('通知渠道不存在或已被删除')
  const refs = pipelineReferencesNotificationChannel(listPipelines(store), id)
  if (refs.length) throw new Error(`此通知渠道正在被使用，请先解除流水线引用：${refs.join('、')}`)
  store.set(
    storeKeys.notificationChannels,
    channels.filter((row) => row.id !== id),
  )
}

// ---- environments ------------------------------------------------------------

export function readEnvironments(store) {
  const rows = readArray(store, storeKeys.environments)
  return rows.length ? rows : [{ ...initialEnvironment }]
}

export function saveEnvironment(store, input, { runners } = {}) {
  const environments = readEnvironments(store)
  const existing = environments.find((row) => row.id === input?.id)
  const next = sanitizeEnvironment(input, existing)
  if (next.host !== 'local') {
    const list = runners ?? readRunners(store)
    if (!list.some((runner) => runner.id === next.host)) throw new Error('请选择有效的部署机器')
  }
  if (!existing && environments.length >= 24) throw new Error('部署环境已达 24 个')
  store.set(storeKeys.environments, existing ? environments.map((row) => (row.id === next.id ? next : row)) : [...environments, next])
  return next
}

export function pipelineReferencesEnvironment(pipelines, environmentId) {
  const refs = []
  for (const pipeline of pipelines) {
    for (const stage of pipeline.stages ?? []) {
      for (const node of stage.nodes ?? []) {
        if (node.type === 'deploy' && node.params?.environmentId === environmentId)
          refs.push(`流水线「${pipeline.name}」节点「${node.name}」`)
      }
    }
  }
  return refs
}

export function deleteEnvironment(store, id, { activeEnvironmentIds } = {}) {
  const environments = readEnvironments(store)
  if (!environments.some((row) => row.id === id)) throw new Error('部署环境不存在或已被删除')
  const refs = pipelineReferencesEnvironment(listPipelines(store), id)
  if (refs.length) throw new Error(`此部署环境正在被使用，请先解除绑定：${refs.join('、')}`)
  if (activeEnvironmentIds?.has(id)) throw new Error('该部署环境有流水线正在运行，请等待其结束后再删除')
  store.set(
    storeKeys.environments,
    environments.filter((row) => row.id !== id),
  )
  store.delete(storeKeys.deployment(id))
  store.delete(storeKeys.deploymentHistory(id))
  store.delete(storeKeys.healthHistory(id))
  const deployed = readArray(store, storeKeys.deploymentIndex)
  if (deployed.includes(id))
    store.set(
      storeKeys.deploymentIndex,
      deployed.filter((item) => item !== id),
    )
}

// ---- runs --------------------------------------------------------------------

export function readRun(store, runId) {
  if (!runId) return null
  const run = store.get(storeKeys.run(runId))
  return run?.id ? run : null
}

export function persistRun(store, run) {
  // 宿主 owned store 只接受纯 JSON 数据；运行记录里常有 error: undefined 等字段，直接写入会被拒绝。
  store.set(storeKeys.run(run.id), JSON.parse(JSON.stringify(run)))
}

export function registerRun(store, run) {
  const history = readArray(store, storeKeys.runs)
  for (const stale of history.slice(MAX_RUN_HISTORY - 1)) {
    if (typeof stale === 'string') store.delete(storeKeys.run(stale))
  }
  store.set(storeKeys.runs, [run.id, ...history.slice(0, MAX_RUN_HISTORY - 1)])
  persistRun(store, run)
}

export function listRunIds(store) {
  return readArray(store, storeKeys.runs)
}

export function listRuns(store) {
  return listRunIds(store)
    .map((id) => readRun(store, id))
    .filter(Boolean)
}

export function runSummary(run) {
  return {
    id: run.id,
    ...(run.pipelineId !== undefined && { pipelineId: run.pipelineId }),
    ...(run.pipelineName !== undefined && { pipelineName: run.pipelineName }),
    state: run.state,
    ...(run.startedAt !== undefined && { startedAt: run.startedAt }),
    ...(run.finishedAt !== undefined && { finishedAt: run.finishedAt }),
    ...(run.trigger && { trigger: run.trigger }),
    ...(run.error && { error: run.error }),
    taskCounts: summarizeTaskCounts(run),
    ...(run.approvals?.some((item) => item.status === 'pending') && { pendingApprovals: run.approvals.filter((item) => item.status === 'pending').length }),
  }
}

function summarizeTaskCounts(run) {
  const counts = { pending: 0, running: 0, waiting_approval: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 }
  for (const task of run.nodes ?? run.tasks ?? []) counts[task.state] = (counts[task.state] ?? 0) + 1
  return counts
}

// ---- deployments -------------------------------------------------------------

export function readDeploymentIndex(store) {
  return readArray(store, storeKeys.deploymentIndex)
}

export function readDeployment(store, environmentId) {
  const record = store.get(storeKeys.deployment(environmentId))
  return record && typeof record === 'object' && record.container ? record : null
}

export function writeDeployment(store, environmentId, record) {
  // 宿主 store 只接受纯 JSON，写入前清理 undefined 等非 JSON 字段。
  store.set(storeKeys.deployment(environmentId), JSON.parse(JSON.stringify(record)))
  const index = readDeploymentIndex(store)
  if (!index.includes(environmentId)) store.set(storeKeys.deploymentIndex, [...index, environmentId])
}

export function clearDeployment(store, environmentId) {
  store.delete(storeKeys.deployment(environmentId))
}

export function historyLimitOf(limit) {
  return Number.isInteger(limit) && limit >= 1 && limit <= maxDeploymentHistoryLimit ? limit : maxDeploymentHistory
}

export function readDeploymentHistory(store, environmentId) {
  const current = readDeployment(store, environmentId)
  const stored = readArray(store, storeKeys.deploymentHistory(environmentId))
  const items = [...stored]
  if (current?.container && current.deploymentId && !items.some((item) => item.deploymentId === current.deploymentId))
    items.unshift(current)
  return {
    environmentId,
    ...(current?.deploymentId ? { currentDeploymentId: current.deploymentId } : {}),
    items,
  }
}

export function trimDeploymentHistory(items, currentId, limit = maxDeploymentHistory) {
  const bound = historyLimitOf(limit)
  if (items.length <= bound) return items
  const kept = items.slice(0, bound)
  if (currentId && !kept.some((item) => item.deploymentId === currentId)) {
    const pinned = items.find((item) => item.deploymentId === currentId)
    if (pinned) kept[kept.length - 1] = pinned
  }
  return kept
}

export function appendDeploymentRecord(store, environmentId, record, { currentId, limit } = {}) {
  const stored = readArray(store, storeKeys.deploymentHistory(environmentId))
  const next = [record, ...stored.filter((item) => item.deploymentId !== record.deploymentId)]
  const trimmed = trimDeploymentHistory(next, currentId, limit)
  store.set(storeKeys.deploymentHistory(environmentId), trimmed)
  return trimmed
}

export function readHealthHistory(store, environmentId) {
  return readArray(store, storeKeys.healthHistory(environmentId))
}

export function appendHealthRecord(store, environmentId, record) {
  const items = [record, ...readHealthHistory(store, environmentId)].slice(0, maxHealthHistory)
  store.set(storeKeys.healthHistory(environmentId), items)
  return items
}
