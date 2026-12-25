import { createHash, createHmac, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { evaluateCondition, interpolate } from './expression.mjs'
import {
  checkLocalDocker,
  excludedPattern,
  localCommand,
  maskSecrets,
  shellQuote,
  snapshotDirectory,
  transfer,
} from './pipeline-exec.mjs'
import { TERMINAL_RUN_STATES, compilePipeline } from './pipeline-definition.mjs'
import {
  NOTIFICATION_CHANNEL_DEFINITIONS,
  buildNotificationMessage,
} from './pipeline-notifications.mjs'
import { parseDockerCommand } from './pipeline-exec.mjs'
import {
  SECRET_MASK,
  appendDeploymentRecord,
  appendHealthRecord,
  clearDeployment,
  deleteEnvironment,
  deletePipeline,
  deleteRunner,
  getPipeline,
  listPipelines,
  listRunIds,
  listRuns,
  maskNodeParams,
  persistRun,
  readDeployment,
  readDeploymentIndex,
  readDeploymentHistory,
  readEnvironments,
  readHealthHistory,
  readNotificationChannels,
  readRun,
  readRunners,
  registerRun,
  runSummary,
  saveEnvironment,
  savePipeline,
  saveRunner,
  trimDeploymentHistory,
  writeDeployment,
} from './pipeline-store.mjs'

class NodeError extends Error {
  constructor(message, { nonRetryable = false, cancelRun = false } = {}) {
    super(message)
    this.nonRetryable = nonRetryable
    this.cancelRun = cancelRun
  }
}

const errorText = (error) => {
  if (error instanceof Error) return maskSecrets(error.message)
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string' && error.message) return maskSecrets(error.message)
    try {
      return maskSecrets(JSON.stringify(error).slice(0, 500))
    } catch {
      return maskSecrets(String(error))
    }
  }
  return maskSecrets(String(error))
}

function within(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

const imageNamePattern = /^[a-z0-9][a-z0-9._/-]*$/u
const tagPattern = /^[\w][\w.-]{0,127}$/u
const imageRefPattern =
  /^(?:[a-z0-9][a-z0-9.-]*(?::[1-9]\d{0,4})?\/)?(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*\/)*[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/u
const FEISHU_WEBHOOK_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com'])
const WECOM_WEBHOOK_HOSTS = new Set(['qyapi.weixin.qq.com'])
const DINGTALK_WEBHOOK_HOSTS = new Set(['oapi.dingtalk.com', 'api.dingtalk.com'])
const cosSlugPattern = /^[a-z0-9][a-z0-9-]{1,126}$/u
const isCosOfficialHost = (hostname) =>
  /^[a-z0-9][a-z0-9-]{1,126}\.cos\.[a-z0-9][a-z0-9-]{1,62}\.myqcloud\.com$/u.test(hostname)
const MAX_FILE_NODE_BYTES = 64 * 1024 * 1024

// 校验 realpath 后的目标仍在根目录内，防止通过符号链接逃逸目录边界。
async function realWithin(root, candidate) {
  try {
    const realRoot = await realpath(root)
    const realCandidate = await realpath(candidate)
    return realCandidate === realRoot || within(realRoot, realCandidate)
  } catch {
    return within(root, candidate)
  }
}

function parseIpv4(address) {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return parts
}

export function isBlockedAddress(value) {
  const address = String(value ?? '').trim().replace(/^\[|\]$/gu, '').toLowerCase().split('%')[0]
  const family = isIP(address)
  if (family === 4) {
    const [a, b, c] = parseIpv4(address) ?? [0, 0, 0]
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 0 && c === 0) return true
    if (a === 192 && b === 168) return true
    if (a === 198 && (b === 18 || b === 19)) return true
    return false
  }
  if (family === 6) {
    if (address === '::' || address === '::1') return true
    if (address.startsWith('::ffff:')) {
      const tail = address.slice(7)
      if (isIP(tail) === 4) return isBlockedAddress(tail)
      return true
    }
    const first = address.split(':')[0]
    if (/^f[cd][0-9a-f]{0,2}$/u.test(first)) return true
    if (/^fe[89ab][0-9a-f]?$/u.test(first)) return true
    if (/^ff[0-9a-f]{0,2}$/u.test(first)) return true
    return false
  }
  return true
}

async function assertPublicHttpUrl(
  raw,
  label,
  { allowedHosts, allowedHostPredicate, allowedHostsMessage, lookupHost } = {},
) {
  const parsed = requireHttpUrl(raw, label)
  const hostname = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  if (allowedHosts && !allowedHosts.has(hostname))
    throw new Error(
      allowedHostsMessage ?? `${label}必须是飞书或 Lark 官方 Webhook 地址（open.feishu.cn / open.larksuite.com）`,
    )
  if (allowedHostPredicate && !allowedHostPredicate(hostname))
    throw new Error(allowedHostsMessage ?? `${label}域名不在允许列表中`)
  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) throw new Error(`${label}不能指向本机、内网或保留地址`)
    return parsed
  }
  let addresses
  try {
    addresses = await (lookupHost ?? ((host) => lookup(host, { all: true, verbatim: true })))(hostname)
  } catch {
    throw new Error(`无法解析${label}域名：${hostname}`)
  }
  const list = Array.isArray(addresses) ? addresses : [addresses]
  if (!list.length) throw new Error(`无法解析${label}域名：${hostname}`)
  for (const item of list) {
    const address = typeof item === 'string' ? item : item?.address
    if (!address || isBlockedAddress(address))
      throw new Error(`${label}不能指向本机、内网或保留地址`)
  }
  return parsed
}

function checkedCommand(result, label) {
  if (result.code !== 0) throw new Error(`${label}失败${result.code ? `（退出码 ${result.code}）` : ''}`)
  return `${result.stdout ?? ''}`.trim()
}

function outputTail(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
}

const MAX_HTTP_RESPONSE_CHARS = 64 * 1024
const headerNamePattern = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u

function parseHeaderText(text) {
  const headers = {}
  let index = 0
  for (const raw of String(text ?? '').split(/\r?\n/u)) {
    const line = raw.trim()
    if (!line) continue
    index += 1
    const separator = line.indexOf(':')
    if (separator <= 0) throw new Error(`请求头第 ${index} 行格式应为 Key: Value`)
    const name = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (!headerNamePattern.test(name)) throw new Error(`请求头第 ${index} 行名称无效`)
    headers[name] = value
  }
  return headers
}

async function readLimitedResponse(response, limit = MAX_HTTP_RESPONSE_CHARS) {
  const reader = response.body?.getReader?.()
  if (!reader) return (await response.text()).slice(0, limit)
  const decoder = new TextDecoder()
  let output = ''
  try {
    while (output.length < limit) {
      const { done, value } = await reader.read()
      if (done) break
      output += decoder.decode(value, { stream: true })
    }
    if (output.length < limit) output += decoder.decode()
  } finally {
    if (output.length >= limit) await reader.cancel().catch(() => {})
  }
  return output.slice(0, limit)
}

function requireHttpUrl(raw, label) {
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    parsed = null
  }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error(`${label}必须是有效的 HTTP 或 HTTPS 地址`)
  return parsed
}

function feishuSignature(secret, timestamp) {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64')
}

function dingtalkSignature(secret, timestamp) {
  return createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64')
}

function cosUrlEncode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function cosAuthorization({
  method,
  uriPathname,
  host,
  secretId,
  secretKey,
  nowSec = Math.floor(Date.now() / 1000),
}) {
  const keyTime = `${nowSec - 60};${nowSec + 3600}`
  const signKey = createHmac('sha1', secretKey).update(keyTime).digest('hex')
  const httpString = `${method.toLowerCase()}\n${uriPathname}\n\nhost=${cosUrlEncode(host.toLowerCase())}\n`
  const stringToSign = `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`
  const signature = createHmac('sha1', signKey).update(stringToSign).digest('hex')
  return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=host&q-url-param-list=&q-signature=${signature}`
}

async function readLimitedBytes(response, maxBytes = MAX_FILE_NODE_BYTES) {
  const contentLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    throw new Error(`文件大小超过上限（${Math.round(maxBytes / (1024 * 1024))} MiB）`)
  }
  const reader = response.body?.getReader?.()
  if (!reader) {
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes)
      throw new Error(`文件大小超过上限（${Math.round(maxBytes / (1024 * 1024))} MiB）`)
    return Buffer.from(ab)
  }
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(`文件大小超过上限（${Math.round(maxBytes / (1024 * 1024))} MiB）`)
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks, total)
}

function bufferTextPreview(buffer, secrets) {
  const probe = buffer.subarray(0, Math.min(buffer.byteLength, 8192))
  if (probe.includes(0)) return null
  const decoded = buffer.subarray(0, Math.min(buffer.byteLength, 16384)).toString('utf8')
  return maskSecrets(decoded, secrets).slice(0, 4000)
}

async function resolveSafeProjectFile(projectDir, rawRelPath, label, { mustExist = false } = {}) {
  const trimmed = String(rawRelPath ?? '').trim()
  if (!trimmed) throw new Error(`请填写${label}`)
  if (/[\r\n\0]/u.test(trimmed)) throw new Error(`${label}不能包含换行符`)
  if (
    trimmed === '.' ||
    /[\\/]$/u.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-z]:/iu.test(trimmed) ||
    trimmed.split(/[\\/]/u).includes('..')
  ) {
    throw new Error(`${label}必须是项目目录内的相对文件路径，不能包含 ..`)
  }
  const realRoot = await realpath(projectDir)
  const targetPath = resolve(realRoot, trimmed)
  if (targetPath === realRoot || !within(realRoot, targetPath)) {
    throw new Error(`${label}必须位于项目目录内`)
  }
  let ancestor = dirname(targetPath)
  while (!existsSync(ancestor) && ancestor !== realRoot) {
    const next = dirname(ancestor)
    if (next === ancestor) break
    ancestor = next
  }
  const realAncestor = await realpath(ancestor)
  if (realAncestor !== realRoot && !within(realRoot, realAncestor)) {
    throw new Error(`${label}不能通过符号链接越出项目目录`)
  }
  if (existsSync(targetPath)) {
    const stat = await lstat(targetPath)
    if (stat.isSymbolicLink()) throw new Error(`${label}不能指向符号链接`)
    if (stat.isDirectory()) throw new Error(`${label}不能是目录`)
    if (mustExist && !stat.isFile()) throw new Error(`${label}不是普通文件`)
  } else if (mustExist) {
    throw new Error(`${label}不存在：${trimmed}`)
  }
  return {
    fullPath: targetPath,
    relPath: relative(realRoot, targetPath).replaceAll('\\', '/'),
  }
}

function envForNode(runCtx, rec, extra = {}) {
  const env = {}
  for (const [name, value] of Object.entries(runCtx.vars)) env[name] = String(value)
  env.AGH_RUN_ID = runCtx.run.id
  env.AGH_PIPELINE_NAME = runCtx.run.pipelineName
  env.AGH_NODE_NAME = rec.name
  env.AGH_WORKSPACE = runCtx.workspace
  return { ...env, ...extra }
}

async function withLock(map, key, fn) {
  const previous = map.get(key) ?? Promise.resolve()
  let release
  const next = new Promise((resolveRelease) => {
    release = resolveRelease
  })
  const tail = previous.then(() => next)
  map.set(key, tail)
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (map.get(key) === tail) map.delete(key)
  }
}

export function startPipelineRuntime(init, io = {}) {
  const store = init.store
  const activeRuns = new Map()
  const environmentLocks = new Map()
  const pendingApprovals = new Map()
  const injectedTransport = io.transport ?? null
  let runtimeTransportCache = null
  let runtimeTransportPromise = null
  const getRuntimeTransport = async () => {
    if (runtimeTransportCache) return runtimeTransportCache
    if (!runtimeTransportPromise)
      runtimeTransportPromise = import('./generated/cicd-backend.mjs').then(
        (module) => new module.Ssh2Transport(),
      )
    runtimeTransportCache = await runtimeTransportPromise
    return runtimeTransportCache
  }
  const runLocal = io.localCommand ?? localCommand
  const resolveDocker = io.resolveDockerBinary ?? (async () => 'docker')
  const fetchImpl = io.fetch ?? fetch

  // 插件重启后遗留的运行结果无法确认，统一标记为待核对。
  for (const runId of listRunIds(store)) {
    const run = readRun(store, runId)
    if (run && ['running', 'waiting_approval'].includes(run.state)) {
      for (const approval of run.approvals ?? []) {
        if (approval.status === 'pending') approval.status = 'cancelled'
      }
      for (const node of run.nodes ?? []) {
        if (['running', 'waiting_approval'].includes(node.state)) {
          node.state = 'cancelled'
          node.error = '插件重启前未确认运行结果'
        }
      }
      run.state = 'unknown'
      run.error = '插件重启前未确认运行结果'
      run.finishedAt = run.finishedAt ?? new Date().toISOString()
      persistRun(store, run)
    }
  }

  init.onShutdown(async () => {
    const tasks = [...activeRuns.values()]
    if (!tasks.length) return { state: 'settled' }
    for (const task of tasks) {
      task.shuttingDown = true
      task.controller.abort()
    }
    const cutoff = new AbortController()
    try {
      return await Promise.race([
        Promise.all(tasks.map((task) => task.finished)).then(() => ({ state: 'settled' })),
        pause(4500, { state: 'unknown' }, { signal: cutoff.signal }),
      ])
    } finally {
      cutoff.abort()
    }
  })

  // ---- 主机工具：本机命令 + 本机 Docker + SSH Runner ---------------------------

  function createHostTools(signal) {
    let dockerBinary
    let dockerInfo
    const sessions = new Map()
    const local = (command, args, options = {}) =>
      runLocal(command, args, { signal, timeoutMs: 60_000, ...options })
    async function ensureDocker() {
      if (dockerInfo) return dockerInfo
      dockerBinary = dockerBinary ?? (await resolveDocker())
      if (!dockerBinary) throw new Error('本机未检测到 Docker，请安装并启动 Docker Desktop')
      dockerInfo = await checkLocalDocker(dockerBinary, signal, (command, args, options) =>
        runLocal(command, args, options),
      )
      return dockerInfo
    }
    async function localDocker(args, options = {}) {
      const checked = await ensureDocker()
      return runLocal(dockerBinary, ['--context', checked.context, ...args], {
        signal,
        timeoutMs: 60_000,
        ...options,
      })
    }
    async function openSession(runner) {
      if (sessions.has(runner.id)) return sessions.get(runner.id)
      if (!runner.fingerprint || (runner.jump && !runner.jump.fingerprint))
        throw new Error(`Runner「${runner.name}」尚未确认主机指纹，请在配置页测试并确认`)
      const config = {
        host: runner.host,
        port: runner.port,
        username: runner.username,
        authType: runner.authType,
        ...(runner.privateKey && { privateKey: runner.privateKey }),
        ...(runner.password && { password: runner.password }),
        ...(runner.jump && {
          jump: {
            host: runner.jump.host,
            port: runner.jump.port,
            username: runner.jump.username,
            authType: runner.jump.authType,
            ...(runner.jump.privateKey && { privateKey: runner.jump.privateKey }),
            ...(runner.jump.password && { password: runner.jump.password }),
          },
        }),
      }
      const transport = injectedTransport ?? (await getRuntimeTransport())
      const session = await transport.connect(config, runner.fingerprint, runner.jump?.fingerprint)
      sessions.set(runner.id, session)
      return session
    }
    async function remote(runner, command, options = {}) {
      const session = await openSession(runner)
      return session.exec(command, { signal, timeoutMs: 60_000, ...options })
    }
    async function remoteDocker(runner, args, options = {}) {
      return remote(runner, `docker ${args.map(shellQuote).join(' ')}`, options)
    }
    function close() {
      for (const session of sessions.values()) session.close()
      sessions.clear()
    }
    return { signal, local, ensureDocker, localDocker, openSession, remote, remoteDocker, sessions, close }
  }

  // ---- 部署实施：本机或 Runner 目标 --------------------------------------------

  async function resolveHost(tools, runners, hostId) {
    if (hostId === 'local') return { host: 'local', runner: null }
    const runner = runners.find((item) => item.id === hostId)
    if (!runner) throw new Error('部署环境的目标机器不存在或已被删除')
    if (!runner.fingerprint || (runner.jump && !runner.jump.fingerprint))
      throw new Error(`Runner「${runner.name}」尚未确认主机指纹，请先在配置页测试并确认`)
    return { host: runner.id, runner }
  }

  async function hostDocker(tools, hostInfo, args, options = {}) {
    return hostInfo.host === 'local'
      ? tools.localDocker(args, options)
      : tools.remoteDocker(hostInfo.runner, args, options)
  }

  async function ensureImageOnHost(tools, hostInfo, image, { signal, tmpDir }) {
    const inspected = await hostDocker(
      tools,
      hostInfo,
      ['image', 'inspect', '--format', '{{.Id}}', image],
      { signal, timeoutMs: 15_000 },
    )
    if (inspected.code === 0 && inspected.stdout.trim()) return inspected.stdout.trim()
    if (hostInfo.host === 'local') throw new Error(`本机不存在镜像 ${image}，请先构建镜像`)
    const local = await tools.localDocker(['image', 'inspect', '--format', '{{.Id}}', image], {
      signal,
      timeoutMs: 15_000,
    })
    if (local.code !== 0 || !local.stdout.trim())
      throw new Error(`部署目标机器上不存在镜像 ${image}，本机也没有该镜像；请先推送镜像并在目标机器拉取`)
    const archive = join(tmpDir, `image-${randomUUID().slice(0, 8)}.tar`)
    await mkdir(tmpDir, { recursive: true })
    const saved = await tools.localDocker(['image', 'save', '-o', archive, image], {
      signal,
      timeoutMs: 300_000,
    })
    if (saved.code !== 0) throw new Error('导出本机镜像失败')
    const runner = hostInfo.runner
    const remoteDir = `${String(runner.workdir || '/tmp/agh-runner').replace(/\/+$/u, '')}/deploy-${randomUUID().slice(0, 8)}`
    const session = await tools.openSession(runner)
    const prepared = await session.exec(`mkdir -p ${shellQuote(remoteDir)}`, { signal, timeoutMs: 15_000 })
    if (prepared.code !== 0) throw new Error('创建 Runner 临时目录失败')
    await transfer(session, 'upload', archive, `${remoteDir}/image.tar`, signal)
    const loaded = await session.exec(`docker load -i ${shellQuote(`${remoteDir}/image.tar`)}`, {
      signal,
      timeoutMs: 300_000,
    })
    await session.exec(`rm -rf ${shellQuote(remoteDir)}`, { timeoutMs: 10_000 })
    await rm(archive, { force: true }).catch(() => {})
    if (loaded.code !== 0) throw new Error('在部署目标机器导入镜像失败')
    const verify = await hostDocker(
      tools,
      hostInfo,
      ['image', 'inspect', '--format', '{{.Id}}', image],
      { signal, timeoutMs: 15_000 },
    )
    if (verify.code !== 0 || !verify.stdout.trim()) throw new Error('部署目标机器上的镜像校验失败')
    return verify.stdout.trim()
  }

  async function probeHttp(tools, hostInfo, port, path, signal) {
    const url = `http://127.0.0.1:${port}${path}`
    if (hostInfo.host === 'local') {
      return fetchImpl(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
      }).then(
        (response) => {
          void response.body?.cancel().catch(() => {})
          return response.ok
        },
        () => false,
      )
    }
    const result = await tools
      .remote(hostInfo.runner, `curl --fail --silent --max-time 2 ${shellQuote(url)}`, {
        signal,
        timeoutMs: 3500,
      })
      .catch(() => ({ code: 1 }))
    return result.code === 0
  }

  async function deployImage({
    tools,
    signal,
    env,
    image,
    runners,
    kind = 'deploy',
    runId,
    pipelineId,
    pipelineName,
    nodeId,
    nodeName,
    tmpDir,
    onLog,
  }) {
    const log = (text) => onLog?.(text)
    const hostInfo = await resolveHost(tools, runners, env.host)
    const imageId = await ensureImageOnHost(tools, hostInfo, image, { signal, tmpDir })
    const previous = readDeployment(store, env.id)
    const canReplace = Boolean(previous?.container && previous.host === env.host)
    const container = `agh-pl-${(runId ?? randomUUID()).replaceAll('-', '').slice(0, 8)}-${randomUUID().slice(0, 4)}`
    let stopRequested = false
    let attempted = false
    let containerId
    try {
      if (canReplace) {
        const running = await hostDocker(
          tools,
          hostInfo,
          ['container', 'inspect', '--format', '{{.State.Running}}', previous.container],
          { signal, timeoutMs: 10_000 },
        )
        if (running.code === 0 && running.stdout.trim() === 'true') {
          stopRequested = true
          const stopped = await hostDocker(tools, hostInfo, ['container', 'stop', previous.container], {
            signal,
            timeoutMs: 35_000,
          })
          if (stopped.code !== 0) throw new Error('停止旧容器失败')
          log(`已停止旧容器 ${previous.container}`)
        }
      }
      attempted = true
      const args = [
        'run',
        '-d',
        '--pull=never',
        '--name',
        container,
        '--label',
        `agnes.pipeline.run=${runId ?? ''}`,
        '--publish',
        `${env.bind}:${env.port}:${env.containerPort}`,
        '--env',
        `PORT=${env.containerPort}`,
        imageId,
      ]
      const started = await hostDocker(tools, hostInfo, args, { signal, timeoutMs: 45_000 })
      if (started.code !== 0) throw new Error(`启动容器失败：${outputTail(started).slice(-500)}`)
      containerId = started.stdout.trim()
      for (let attempt = 0; ; attempt += 1) {
        const running = await hostDocker(
          tools,
          hostInfo,
          ['container', 'inspect', '--format', '{{.State.Running}}', container],
          { signal, timeoutMs: 10_000 },
        )
        if (running.code !== 0 || running.stdout.trim() !== 'true') throw new Error('部署容器已退出')
        if (!env.healthPath) break
        if (await probeHttp(tools, hostInfo, env.port, env.healthPath, signal)) break
        if (attempt >= 19) throw new Error('容器在等待时间内未通过健康检查')
        await pause(1000, undefined, { signal })
      }
    } catch (error) {
      const cleanupSignal = AbortSignal.timeout(8000)
      const cleanup = { signal: cleanupSignal, timeoutMs: 6000 }
      let recovery
      if (attempted)
        await hostDocker(tools, hostInfo, ['container', 'rm', '-f', container], cleanup).catch(() => {})
      if (stopRequested && previous?.container) {
        const startOld = await hostDocker(tools, hostInfo, ['container', 'start', previous.container], cleanup).catch(
          () => ({ code: 1 }),
        )
        if (startOld.code === 0) log(`已尝试恢复旧容器 ${previous.container}`)
        let ready = false
        if (previous.healthPath) {
          const recoverySignal = AbortSignal.timeout(6500)
          try {
            for (let index = 0; index < 12; index += 1) {
              if (await probeHttp(tools, hostInfo, env.port, previous.healthPath, recoverySignal)) {
                ready = true
                break
              }
              await pause(500, undefined, { signal: recoverySignal })
            }
          } catch {
            ready = false
          }
        }
        recovery = startOld.code === 0
          ? previous.healthPath
            ? ready
              ? '旧服务已恢复，健康检查通过。'
              : '旧容器已启动，但旧服务未通过健康检查。'
            : '旧容器已恢复运行。'
          : '未能确认旧服务恢复。'
        log(recovery)
      }
      const message = errorText(error)
      const failedId = randomUUID()
      const now = new Date().toISOString()
      appendDeploymentRecord(
        store,
        env.id,
        {
          deploymentId: failedId,
          environmentId: env.id,
          pipelineId,
          pipelineName,
          runId,
          nodeId,
          nodeName,
          kind,
          imageRef: image,
          imageId,
          deployedAt: now,
          healthStatus: 'failed',
          error: message,
          ...(recovery && { recovery }),
          ...(previous?.container && { container: container }),
        },
        { currentId: readDeployment(store, env.id)?.deploymentId, limit: env.historyLimit },
      )
      const wrapped = new Error(message)
      wrapped.recovery = recovery
      throw wrapped
    }
    if (stopRequested && previous?.container)
      await hostDocker(tools, hostInfo, ['container', 'rm', previous.container], {
        signal: AbortSignal.timeout(8000),
        timeoutMs: 8000,
      }).catch(() => {})
    const now = new Date().toISOString()
    const deploymentId = randomUUID()
    const healthStatus = env.healthPath ? 'healthy' : 'unchecked'
    const url = env.url || (hostInfo.host === 'local' ? `http://127.0.0.1:${env.port}` : '')
    const record = {
      deploymentId,
      environmentId: env.id,
      environmentName: env.name,
      pipelineId,
      pipelineName,
      runId,
      nodeId,
      nodeName,
      kind,
      image,
      imageId,
      container,
      containerId,
      host: hostInfo.host,
      bind: env.bind,
      port: env.port,
      containerPort: env.containerPort,
      url,
      healthPath: env.healthPath,
      state: 'running',
      deployedAt: now,
      startedAt: now,
      healthStatus,
    }
    appendDeploymentRecord(
      store,
      env.id,
      { ...record, imageRef: image, healthStatus },
      { currentId: deploymentId, limit: env.historyLimit },
    )
    writeDeployment(store, env.id, record)
    log(`容器 ${container} 已启动${url ? `，访问地址 ${url}` : ''}`)
    return { container, containerId, url, host: hostInfo.host, port: env.port, image, imageId, deploymentId }
  }

  // ---- 运行期：节点作用域与步骤执行 --------------------------------------------

  function buildScope(runCtx, rec) {
    const needs = {}
    for (const node of runCtx.run.nodes) {
      needs[node.name] = { outputs: node.outputs ?? {}, status: node.state }
    }
    return {
      vars: runCtx.vars,
      needs,
      run: {
        id: runCtx.run.id,
        pipelineId: runCtx.run.pipelineId,
        pipelineName: runCtx.run.pipelineName,
        trigger: runCtx.run.trigger ?? 'manual',
      },
      node: { id: rec.id, name: rec.name, type: rec.type },
    }
  }

  function render(template, scope, label) {
    if (template === undefined || template === null) return ''
    if (typeof template !== 'string') return String(template)
    try {
      return interpolate(template, scope)
    } catch (error) {
      throw new Error(`${label}表达式求值失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function appendLog(runCtx, rec, text, { immediate = false } = {}) {
    const masked = maskSecrets(String(text ?? ''), runCtx.secrets)
    if (!masked) return
    rec.log = `${rec.log ? `${rec.log}\n` : ''}${masked}`.slice(-14_000)
    if (immediate) {
      persistRun(store, runCtx.run)
      runCtx.lastPersist = Date.now()
    } else {
      const now = Date.now()
      if (!runCtx.persistTimer && now - (runCtx.lastPersist ?? 0) > 150) {
        runCtx.lastPersist = now
        persistRun(store, runCtx.run)
      } else if (!runCtx.persistTimer) {
        runCtx.persistTimer = setTimeout(() => {
          runCtx.persistTimer = null
          if (!runCtx.finished) persistRun(store, runCtx.run)
        }, 180)
        runCtx.persistTimer.unref?.()
      }
    }
  }

  function ancestorIds(def, byId) {
    const result = new Set()
    const queue = [...(def.dependsOn ?? [])]
    while (queue.length) {
      const id = queue.shift()
      if (result.has(id)) continue
      result.add(id)
      for (const parent of byId.get(id)?.dependsOn ?? []) queue.push(parent)
    }
    return result
  }

  function upstreamImage(runCtx, def) {
    const ancestors = ancestorIds(def, runCtx.defsById)
    let fallback
    for (const node of runCtx.run.nodes) {
      if (node.state !== 'succeeded' || !node.outputs?.image) continue
      if (ancestors.has(node.id)) return node.outputs.image
      fallback = node.outputs.image
    }
    return fallback
  }

  function localShellCommand(shell, script) {
    const requested = shell === 'auto' ? (process.platform === 'win32' ? 'cmd' : 'bash') : shell
    if (requested === 'powershell') {
      const command = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
      return { command, args: ['-NoProfile', '-NonInteractive', '-Command', script] }
    }
    if (requested === 'cmd') {
      return process.platform === 'win32'
        ? { command: 'cmd.exe', args: ['/d', '/s', '/c', script] }
        : { command: 'sh', args: ['-c', script] }
    }
    if (requested === 'bash') return { command: 'bash', args: ['-lc', script] }
    throw new Error(`不支持的 Shell 类型：${requested}`)
  }

  function allowedRoots(runCtx) {
    const roots = [runCtx.workspace]
    const source = runCtx.compiled?.pipeline?.source
    if (source?.kind === 'local' && source.directory) roots.push(resolve(source.directory))
    return roots
  }

  async function resolveNodePath(runCtx, raw, label) {
    const resolved = isAbsolute(raw) ? resolve(raw) : resolve(runCtx.workspace, raw)
    if (!existsSync(resolved)) throw new Error(`${label}不存在：${resolved}`)
    let real
    try {
      real = await realpath(resolved)
    } catch {
      throw new Error(`${label}不存在：${resolved}`)
    }
    for (const root of allowedRoots(runCtx)) {
      let realRoot
      try {
        realRoot = await realpath(root)
      } catch {
        continue
      }
      if (real === realRoot || within(realRoot, real)) return real
    }
    throw new Error(`${label}必须位于运行工作区或本地代码来源目录内：${resolved}`)
  }

  async function executeLocalScript({
    runCtx,
    rec,
    script,
    shell,
    cwd,
    signal,
    timeoutMs,
    env,
  }) {
    const { command, args } = localShellCommand(shell, script)
    const result = await runLocal(command, args, {
      cwd,
      signal,
      timeoutMs,
      env: { ...envForNode(runCtx, rec), ...env },
      onData: (chunk) => appendLog(runCtx, rec, chunk),
    })
    return result
  }

  function runnerWorkdir(runner, workdirParam) {
    const base = String(runner.workdir || '/tmp/agh-runner').replace(/\/+$/u, '') || '/tmp/agh-runner'
    const value = String(workdirParam ?? '').trim().replace(/\/+$/u, '')
    if (!value) return base
    if (value.startsWith('/')) return value.replace(/\/{2,}/gu, '/')
    return `${base}/${value.replace(/^\/+/u, '')}`
  }

  async function runRunnerScript(runCtx, rec, def, rendered, scope, signal) {
    const runnerId = def.params.runnerId
    const runner = runCtx.runners.get(runnerId)
    if (!runner) throw new Error(`Runner「${runnerId}」不存在或已删除`)
    return withLock(runCtx.runnerLocks, runnerId, async () => {
      const session = await runCtx.tools.openSession(runner)
      const workdirRaw = render(def.params.workdir ?? '', scope, '工作目录').trim()
      if (/[\r\n\0]/u.test(workdirRaw)) throw new Error('Runner 工作目录不能包含换行符')
      if (workdirRaw.split(/[\\/]/u).includes('..')) throw new Error('Runner 工作目录不能包含 ..')
      const remoteWorkdir = runnerWorkdir(runner, workdirRaw)
      const env = envForNode(runCtx, rec, { AGH_WORKSPACE: remoteWorkdir, AGH_WORKDIR: remoteWorkdir })
      const exports = Object.entries(env)
        .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
        .join('\n')
      const command = `mkdir -p ${shellQuote(remoteWorkdir)} && cd ${shellQuote(remoteWorkdir)} && sh -c ${shellQuote(`${exports}\n${rendered.script}`)}`
      const result = await session.exec(command, {
        signal,
        timeoutMs: 0,
        onData: (chunk) => appendLog(runCtx, rec, chunk),
      })
      if (signal.aborted) throw signal.reason ?? new Error('已取消')
      return { result, workdir: remoteWorkdir }
    })
  }

  async function executeNodeOnce(runCtx, rec, def, attemptSignal) {
    attemptSignal.throwIfAborted()
    const scope = buildScope(runCtx, rec)
    const params = def.params ?? {}
    if (def.type === 'approval') {
      return requestApproval(runCtx, rec, def, scope, attemptSignal)
    }
    if (def.type === 'script') {
      const script = render(params.script, scope, '脚本')
      if (!script.trim()) throw new Error('脚本内容为空')
      const cwdRaw = render(params.cwd ?? '', scope, '工作目录').trim() || '.'
      const cwd = await resolveNodePath(runCtx, cwdRaw, '工作目录')
      const result = await runLocalShell(runCtx, rec, script, params.shell, cwd, attemptSignal)
      if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
      if (result.code !== 0) throw new Error(`命令执行失败（退出码 ${result.code}）`)
      return { stdout: maskSecrets(result.stdout.trim(), runCtx.secrets).slice(-4000) }
    }
    if (def.type === 'docker') {
      const mode = params.mode || 'commands'
      const projectDirRaw = render(params.projectDir ?? '', scope, '项目目录').trim()
      if (!projectDirRaw) throw new Error('请填写本机 Docker 的项目目录')
      const projectDir = await resolveNodePath(runCtx, projectDirRaw, '项目目录')
      await runCtx.tools.ensureDocker()
      if (mode === 'commands') {
        const script = render(params.commands, scope, '命令脚本')
        if (!script.trim()) throw new Error('Docker 命令为空')
        const lines = script
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#'))
        for (const line of lines) {
          appendLog(runCtx, rec, `$ ${line}`, { immediate: true })
          const args = parseDockerCommand(line)
          const result = await runCtx.tools.localDocker(args, {
            signal: attemptSignal,
            cwd: projectDir,
            timeoutMs: 0,
          })
          if (result.stdout) appendLog(runCtx, rec, result.stdout)
          if (result.stderr) appendLog(runCtx, rec, result.stderr)
          if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
          if (result.code !== 0) throw new Error(`Docker 命令执行失败（退出码 ${result.code}）：${line.slice(0, 120)}`)
        }
        return {}
      }
      if (mode === 'build') {
        const contextRel = render(params.context || '.', scope, '构建上下文').trim() || '.'
        const dockerfileRel = render(params.dockerfile || 'Dockerfile', scope, 'Dockerfile').trim() || 'Dockerfile'
        const contextPath = resolve(projectDir, contextRel)
        const dockerfilePath = resolve(projectDir, dockerfileRel)
        if (!(await realWithin(projectDir, contextPath))) throw new Error('构建上下文必须位于项目目录内')
        if (!(await realWithin(projectDir, dockerfilePath))) throw new Error('Dockerfile 必须位于项目目录内')
        const imageName = render(params.imageName || 'app', scope, '镜像名称').trim()
        const tag = render(params.tag || 'latest', scope, '镜像标签').trim() || 'latest'
        if (!imageNamePattern.test(imageName))
          throw new Error('镜像名称格式无效，例如 app 或 localhost:5000/app')
        if (!tagPattern.test(tag)) throw new Error('镜像标签格式无效')
        const image = `${imageName}:${tag}`
        const result = await runCtx.tools.localDocker(
          ['build', '-t', image, '--file', dockerfilePath, contextPath],
          { signal: attemptSignal, timeoutMs: 20 * 60_000 },
        )
        if (result.stdout) appendLog(runCtx, rec, result.stdout)
        if (result.stderr) appendLog(runCtx, rec, result.stderr)
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        if (result.code !== 0) {
          const tail = outputTail(result).split(/\r?\n/u).filter(Boolean).slice(-3).join(' | ')
          throw new Error(`镜像构建失败（退出码 ${result.code}）${tail ? `：${tail.slice(0, 300)}` : ''}`)
        }
        return { image }
      }
      if (mode === 'push') {
        const sourceRaw = render(params.sourceImage ?? '', scope, '源镜像').trim()
        const source = sourceRaw || upstreamImage(runCtx, def)
        if (!source) throw new Error('未指定源镜像，且上游节点没有输出镜像')
        if (!imageRefPattern.test(source) || /[\r\n]/u.test(source)) throw new Error('源镜像地址格式无效')
        const target = render(params.targetImage ?? '', scope, '目标镜像').trim()
        if (!target) throw new Error('请填写目标镜像地址')
        if (!imageRefPattern.test(target) || /[\r\n]/u.test(target))
          throw new Error('目标镜像地址格式无效，例如 registry/app:latest')
        const tagged = await runCtx.tools.localDocker(['tag', source, target], { signal: attemptSignal, timeoutMs: 60_000 })
        if (tagged.code !== 0) throw new Error(`镜像打标失败：${outputTail(tagged).slice(-300)}`)
        appendLog(runCtx, rec, `docker tag ${source} ${target}`)
        const pushed = await runCtx.tools.localDocker(['push', target], { signal: attemptSignal, timeoutMs: 20 * 60_000 })
        if (pushed.stdout) appendLog(runCtx, rec, pushed.stdout)
        if (pushed.stderr) appendLog(runCtx, rec, pushed.stderr)
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        if (pushed.code !== 0) {
          const tail = outputTail(pushed).split(/\r?\n/u).filter(Boolean).slice(-3).join(' | ')
          throw new Error(`镜像推送失败（退出码 ${pushed.code}）${tail ? `：${tail.slice(0, 300)}` : ''}`)
        }
        return { image: target }
      }
      throw new Error(`不支持的 Docker 执行方式：${mode}`)
    }
    if (def.type === 'runner') {
      const script = render(params.script, scope, 'Runner 脚本')
      if (!script.trim()) throw new Error('Runner 脚本为空')
      const { result } = await runRunnerScript(runCtx, rec, def, { script }, scope, attemptSignal)
      if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
      if (result.code !== 0) throw new Error(`Runner 命令执行失败（退出码 ${result.code}）`)
      return { stdout: maskSecrets(result.stdout.trim(), runCtx.secrets).slice(-4000) }
    }
    if (def.type === 'file_write') {
      const projectDirRaw = render(params.projectDir ?? '', scope, '项目目录').trim() || '.'
      const projectDir = await resolveNodePath(runCtx, projectDirRaw, '项目目录')
      const filePathRaw = render(params.filePath ?? '', scope, '文件名称').trim()
      const { fullPath, relPath } = await resolveSafeProjectFile(projectDir, filePathRaw, '文件名称')
      const content = render(params.content ?? '', scope, '文件内容')
      const buffer = Buffer.from(content, 'utf8')
      if (buffer.byteLength > MAX_FILE_NODE_BYTES) {
        throw new Error(`写入文件大小超过上限（${Math.round(MAX_FILE_NODE_BYTES / (1024 * 1024))} MiB）`)
      }
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, buffer)
      appendLog(runCtx, rec, `已写入文件 ${relPath}（${buffer.byteLength} B）`, { immediate: true })
      return { path: relPath, bytes: buffer.byteLength }
    }
    if (def.type === 'file_read') {
      const projectDirRaw = render(params.projectDir ?? '', scope, '项目目录').trim() || '.'
      const projectDir = await resolveNodePath(runCtx, projectDirRaw, '项目目录')
      const filePathRaw = render(params.filePath ?? '', scope, '文件名称').trim()
      const { fullPath, relPath } = await resolveSafeProjectFile(projectDir, filePathRaw, '文件名称')
      const sourceType = (String(render(params.sourceType ?? 'local', scope, '读取来源')).trim() || 'local').toLowerCase()
      let buffer
      if (sourceType === 'local') {
        const sourcePathRaw = render(params.sourcePath ?? '', scope, '宿主机文件路径').trim()
        if (!sourcePathRaw) throw new Error('请填写宿主机文件路径')
        if (/[\r\n\0]/u.test(sourcePathRaw)) throw new Error('宿主机文件路径不能包含换行符')
        const hostPath = isAbsolute(sourcePathRaw) ? resolve(sourcePathRaw) : resolve(runCtx.workspace, sourcePathRaw)
        if (hostPath.split(/[\\/]/u).some((segment) => segment && excludedPattern.test(segment))) {
          throw new Error('出于安全限制，不允许读取密钥、凭据或受保护配置目录中的文件')
        }
        let stat
        try {
          stat = await lstat(hostPath)
        } catch {
          throw new Error(`宿主机文件不存在：${maskSecrets(sourcePathRaw, runCtx.secrets)}`)
        }
        if (stat.isSymbolicLink()) throw new Error('出于安全限制，不允许通过符号链接读取宿主机文件')
        if (!stat.isFile()) throw new Error('宿主机路径不是普通文件')
        if (stat.size > MAX_FILE_NODE_BYTES) {
          throw new Error(`宿主机文件大小超过上限（${Math.round(MAX_FILE_NODE_BYTES / (1024 * 1024))} MiB）`)
        }
        let realHostPath
        try {
          realHostPath = await realpath(hostPath)
        } catch {
          throw new Error(`宿主机文件不存在：${maskSecrets(sourcePathRaw, runCtx.secrets)}`)
        }
        if (realHostPath.split(/[\\/]/u).some((segment) => segment && excludedPattern.test(segment))) {
          throw new Error('出于安全限制，不允许读取密钥、凭据或受保护配置目录中的文件')
        }
        buffer = await readFile(realHostPath)
        appendLog(
          runCtx,
          rec,
          `已从宿主机读取 ${maskSecrets(sourcePathRaw, runCtx.secrets)} → ${relPath}（${buffer.byteLength} B）`,
          { immediate: true },
        )
      } else if (sourceType === 'url') {
        const sourceUrl = render(params.sourceUrl ?? '', scope, '网络文件地址').trim()
        if (!sourceUrl) throw new Error('请填写网络文件地址')
        await assertPublicHttpUrl(sourceUrl, '网络文件地址', { lookupHost: io.lookupHost })
        const maskedUrl = maskSecrets(sourceUrl, runCtx.secrets)
        appendLog(runCtx, rec, `下载网络文件 ${maskedUrl} → ${relPath}`, { immediate: true })
        let response
        try {
          response = await fetchImpl(sourceUrl, {
            method: 'GET',
            signal: attemptSignal,
            redirect: 'manual',
          })
        } catch (error) {
          if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
          throw new Error(`读取网络文件失败：${errorText(error)}`)
        }
        if (response.status >= 300 && response.status < 400) {
          void response.body?.cancel?.().catch(() => {})
          throw new Error(`网络文件地址返回重定向（${response.status}），出于安全考虑不自动跟随，请填写最终地址`)
        }
        if (!response.ok) {
          const detail = maskSecrets(await readLimitedResponse(response, 2048), runCtx.secrets)
          throw new Error(`读取网络文件失败（状态码 ${response.status}）${detail ? `：${detail.slice(0, 300)}` : ''}`)
        }
        buffer = await readLimitedBytes(response, MAX_FILE_NODE_BYTES)
        appendLog(runCtx, rec, `已保存网络文件到 ${relPath}（${buffer.byteLength} B）`)
      } else {
        throw new Error(`不支持的读取来源：${sourceType}`)
      }
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, buffer)
      const preview = bufferTextPreview(buffer, runCtx.secrets)
      return {
        path: relPath,
        bytes: buffer.byteLength,
        ...(preview !== null ? { content: preview } : {}),
      }
    }
    if (def.type === 'cos') {
      const action = (String(render(params.action ?? 'upload', scope, '操作类型')).trim() || 'upload').toLowerCase()
      if (!['upload', 'download'].includes(action)) throw new Error(`不支持的 COS 操作类型：${action}`)
      const region = render(params.region ?? '', scope, '所属地域').trim().toLowerCase()
      const bucket = render(params.bucket ?? '', scope, '存储桶').trim().toLowerCase()
      if (!cosSlugPattern.test(region)) throw new Error('请输入有效的 COS 地域标识，例如 ap-guangzhou')
      if (!cosSlugPattern.test(bucket)) throw new Error('请输入有效的 COS 存储桶名称，例如 examplebucket-1250000000')
      const secretId = render(params.secretId ?? '', scope, 'SecretId').trim()
      const secretKey = render(params.secretKey ?? '', scope, 'SecretKey').trim()
      if (!secretId || !secretKey) throw new Error('请填写 COS SecretId 与 SecretKey')
      if (!runCtx.secrets.includes(secretId)) runCtx.secrets.push(secretId)
      if (!runCtx.secrets.includes(secretKey)) runCtx.secrets.push(secretKey)
      const rawKey = render(params.objectKey ?? '', scope, 'COS 对象路径').trim().replace(/^\/+/u, '')
      if (!rawKey || /[\r\n\0]/u.test(rawKey) || rawKey.split('/').includes('..')) {
        throw new Error('请输入有效的 COS 对象路径（不能包含 .. 或换行符）')
      }
      const projectDirRaw = render(params.projectDir ?? '', scope, '项目目录').trim() || '.'
      const projectDir = await resolveNodePath(runCtx, projectDirRaw, '项目目录')
      const localPathRaw = render(params.localPath ?? '', scope, '项目内文件路径').trim()
      const { fullPath, relPath } = await resolveSafeProjectFile(projectDir, localPathRaw, '项目内文件路径', {
        mustExist: action === 'upload',
      })
      const host = `${bucket}.cos.${region}.myqcloud.com`
      const uriPathname = `/${rawKey.split('/').map(cosUrlEncode).join('/')}`
      const cosUrl = `https://${host}${uriPathname}`
      await assertPublicHttpUrl(cosUrl, 'COS 地址', {
        allowedHostPredicate: isCosOfficialHost,
        allowedHostsMessage: 'COS 地址必须是腾讯云 COS 官方域名（*.cos.<region>.myqcloud.com）',
        lookupHost: io.lookupHost,
      })
      const parseCosError = (rawXml) => {
        const msg = rawXml.match(/<Message>([\s\S]*?)<\/Message>/iu)?.[1]?.trim()
        const code = rawXml.match(/<Code>([\s\S]*?)<\/Code>/iu)?.[1]?.trim()
        if (code || msg) return [code, msg].filter(Boolean).join('：')
        return rawXml.trim().slice(0, 300)
      }
      if (action === 'upload') {
        const stat = await lstat(fullPath)
        if (stat.size > MAX_FILE_NODE_BYTES) {
          throw new Error(`上传文件大小超过上限（${Math.round(MAX_FILE_NODE_BYTES / (1024 * 1024))} MiB）`)
        }
        const buffer = await readFile(fullPath)
        const authorization = cosAuthorization({ method: 'PUT', uriPathname, host, secretId, secretKey })
        appendLog(runCtx, rec, `上传文件到 COS：${relPath} → cos://${bucket}/${rawKey}（${buffer.byteLength} B）`, {
          immediate: true,
        })
        let response
        try {
          response = await fetchImpl(cosUrl, {
            method: 'PUT',
            headers: {
              Authorization: authorization,
              'Content-Type': 'application/octet-stream',
            },
            body: buffer,
            signal: attemptSignal,
            redirect: 'manual',
          })
        } catch (error) {
          if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
          throw new Error(`COS 上传失败：${errorText(error)}`)
        }
        if (response.status >= 300 && response.status < 400) {
          void response.body?.cancel?.().catch(() => {})
          throw new Error(`COS 上传失败（HTTP ${response.status}），不自动跟随重定向`)
        }
        if (!response.ok) {
          const detail = maskSecrets(parseCosError(await readLimitedResponse(response, 4096)), runCtx.secrets)
          throw new Error(`COS 上传失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
        }
        void response.body?.cancel?.().catch(() => {})
        appendLog(runCtx, rec, `COS 上传完成：${cosUrl}`)
        return { ok: true, action: 'upload', url: cosUrl, objectKey: rawKey, path: relPath, bytes: buffer.byteLength }
      }
      const authorization = cosAuthorization({ method: 'GET', uriPathname, host, secretId, secretKey })
      appendLog(runCtx, rec, `从 COS 下载文件：cos://${bucket}/${rawKey} → ${relPath}`, { immediate: true })
      let response
      try {
        response = await fetchImpl(cosUrl, {
          method: 'GET',
          headers: { Authorization: authorization },
          signal: attemptSignal,
          redirect: 'manual',
        })
      } catch (error) {
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        throw new Error(`COS 下载失败：${errorText(error)}`)
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`COS 下载失败（HTTP ${response.status}），不自动跟随重定向`)
      }
      if (!response.ok) {
        const detail = maskSecrets(parseCosError(await readLimitedResponse(response, 4096)), runCtx.secrets)
        throw new Error(`COS 下载失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
      }
      const buffer = await readLimitedBytes(response, MAX_FILE_NODE_BYTES)
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, buffer)
      appendLog(runCtx, rec, `COS 下载完成：${relPath}（${buffer.byteLength} B）`)
      return { ok: true, action: 'download', url: cosUrl, objectKey: rawKey, path: relPath, bytes: buffer.byteLength }
    }
    if (def.type === 'deploy') {
      const env = {
        id: `node:${runCtx.run.pipelineId}:${rec.id}`,
        name: render(params.name ?? '', scope, '服务名称').trim() || rec.name,
        host: render(params.host ?? 'local', scope, '部署目标机器').trim() || 'local',
        bind: render(params.bind ?? '127.0.0.1', scope, '绑定地址').trim() || '127.0.0.1',
        port: Number(render(String(params.port ?? 18080), scope, '对外端口')),
        containerPort: Number(render(String(params.containerPort ?? 8080), scope, '容器端口')),
        url: render(params.url ?? '', scope, '访问地址').trim(),
        healthPath: render(params.healthPath ?? '', scope, '健康检查路径').trim(),
        historyLimit: 20,
      }
      if (!['127.0.0.1', '0.0.0.0'].includes(env.bind)) throw new Error('绑定地址只能是 127.0.0.1 或 0.0.0.0')
      if (!Number.isInteger(env.port) || env.port < 1 || env.port > 65535) throw new Error('对外端口必须是 1–65535 的整数')
      if (!Number.isInteger(env.containerPort) || env.containerPort < 1 || env.containerPort > 65535)
        throw new Error('容器端口必须是 1–65535 的整数')
      if (env.healthPath && !/^\/(?!\/)[\w./~%?&=+-]*$/u.test(env.healthPath))
        throw new Error('健康检查路径必须以 / 开头，例如 /health')
      const imageRaw = render(params.image ?? '', scope, '部署镜像').trim()
      const image = imageRaw || upstreamImage(runCtx, def)
      if (!image) throw new Error('未指定部署镜像，且上游节点没有输出镜像')
      if (!imageRefPattern.test(image) || /[\r\n]/u.test(image))
        throw new Error('部署镜像地址格式无效，例如 registry/app:latest')
      const deployment = await withLock(environmentLocks, env.id, () =>
        deployImage({
          tools: runCtx.tools,
          signal: attemptSignal,
          env,
          image,
          runners: [...runCtx.runners.values()],
          kind: 'deploy',
          runId: runCtx.run.id,
          pipelineId: runCtx.run.pipelineId,
          pipelineName: runCtx.run.pipelineName,
          nodeId: rec.id,
          nodeName: rec.name,
          tmpDir: runCtx.localRoot,
          onLog: (text) => appendLog(runCtx, rec, text, { immediate: true }),
        }),
      )
      return {
        container: deployment.container,
        image: deployment.image,
        url: deployment.url,
        host: deployment.host,
        port: deployment.port,
      }
    }
    if (def.type === 'http') {
      const method = (String(render(params.method ?? 'GET', scope, '请求方法')).trim() || 'GET').toUpperCase()
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method))
        throw new Error(`不支持的请求方法：${method}`)
      const url = render(params.url ?? '', scope, '请求地址').trim()
      if (!url) throw new Error('请填写请求地址')
      await assertPublicHttpUrl(url, '请求地址', { lookupHost: io.lookupHost })
      const headers = parseHeaderText(render(params.headers ?? '', scope, '请求头'))
      const body = render(params.body ?? '', scope, '请求体')
      const maskedUrl = maskSecrets(url, runCtx.secrets)
      appendLog(runCtx, rec, `${method} ${maskedUrl}`, { immediate: true })
      let response
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          signal: attemptSignal,
          redirect: 'manual',
          ...(body && !['GET', 'HEAD'].includes(method) ? { body } : {}),
        })
      } catch (error) {
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        throw new Error(`HTTP 请求失败：${errorText(error)}`)
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {})
        throw new Error(`HTTP 请求返回重定向（${response.status}），出于安全考虑不自动跟随，请填写最终地址`)
      }
      const text = await readLimitedResponse(response)
      const maskedBody = maskSecrets(text, runCtx.secrets)
      appendLog(runCtx, rec, `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`)
      if (maskedBody) appendLog(runCtx, rec, maskedBody.slice(-4000))
      if (!response.ok)
        throw new Error(
          `HTTP 请求失败（状态码 ${response.status}）${maskedBody ? `：${maskedBody.slice(0, 500)}` : ''}`,
        )
      return { status: response.status, body: maskedBody.slice(-4000), url: maskedUrl }
    }
    if (def.type === 'feishu') {
      const webhook = render(params.webhook ?? '', scope, 'Webhook 地址').trim()
      if (!webhook) throw new Error('请填写飞书机器人 Webhook 地址')
      const parsedWebhook = await assertPublicHttpUrl(webhook, 'Webhook 地址', {
        allowedHosts: FEISHU_WEBHOOK_HOSTS,
        lookupHost: io.lookupHost,
      })
      if (parsedWebhook.protocol !== 'https:') throw new Error('Webhook 地址必须使用 HTTPS')
      const msgType = (String(render(params.msgType ?? 'text', scope, '消息类型')).trim() || 'text').toLowerCase()
      if (!['text', 'post'].includes(msgType)) throw new Error(`不支持的消息类型：${msgType}`)
      const message = render(params.message ?? '', scope, '消息内容').trim()
      if (!message) throw new Error('消息内容为空')
      const title = render(params.title ?? '', scope, '标题').trim()
      const signSecret = render(params.signSecret ?? '', scope, '签名密钥').trim()
      if (webhook && !runCtx.secrets.includes(webhook)) runCtx.secrets.push(webhook)
      if (signSecret && !runCtx.secrets.includes(signSecret)) runCtx.secrets.push(signSecret)
      const payload =
        msgType === 'post'
          ? {
              msg_type: 'post',
              content: {
                post: {
                  zh_cn: {
                    title: title || 'CI/CD 通知',
                    content: [[{ tag: 'text', text: message }]],
                  },
                },
              },
            }
          : { msg_type: 'text', content: { text: message } }
      if (signSecret) {
        const timestamp = String(Math.floor(Date.now() / 1000))
        payload.timestamp = timestamp
        payload.sign = feishuSignature(signSecret, timestamp)
      }
      appendLog(runCtx, rec, `发送飞书机器人消息（${msgType === 'post' ? '富文本' : '纯文本'}）`, { immediate: true })
      let response
      try {
        response = await fetchImpl(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(payload),
          signal: attemptSignal,
          redirect: 'manual',
        })
      } catch (error) {
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        throw new Error(`发送飞书消息失败：${errorText(error)}`)
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {})
        throw new Error(`发送飞书消息失败（HTTP ${response.status}），不自动跟随重定向`)
      }
      const text = await readLimitedResponse(response, 8192)
      const maskedResponse = maskSecrets(text, runCtx.secrets)
      if (!response.ok)
        throw new Error(
          `发送飞书消息失败（HTTP ${response.status}）${maskedResponse ? `：${maskedResponse.slice(0, 300)}` : ''}`,
        )
      let data
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`飞书返回了无法解析的响应：${maskedResponse.slice(0, 300)}`)
      }
      const code = data?.code ?? data?.StatusCode
      if (code !== undefined && Number(code) !== 0) {
        const detail = data?.msg ?? data?.StatusMessage ?? ''
        throw new Error(`飞书消息发送失败（code=${code}${detail ? `：${detail}` : ''}）`)
      }
      const summary = maskedResponse.slice(-2000)
      if (summary) appendLog(runCtx, rec, summary)
      return { ok: true, status: response.status, body: summary }
    }
    if (def.type === 'wecom') {
      const webhook = render(params.webhook ?? '', scope, 'Webhook 地址').trim()
      if (!webhook) throw new Error('请填写企微机器人 Webhook 地址')
      const parsedWebhook = await assertPublicHttpUrl(webhook, 'Webhook 地址', {
        allowedHosts: WECOM_WEBHOOK_HOSTS,
        allowedHostsMessage: 'Webhook 地址必须是企业微信官方 Webhook 地址（qyapi.weixin.qq.com）',
        lookupHost: io.lookupHost,
      })
      if (parsedWebhook.protocol !== 'https:') throw new Error('Webhook 地址必须使用 HTTPS')
      const msgType = (String(render(params.msgType ?? 'text', scope, '消息类型')).trim() || 'text').toLowerCase()
      if (!['text', 'markdown'].includes(msgType)) throw new Error(`不支持的消息类型：${msgType}`)
      const message = render(params.message ?? '', scope, '消息内容').trim()
      if (!message) throw new Error('消息内容为空')
      if (!runCtx.secrets.includes(webhook)) runCtx.secrets.push(webhook)
      const payload =
        msgType === 'markdown'
          ? { msgtype: 'markdown', markdown: { content: message } }
          : { msgtype: 'text', text: { content: message } }
      appendLog(runCtx, rec, `发送企微机器人消息（${msgType === 'markdown' ? 'Markdown' : '纯文本'}）`, {
        immediate: true,
      })
      let response
      try {
        response = await fetchImpl(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(payload),
          signal: attemptSignal,
          redirect: 'manual',
        })
      } catch (error) {
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        throw new Error(`发送企微消息失败：${errorText(error)}`)
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`发送企微消息失败（HTTP ${response.status}），不自动跟随重定向`)
      }
      const text = await readLimitedResponse(response, 8192)
      const maskedResponse = maskSecrets(text, runCtx.secrets)
      if (!response.ok) {
        throw new Error(
          `发送企微消息失败（HTTP ${response.status}）${maskedResponse ? `：${maskedResponse.slice(0, 300)}` : ''}`,
        )
      }
      let data
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`企微返回了无法解析的响应：${maskedResponse.slice(0, 300)}`)
      }
      if (data?.errcode !== undefined && Number(data.errcode) !== 0) {
        const detail = data?.errmsg ?? ''
        throw new Error(`企微消息发送失败（errcode=${data.errcode}${detail ? `：${detail}` : ''}）`)
      }
      const summary = maskedResponse.slice(-2000)
      if (summary) appendLog(runCtx, rec, summary)
      return { ok: true, status: response.status, body: summary }
    }
    if (def.type === 'dingtalk') {
      const webhook = render(params.webhook ?? '', scope, 'Webhook 地址').trim()
      if (!webhook) throw new Error('请填写钉钉机器人 Webhook 地址')
      const parsedWebhook = await assertPublicHttpUrl(webhook, 'Webhook 地址', {
        allowedHosts: DINGTALK_WEBHOOK_HOSTS,
        allowedHostsMessage: 'Webhook 地址必须是钉钉官方 Webhook 地址（oapi.dingtalk.com / api.dingtalk.com）',
        lookupHost: io.lookupHost,
      })
      if (parsedWebhook.protocol !== 'https:') throw new Error('Webhook 地址必须使用 HTTPS')
      const msgType = (String(render(params.msgType ?? 'text', scope, '消息类型')).trim() || 'text').toLowerCase()
      if (!['text', 'markdown'].includes(msgType)) throw new Error(`不支持的消息类型：${msgType}`)
      const message = render(params.message ?? '', scope, '消息内容').trim()
      if (!message) throw new Error('消息内容为空')
      const title = render(params.title ?? '', scope, '标题').trim()
      const signSecret = render(params.signSecret ?? '', scope, '加签密钥').trim()
      if (!runCtx.secrets.includes(webhook)) runCtx.secrets.push(webhook)
      if (signSecret && !runCtx.secrets.includes(signSecret)) runCtx.secrets.push(signSecret)
      const targetUrl = new URL(parsedWebhook.toString())
      if (signSecret) {
        const timestamp = String(Date.now())
        targetUrl.searchParams.set('timestamp', timestamp)
        targetUrl.searchParams.set('sign', dingtalkSignature(signSecret, timestamp))
      }
      const payload =
        msgType === 'markdown'
          ? { msgtype: 'markdown', markdown: { title: title || '流水线通知', text: message } }
          : { msgtype: 'text', text: { content: message } }
      appendLog(runCtx, rec, `发送钉钉机器人消息（${msgType === 'markdown' ? 'Markdown' : '纯文本'}）`, {
        immediate: true,
      })
      let response
      try {
        response = await fetchImpl(targetUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(payload),
          signal: attemptSignal,
          redirect: 'manual',
        })
      } catch (error) {
        if (attemptSignal.aborted) throw attemptSignal.reason ?? new Error('已取消')
        throw new Error(`发送钉钉消息失败：${errorText(error)}`)
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`发送钉钉消息失败（HTTP ${response.status}），不自动跟随重定向`)
      }
      const text = await readLimitedResponse(response, 8192)
      const maskedResponse = maskSecrets(text, runCtx.secrets)
      if (!response.ok) {
        throw new Error(
          `发送钉钉消息失败（HTTP ${response.status}）${maskedResponse ? `：${maskedResponse.slice(0, 300)}` : ''}`,
        )
      }
      let data
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`钉钉返回了无法解析的响应：${maskedResponse.slice(0, 300)}`)
      }
      if (data?.errcode !== undefined && Number(data.errcode) !== 0) {
        const detail = data?.errmsg ?? ''
        throw new Error(`钉钉消息发送失败（errcode=${data.errcode}${detail ? `：${detail}` : ''}）`)
      }
      const summary = maskedResponse.slice(-2000)
      if (summary) appendLog(runCtx, rec, summary)
      return { ok: true, status: response.status, body: summary }
    }
    throw new Error(`不支持的节点类型：${def.type}`)
  }

  async function runLocalShell(runCtx, rec, script, shell, cwd, signal) {
    const command = shell ?? 'auto'
    return executeLocalScript({ runCtx, rec, script, shell: command, cwd, signal, timeoutMs: 0 })
  }

  async function deliverNotificationChannel(runCtx, channel, formatted) {
    const timeoutMs = Number.isInteger(io.notificationTimeoutMs) && io.notificationTimeoutMs > 0 ? io.notificationTimeoutMs : 10_000
    const notifySignal = AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
    const type = channel.type
    const webhook = String(channel.webhook ?? '').trim()
    if (!webhook) throw new Error('未配置 Webhook 地址')

    if (type === 'wecom') {
      const parsed = await assertPublicHttpUrl(webhook, '企微机器人 Webhook 地址', {
        allowedHosts: WECOM_WEBHOOK_HOSTS,
        allowedHostsMessage: 'Webhook 地址必须是企业微信官方 Webhook 地址（qyapi.weixin.qq.com）',
        lookupHost: io.lookupHost,
      })
      if (parsed.protocol !== 'https:') throw new Error('企微机器人 Webhook 必须使用 HTTPS')
      const response = await fetchImpl(parsed.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: formatted.markdown } }),
        signal: notifySignal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`HTTP ${response.status} 重定向已拒绝`)
      }
      const text = await readLimitedResponse(response, 8192)
      const masked = maskSecrets(text, runCtx.secrets)
      if (!response.ok) throw new Error(`HTTP ${response.status}${masked ? `：${masked.slice(0, 200)}` : ''}`)
      const data = JSON.parse(text)
      if (data?.errcode !== undefined && Number(data.errcode) !== 0) {
        throw new Error(`errcode=${data.errcode}${data.errmsg ? `：${data.errmsg}` : ''}`)
      }
      return
    }

    if (type === 'dingtalk') {
      const parsed = await assertPublicHttpUrl(webhook, '钉钉机器人 Webhook 地址', {
        allowedHosts: DINGTALK_WEBHOOK_HOSTS,
        allowedHostsMessage: 'Webhook 地址必须是钉钉官方 Webhook 地址（oapi.dingtalk.com / api.dingtalk.com）',
        lookupHost: io.lookupHost,
      })
      if (parsed.protocol !== 'https:') throw new Error('钉钉机器人 Webhook 必须使用 HTTPS')
      const targetUrl = new URL(parsed.toString())
      if (channel.signSecret) {
        const timestamp = String(Date.now())
        targetUrl.searchParams.set('timestamp', timestamp)
        targetUrl.searchParams.set('sign', dingtalkSignature(channel.signSecret, timestamp))
      }
      const response = await fetchImpl(targetUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title: formatted.title, text: formatted.markdown },
        }),
        signal: notifySignal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`HTTP ${response.status} 重定向已拒绝`)
      }
      const text = await readLimitedResponse(response, 8192)
      const masked = maskSecrets(text, runCtx.secrets)
      if (!response.ok) throw new Error(`HTTP ${response.status}${masked ? `：${masked.slice(0, 200)}` : ''}`)
      const data = JSON.parse(text)
      if (data?.errcode !== undefined && Number(data.errcode) !== 0) {
        throw new Error(`errcode=${data.errcode}${data.errmsg ? `：${data.errmsg}` : ''}`)
      }
      return
    }

    if (type === 'feishu') {
      const parsed = await assertPublicHttpUrl(webhook, '飞书机器人 Webhook 地址', {
        allowedHosts: FEISHU_WEBHOOK_HOSTS,
        lookupHost: io.lookupHost,
      })
      if (parsed.protocol !== 'https:') throw new Error('飞书机器人 Webhook 必须使用 HTTPS')
      const payload = {
        msg_type: 'post',
        content: {
          post: {
            zh_cn: {
              title: formatted.title,
              content: (formatted.lines ?? []).map((line) => [{ tag: 'text', text: line }]),
            },
          },
        },
      }
      if (channel.signSecret) {
        const timestamp = String(Math.floor(Date.now() / 1000))
        payload.timestamp = timestamp
        payload.sign = feishuSignature(channel.signSecret, timestamp)
      }
      const response = await fetchImpl(parsed.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: notifySignal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`HTTP ${response.status} 重定向已拒绝`)
      }
      const text = await readLimitedResponse(response, 8192)
      const masked = maskSecrets(text, runCtx.secrets)
      if (!response.ok) throw new Error(`HTTP ${response.status}${masked ? `：${masked.slice(0, 200)}` : ''}`)
      const data = JSON.parse(text)
      const code = data?.code ?? data?.StatusCode
      if (code !== undefined && Number(code) !== 0) {
        const detail = data?.msg ?? data?.StatusMessage ?? ''
        throw new Error(`code=${code}${detail ? `：${detail}` : ''}`)
      }
      return
    }

    if (type === 'webhook') {
      const parsed = await assertPublicHttpUrl(webhook, '自定义 Webhook 地址', { lookupHost: io.lookupHost })
      const headers = { 'Content-Type': 'application/json; charset=utf-8' }
      if (channel.secretToken) headers['X-Cicd-Token'] = channel.secretToken
      const payload = {
        event: formatted.event,
        title: formatted.title,
        status: formatted.statusText,
        body: formatted.body,
        text: formatted.text,
        markdown: formatted.markdown,
        pipeline: {
          id: runCtx.run.pipelineId,
          name: runCtx.run.pipelineName,
        },
        run: {
          id: runCtx.run.id,
          state: runCtx.run.state,
          startedAt: runCtx.run.startedAt,
          ...(runCtx.run.finishedAt ? { finishedAt: runCtx.run.finishedAt } : {}),
          ...(runCtx.run.durationMs !== undefined ? { durationMs: runCtx.run.durationMs } : {}),
          ...(runCtx.run.error ? { error: maskSecrets(runCtx.run.error, runCtx.secrets) } : {}),
        },
        sentAt: new Date().toISOString(),
      }
      const response = await fetchImpl(parsed.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: notifySignal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel?.().catch(() => {})
        throw new Error(`HTTP ${response.status} 重定向已拒绝`)
      }
      const text = await readLimitedResponse(response, 8192)
      const masked = maskSecrets(text, runCtx.secrets)
      if (!response.ok) throw new Error(`HTTP ${response.status}${masked ? `：${masked.slice(0, 200)}` : ''}`)
      return
    }

    throw new Error(`不支持的通知渠道类型：${type}`)
  }

  function dispatchLifecycleNotification(runCtx, eventKey, extra = {}) {
    const notifications = runCtx.compiled?.pipeline?.notifications
    const eventCfg = notifications?.events?.[eventKey]
    if (!eventCfg?.enabled || !Array.isArray(eventCfg.channelIds) || !eventCfg.channelIds.length) return
    const targets = eventCfg.channelIds.map((id) => runCtx.notificationChannels.get(id)).filter(Boolean)
    if (!targets.length) return

    const nodes = runCtx.run.nodes ?? []
    const succeededNodes = nodes.filter((node) => node.state === 'succeeded').length
    const failedNodes = nodes.filter((node) => node.state === 'failed' && !node.tolerated).length
    const skippedNodes = nodes.filter((node) => node.state === 'skipped').length
    const completedNodes = succeededNodes + skippedNodes
    const nowIso = new Date().toISOString()
    const elapsedMs =
      runCtx.run.durationMs !== undefined
        ? runCtx.run.durationMs
        : Math.max(0, Date.now() - Date.parse(runCtx.run.startedAt))

    const rawFormatted = buildNotificationMessage(
      eventKey,
      {
        pipelineName: runCtx.run.pipelineName,
        runId: runCtx.run.id,
        stageCount: runCtx.compiled.pipeline.stages.length,
        totalNodes: nodes.length,
        succeededNodes,
        failedNodes,
        skippedNodes,
        completedNodes,
        durationMs: elapsedMs,
        timestamp: runCtx.run.finishedAt || nowIso,
        error: runCtx.run.error ? maskSecrets(runCtx.run.error, runCtx.secrets) : '',
        vars: runCtx.safeNotifyVars,
        ...extra,
      },
      eventCfg,
    )
    const formatted = {
      ...rawFormatted,
      title: maskSecrets(rawFormatted.title, runCtx.secrets),
      body: maskSecrets(rawFormatted.body, runCtx.secrets),
      lines: (rawFormatted.lines ?? []).map((line) => maskSecrets(line, runCtx.secrets)),
      text: maskSecrets(rawFormatted.text, runCtx.secrets),
      markdown: maskSecrets(rawFormatted.markdown, runCtx.secrets),
    }

    const job = (async () => {
      await Promise.all(
        targets.map(async (channel) => {
          const sentAt = new Date().toISOString()
          let ok = true
          let errMsg
          try {
            await deliverNotificationChannel(runCtx, channel, formatted)
          } catch (error) {
            ok = false
            errMsg = maskSecrets(errorText(error), runCtx.secrets).slice(0, 300)
          }
          if (!Array.isArray(runCtx.run.notifications)) runCtx.run.notifications = []
          if (runCtx.run.notifications.length < 60) {
            runCtx.run.notifications.push({
              id: randomUUID(),
              event: eventKey,
              title: formatted.title,
              ...(extra.detail ? { detail: String(extra.detail).slice(0, 200) } : {}),
              channelId: channel.id,
              channelName: channel.name,
              channelType: channel.type,
              channelLabel: NOTIFICATION_CHANNEL_DEFINITIONS[channel.type]?.label ?? channel.type,
              ok,
              sentAt,
              ...(errMsg ? { error: errMsg } : {}),
            })
            persistRun(store, runCtx.run)
          }
        }),
      )
    })()

    runCtx.pendingNotifications.add(job)
    void job.finally(() => runCtx.pendingNotifications.delete(job))
  }

  function requestApproval(runCtx, rec, def, scope, signal) {
    const message = render(def.params.message || '请确认是否继续', scope, '审批说明') || '请确认是否继续'
    const timeoutSeconds = Number(def.params.timeoutSeconds ?? 1800)
    const timeoutAction = def.params.timeoutAction === 'cancel' ? 'cancel' : 'reject'
    const approvalId = randomUUID()
    const approval = {
      id: approvalId,
      nodeId: rec.id,
      nodeName: rec.name,
      message,
      status: 'pending',
      requestedAt: new Date().toISOString(),
    }
    runCtx.run.approvals.push(approval)
    rec.state = 'waiting_approval'
    rec.approvalId = approvalId
    refreshRunState(runCtx, true)
    persistRun(store, runCtx.run)
    dispatchLifecycleNotification(runCtx, 'running', {
      waitingApproval: true,
      detail: `节点「${rec.name}」等待人工审批：${maskSecrets(message, runCtx.secrets).slice(0, 120)}`,
    })
    const key = `${runCtx.run.id}:${approvalId}`
    return new Promise((resolveApproval, rejectApproval) => {
      let settled = false
      let timer
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        pendingApprovals.delete(key)
      }
      const finish = (outcome) => {
        if (settled) return
        settled = true
        cleanup()
        const decidedAt = new Date().toISOString()
        if (outcome.decision === 'approved') {
          approval.status = 'approved'
          approval.decidedAt = decidedAt
          refreshRunState(runCtx, true)
          persistRun(store, runCtx.run)
          resolveApproval({ approved: true, approvedAt: decidedAt })
          return
        }
        if (outcome.decision === 'rejected') {
          approval.status = 'rejected'
          approval.decidedAt = decidedAt
          if (outcome.note) approval.note = outcome.note
          refreshRunState(runCtx, true)
          persistRun(store, runCtx.run)
          rejectApproval(new NodeError(`审批被拒绝${outcome.note ? `：${outcome.note}` : ''}`, { nonRetryable: true }))
          return
        }
        if (outcome.decision === 'timeout') {
          approval.status = 'timeout'
          approval.decidedAt = decidedAt
          refreshRunState(runCtx, true)
          persistRun(store, runCtx.run)
          if (timeoutAction === 'cancel') {
            rejectApproval(new NodeError('审批超时，已取消运行', { nonRetryable: true, cancelRun: true }))
          } else {
            rejectApproval(new NodeError('审批超时，已自动拒绝', { nonRetryable: true }))
          }
          return
        }
        approval.status = 'cancelled'
        approval.decidedAt = decidedAt
        refreshRunState(runCtx, true)
        persistRun(store, runCtx.run)
        rejectApproval(signal.reason ?? new Error('已取消'))
      }
      const onAbort = () => finish({ decision: 'cancelled' })
      signal.addEventListener('abort', onAbort, { once: true })
      if (timeoutSeconds > 0) {
        timer = setTimeout(() => finish({ decision: 'timeout' }), timeoutSeconds * 1000)
        timer.unref?.()
      }
      pendingApprovals.set(key, { finish, approval })
    })
  }

  function refreshRunState(runCtx, force = false) {
    if (!runCtx) return
    if (runCtx.signal.aborted || TERMINAL_RUN_STATES.has(runCtx.run.state)) return
    const waiting = runCtx.run.approvals?.some((approval) => approval.status === 'pending')
    const next = waiting ? 'waiting_approval' : 'running'
    if (runCtx.run.state !== next) {
      runCtx.run.state = next
      if (force) persistRun(store, runCtx.run)
    }
  }

  async function executeNodeAttempts(runCtx, rec, def) {
    const totalStarted = Date.now()
    rec.startedAt = rec.startedAt ?? new Date().toISOString()
    rec.state = 'running'
    rec.attempts = rec.attempts ?? 0
    persistRun(store, runCtx.run)
    if (!runCtx.notifiedStages.has(def.stageIndex)) {
      runCtx.notifiedStages.add(def.stageIndex)
      const stageTotal = Math.max(1, runCtx.compiled.pipeline.stages.length)
      dispatchLifecycleNotification(runCtx, 'running', {
        detail: `进入阶段 ${def.stageIndex + 1}/${stageTotal}「${def.stageName}」`,
      })
    }
    let lastError
    for (let attempt = 1; attempt <= def.retry.maxAttempts; attempt += 1) {
      rec.attempts += 1
      rec.state = 'running'
      rec.error = undefined
      rec.tolerated = false
      refreshRunState(runCtx, true)
      persistRun(store, runCtx.run)
      const signals = [runCtx.signal]
      if (def.type !== 'approval') signals.push(AbortSignal.timeout(def.timeoutSeconds * 1000))
      const attemptSignal = AbortSignal.any(signals)
      try {
        const outputs = await executeNodeOnce(runCtx, rec, def, attemptSignal)
        if (runCtx.signal.aborted) break
        rec.outputs = outputs ?? {}
        rec.state = 'succeeded'
        rec.error = undefined
        lastError = undefined
        break
      } catch (error) {
        if (runCtx.signal.aborted) break
        const timedOut = attemptSignal.aborted
        const message = timedOut
          ? `节点执行超时（${def.timeoutSeconds} 秒）`
          : maskSecrets(error instanceof Error ? error.message : String(error), runCtx.secrets)
        lastError = error
        appendLog(runCtx, rec, `第 ${attempt} 次执行失败：${message}`, { immediate: true })
        if (error?.cancelRun) {
          runCtx.task.cancelMessage = message
          runCtx.task.cancelRequested = true
          runCtx.controller.abort()
          break
        }
        if (error?.nonRetryable || timedOut || attempt >= def.retry.maxAttempts) {
          rec.state = 'failed'
          rec.error = message.slice(0, 1000)
          rec.tolerated = Boolean(def.continueOnError)
          break
        }
        appendLog(runCtx, rec, `将在 ${def.retry.intervalSeconds} 秒后重试`)
        try {
          await pause(def.retry.intervalSeconds * 1000, undefined, { signal: runCtx.signal })
        } catch {
          break
        }
      }
    }
    if (runCtx.signal.aborted) {
      rec.state = 'cancelled'
      const shuttingDown = runCtx.task.shuttingDown || init.signal.aborted
      rec.error = shuttingDown
        ? '插件重启前未确认运行结果'
        : (runCtx.task.cancelMessage ?? '已取消运行')
      rec.tolerated = false
    } else if (rec.state === 'running') {
      rec.state = lastError ? 'failed' : 'succeeded'
      if (rec.state === 'failed') rec.error = String(lastError?.message ?? '执行失败').slice(0, 1000)
    }
    rec.finishedAt = new Date().toISOString()
    rec.durationMs = Date.now() - totalStarted
    refreshRunState(runCtx, true)
    persistRun(store, runCtx.run)
  }

  // ---- 运行调度 ---------------------------------------------------------------

  async function prepareWorkspace(runCtx, compiled, signal) {
    const source = compiled.pipeline.source ?? { kind: 'none' }
    if (source.kind === 'none') {
      await mkdir(runCtx.workspace, { recursive: true })
      return
    }
    if (source.kind === 'local') {
      if (!existsSync(source.directory)) throw new Error(`项目目录不存在：${source.directory}`)
      await snapshotDirectory(source.directory, runCtx.workspace, signal)
      return
    }
    if (source.kind === 'github') {
      const clone = await runLocal(
        'git',
        ['clone', '--depth', '1', '--single-branch', '--branch', source.ref, '--', source.repository, runCtx.workspace],
        { signal, timeoutMs: 120_000 },
      )
      if (clone.code !== 0) throw new Error(`克隆 GitHub 仓库失败：${outputTail(clone).slice(-300)}`)
    }
  }

  function skipNode(runCtx, rec, reason, message) {
    rec.state = 'skipped'
    rec.skipReason = reason
    rec.error = message
    rec.finishedAt = new Date().toISOString()
    appendLog(runCtx, rec, message, { immediate: true })
  }

  function finalizeRun(runCtx) {
    const { run, task } = runCtx
    if (runSignal(runCtx).aborted) {
      const shuttingDown = task.shuttingDown || init.signal.aborted
      run.state = shuttingDown ? 'unknown' : 'cancelled'
      run.error = shuttingDown
        ? '插件重启前未确认运行结果'
        : (task.cancelMessage ?? '已取消运行')
    } else {
      const failed = run.nodes.filter((node) => node.state === 'failed' && !node.tolerated)
      run.state = failed.length ? 'failed' : 'succeeded'
      if (failed.length) {
        const first = failed[0]
        run.error = `节点「${first.name}」失败：${first.error ?? '未知错误'}`.slice(0, 2000)
      }
    }
    run.finishedAt = new Date().toISOString()
    run.durationMs = Date.parse(run.finishedAt) - Date.parse(run.startedAt)
    persistRun(store, run)
  }

  function runSignal(runCtx) {
    return runCtx.signal
  }

  async function executeRun(runCtx) {
    const { run, task } = runCtx
    const compiled = runCtx.compiled
    const defsById = new Map(compiled.nodes.map((def) => [def.id, def]))
    const nodesById = new Map(run.nodes.map((rec) => [rec.id, rec]))
    const active = new Map()
    let scheduling = false
    let scheduleAgain = false

    const nodeFailedBlocking = (rec) => rec.state === 'failed' && !rec.tolerated

    function readyState(rec) {
      const def = defsById.get(rec.id)
      const deps = def.dependsOn.map((id) => nodesById.get(id)).filter(Boolean)
      if (deps.some((dep) => ['pending', 'running', 'waiting_approval'].includes(dep.state))) return 'wait'
      for (const dep of deps) {
        if (dep.state === 'cancelled') return 'cancelled'
        if (dep.state === 'failed' && !dep.tolerated) return 'upstream'
        if (dep.state === 'skipped' && dep.skipReason && dep.skipReason !== 'condition') return dep.skipReason
      }
      return 'ready'
    }

    function schedule() {
      if (scheduling) {
        scheduleAgain = true
        return
      }
      scheduling = true
      try {
        do {
          scheduleAgain = false
          if (runSignal(runCtx).aborted) {
            for (const rec of run.nodes) {
              if (rec.state === 'pending') skipNode(runCtx, rec, 'cancelled', task.shuttingDown ? '插件重启前未确认运行结果' : '运行已取消')
            }
            continue
          }
          for (const rec of run.nodes) {
            if (rec.state !== 'pending') continue
            if (active.has(rec.id)) continue
            const def = defsById.get(rec.id)
            const state = readyState(rec)
            if (state === 'wait') continue
            if (state !== 'ready') {
              const message =
                state === 'condition'
                  ? '条件不满足，已跳过'
                  : state === 'cancelled'
                    ? '上游节点已取消，已跳过'
                    : '上游节点失败，已跳过'
              skipNode(runCtx, rec, state, message)
              continue
            }
            let shouldRun
            try {
              const scope = buildScope(runCtx, rec)
              shouldRun = evaluateCondition(def.when, scope)
            } catch (error) {
              rec.state = 'failed'
              rec.error = `条件判断失败：${error instanceof Error ? error.message : String(error)}`.slice(0, 1000)
              rec.tolerated = Boolean(def.continueOnError)
              rec.finishedAt = new Date().toISOString()
              appendLog(runCtx, rec, rec.error, { immediate: true })
              persistRun(store, runCtx.run)
              continue
            }
            if (!shouldRun) {
              skipNode(runCtx, rec, 'condition', '条件不满足，已跳过')
              continue
            }
            if (active.size >= compiled.pipeline.maxParallelNodes) break
            const promise = executeNodeAttempts(runCtx, rec, def)
              .catch((error) => {
                rec.state = 'failed'
                rec.error = maskSecrets(errorText(error), runCtx.secrets).slice(0, 1000)
                rec.tolerated = Boolean(def.continueOnError)
                rec.finishedAt = new Date().toISOString()
                persistRun(store, runCtx.run)
              })
              .finally(() => {
                active.delete(rec.id)
                refreshRunState(runCtx, true)
                schedule()
              })
            active.set(rec.id, promise)
          }
        } while (scheduleAgain)
      } finally {
        scheduling = false
      }
    }

    dispatchLifecycleNotification(runCtx, 'started')

    try {
      await prepareWorkspace(runCtx, compiled, runCtx.signal)
    } catch (error) {
      runCtx.run.state = runSignal(runCtx).aborted
        ? task.shuttingDown
          ? 'unknown'
          : 'cancelled'
        : 'failed'
      runCtx.run.error = maskSecrets(`准备代码来源失败：${errorText(error)}`, runCtx.secrets).slice(0, 2000)
      for (const rec of run.nodes) {
        if (rec.state === 'pending') skipNode(runCtx, rec, 'source', '代码来源准备失败')
      }
      runCtx.run.finishedAt = new Date().toISOString()
      runCtx.run.durationMs = Math.max(0, Date.parse(runCtx.run.finishedAt) - Date.parse(runCtx.run.startedAt))
      persistRun(store, runCtx.run)
      if (runCtx.run.state === 'failed') {
        dispatchLifecycleNotification(runCtx, 'failed')
      }
      await Promise.allSettled([...runCtx.pendingNotifications])
      return
    }

    schedule()
    while (active.size > 0 || run.nodes.some((node) => node.state === 'pending')) {
      if (active.size === 0) {
        // 没有活跃节点但仍存在 pending：继续调度跳过/条件节点，直到没有新进展
        const before = run.nodes.filter((node) => node.state === 'pending').length
        schedule()
        const after = run.nodes.filter((node) => node.state === 'pending').length
        if (active.size === 0 && after >= before) break
        continue
      }
      await Promise.race([...active.values()])
      schedule()
    }
    if (runSignal(runCtx).aborted) {
      for (const rec of run.nodes) {
        if (rec.state === 'pending') skipNode(runCtx, rec, 'cancelled', task.shuttingDown ? '插件重启前未确认运行结果' : '运行已取消')
      }
    }
    finalizeRun(runCtx)
    if (run.state === 'succeeded') {
      dispatchLifecycleNotification(runCtx, 'succeeded')
    } else if (run.state === 'failed') {
      dispatchLifecycleNotification(runCtx, 'failed')
    }
    await Promise.allSettled([...runCtx.pendingNotifications])
  }

  function startRun(pipelineId, variables = {}) {
    const pipeline = getPipeline(store, pipelineId)
    if (!pipeline) throw new Error('流水线不存在或已被删除')
    const runners = readRunners(store)
    const environments = readEnvironments(store)
    const notificationChannels = readNotificationChannels(store)
    const compiled = compilePipeline(pipeline, { runners, environments, notificationChannels })
    if (compiled.errors.length) throw new Error(compiled.errors[0].message)

    const provided = variables && typeof variables === 'object' && !Array.isArray(variables) ? variables : {}
    const declared = new Map(compiled.pipeline.variables.map((variable) => [variable.name, variable]))
    for (const key of Object.keys(provided)) {
      if (!declared.has(key)) throw new Error(`未定义的变量：${key}`)
      const value = provided[key]
      if (value !== undefined && value !== null && typeof value === 'object') throw new Error(`变量 ${key} 的值必须是字符串`)
    }
    const runtimeVars = {}
    const safeNotifyVars = {}
    const storedVariables = []
    const secrets = []
    for (const variable of compiled.pipeline.variables) {
      const rawProvided = Object.hasOwn(provided, variable.name) ? provided[variable.name] : undefined
      // 密钥变量在页面/工具里以脱敏占位或空值提交时，沿用流水线中保存的真实默认值。
      const useStored =
        variable.secret &&
        (rawProvided === undefined || rawProvided === null || rawProvided === '' || rawProvided === SECRET_MASK)
      const value = useStored
        ? String(variable.value ?? '')
        : rawProvided !== undefined && rawProvided !== null
          ? String(rawProvided)
          : String(variable.value ?? '')
      runtimeVars[variable.name] = value
      safeNotifyVars[variable.name] = variable.secret ? '***' : value
      storedVariables.push({ name: variable.name, secret: Boolean(variable.secret), value: variable.secret ? '***' : value })
      if (variable.secret && value) secrets.push(value)
    }
    for (const channel of notificationChannels) {
      if (channel.webhook && !secrets.includes(channel.webhook)) secrets.push(channel.webhook)
      if (channel.signSecret && !secrets.includes(channel.signSecret)) secrets.push(channel.signSecret)
      if (channel.secretToken && !secrets.includes(channel.secretToken)) secrets.push(channel.secretToken)
    }

    const now = new Date().toISOString()
    const id = randomUUID()
    const run = {
      id,
      pipelineId: pipeline.id,
      pipelineName: pipeline.name,
      pipelineRevision: pipeline.revision,
      trigger: 'manual',
      state: 'running',
      startedAt: now,
      variables: storedVariables,
      source: compiled.pipeline.source,
      maxParallelNodes: compiled.pipeline.maxParallelNodes,
      nodes: compiled.nodes.map((def) => ({
        id: def.id,
        name: def.name,
        type: def.type,
        stageIndex: def.stageIndex,
        stageName: def.stageName,
        dependsOn: def.dependsOn,
        // 运行快照可能被页面与工具读取，节点参数中的 webhook / 签名密钥 / 敏感请求头必须脱敏。
        params: maskNodeParams(def.type, def.params),
        state: 'pending',
        attempts: 0,
        log: '',
        outputs: {},
      })),
      approvals: [],
      notifications: [],
    }
    registerRun(store, run)

    const task = {
      runId: id,
      controller: new AbortController(),
      cancelRequested: false,
      cancelMessage: undefined,
      shuttingDown: false,
      finished: null,
      run,
      environmentIds: new Set(
        compiled.nodes.filter((def) => def.type === 'deploy').map((def) => `node:${pipeline.id}:${def.id}`),
      ),
    }
    const signal = AbortSignal.any([init.signal, task.controller.signal])
    const runRoot = mkdtemp(join(tmpdir(), 'agh-pipeline-'))
    const finished = (async () => {
      let localRoot
      let tools
      try {
        localRoot = await runRoot
        tools = createHostTools(signal)
        const runCtx = {
          run,
          compiled,
          defsById: new Map(compiled.nodes.map((def) => [def.id, def])),
          signal,
          task,
          controller: task.controller,
          secrets,
          vars: runtimeVars,
          safeNotifyVars,
          localRoot,
          workspace: join(localRoot, 'workspace'),
          tools,
          runners: new Map(runners.map((runner) => [runner.id, runner])),
          environments: new Map(environments.map((env) => [env.id, env])),
          notificationChannels: new Map(notificationChannels.map((ch) => [ch.id, ch])),
          runnerLocks: new Map(),
          notifiedStages: new Set(),
          pendingNotifications: new Set(),
          lastPersist: 0,
          persistTimer: null,
          finished: false,
        }
        task.runCtx = runCtx
        await executeRun(runCtx)
        runCtx.finished = true
      } catch (error) {
        run.state = task.shuttingDown ? 'unknown' : signal.aborted ? 'cancelled' : 'failed'
        run.error = maskSecrets(errorText(error), secrets).slice(0, 2000)
        run.finishedAt = new Date().toISOString()
        persistRun(store, run)
      } finally {
        try {
          tools?.close()
        } finally {
          if (localRoot) await rm(localRoot, { recursive: true, force: true }).catch(() => {})
          activeRuns.delete(id)
        }
      }
    })()
    task.finished = finished
    activeRuns.set(id, task)
    void finished.catch(() => {})
    return { runId: id }
  }


  // 内联部署节点与已删除预设环境的部署记录没有 pl.environments 记录，运维操作按记录中保存的配置回退。
  function resolveDeploymentEnvironment(environmentId, record) {
    const preset = readEnvironments(store).find((item) => item.id === environmentId)
    if (preset) return preset
    if (!record) return null
    const port = Number(record.port)
    const containerPort = Number(record.containerPort)
    return {
      id: environmentId,
      name: record.environmentName ?? '内联部署服务',
      host: record.host ?? 'local',
      bind: ['127.0.0.1', '0.0.0.0'].includes(record.bind) ? record.bind : '127.0.0.1',
      port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 18080,
      containerPort:
        Number.isInteger(containerPort) && containerPort >= 1 && containerPort <= 65535
          ? containerPort
          : Number.isInteger(port) && port >= 1 && port <= 65535
            ? port
            : 8080,
      url: record.url ?? '',
      healthPath: record.healthPath ?? '',
      historyLimit: 20,
    }
  }

  init.assertCurrent()
  init.ready()

  return {
    start: startRun,
    status(runId) {
      return readRun(store, runId)
    },
    activeRunIds() {
      return [...activeRuns.keys()]
    },
    history() {
      return listRuns(store).map(runSummary)
    },
    cancel(runId) {
      const task = activeRuns.get(runId)
      if (!task) return { ok: false, error: '该运行已结束或不存在' }
      task.cancelRequested = true
      task.controller.abort()
      return { ok: true }
    },
    approve(runId, approvalId, decision, note) {
      const task = activeRuns.get(runId)
      if (!task) return { ok: false, error: '该运行已结束或不存在' }
      const entry = pendingApprovals.get(`${runId}:${approvalId}`)
      if (!entry) return { ok: false, error: '找不到待处理的审批' }
      const approval = entry.approval
      const outcome = decision === 'approve' || decision === 'approved' ? 'approved' : 'rejected'
      approval.status = outcome
      approval.decidedAt = new Date().toISOString()
      if (note) approval.note = String(note).slice(0, 500)
      persistRun(store, task.run)
      entry.finish({ decision: outcome, note: note ? String(note).slice(0, 500) : undefined })
      return { ok: true }
    },
    activeApprovals() {
      return [...pendingApprovals.values()].map(({ approval }) => approval)
    },
    // Agent 工具与页面服务可能处于不同执行上下文；统一通过运行时访问同一份托管存储，
    // 避免工具读写 profile 存储而引擎读写 managed 存储导致「流水线不存在」。
    data: {
      listPipelines: () => listPipelines(store),
      getPipeline: (id) => getPipeline(store, id),
      savePipeline: (pipeline) => savePipeline(store, pipeline),
      deletePipeline: (id) => deletePipeline(store, id),
      readRun: (id) => readRun(store, id),
      listRunIds: () => listRunIds(store),
      readRunners: () => readRunners(store),
      readEnvironments: () => readEnvironments(store),
      readNotificationChannels: () => readNotificationChannels(store),
    },
    activeEnvironmentIds() {
      const ids = new Set()
      for (const task of activeRuns.values()) {
        for (const id of task.environmentIds ?? []) ids.add(id)
      }
      return ids
    },
    async deployments(refresh = false) {
      const environments = readEnvironments(store)
      const runners = readRunners(store)
      const ids = [...new Set([...readDeploymentIndex(store), ...environments.map((env) => env.id)])]
      if (refresh) {
        const tools = createHostTools(init.signal)
        try {
          for (const envId of ids) {
            const record = readDeployment(store, envId)
            if (!record?.container) continue
            try {
              const hostInfo = await resolveHost(tools, runners, record.host)
              const state = await hostDocker(
                tools,
                hostInfo,
                ['container', 'inspect', '--format', '{{.State.Status}}', record.container],
                { signal: AbortSignal.timeout(8000), timeoutMs: 8000 },
              )
              const nextState = state.code !== 0 ? 'missing' : state.stdout.trim() === 'running' ? 'running' : 'stopped'
              if ((record.state ?? 'running') !== nextState) {
                writeDeployment(store, envId, {
                  ...record,
                  state: nextState,
                  ...(nextState === 'running' ? { startedAt: new Date().toISOString() } : { stoppedAt: record.stoppedAt ?? new Date().toISOString() }),
                })
              }
            } catch {
              // 主机不可达时保留上次状态
            }
          }
        } finally {
          tools.close()
        }
      }
      const rows = []
      for (const envId of ids) {
        const record = readDeployment(store, envId)
        if (!record?.container) continue
        const env = resolveDeploymentEnvironment(envId, record)
        rows.push({
          environmentId: envId,
          deploymentId: record.deploymentId,
          host: record.host,
          container: record.container,
          url: record.url ?? '',
          state: record.state ?? 'running',
          environmentName: record.environmentName ?? env?.name ?? '内联部署服务',
          pipelineName: record.pipelineName ?? '',
          pipelineId: record.pipelineId,
          runId: record.runId,
          image: record.image,
          deployedAt: record.deployedAt,
          stoppedAt: record.stoppedAt,
          startedAt: record.startedAt,
          port: record.port,
          kind: record.kind,
        })
      }
      // 宿主只接受纯 JSON 输出；记录里缺失的可选字段不能以 undefined 形式保留。
      return JSON.parse(JSON.stringify(rows))
    },
    async stopDeployment(environmentId, { signal } = {}) {
      if ([...activeRuns.values()].some((task) => task.environmentIds?.has(environmentId)))
        return { ok: false, error: '该部署环境有流水线正在运行，请等待其结束后再关闭服务' }
      try {
        const record = readDeployment(store, environmentId)
        if (!record) throw new Error('该部署环境当前没有已部署的服务')
        if ((record.state ?? 'running') === 'stopped') return { ok: false, error: '该服务已处于停止状态' }
        const env = resolveDeploymentEnvironment(environmentId, record)
        const runners = readRunners(store)
        const tools = createHostTools(AbortSignal.any([init.signal, signal ?? new AbortController().signal]))
        try {
          const hostInfo = await resolveHost(tools, runners, record.host)
          const result = await hostDocker(tools, hostInfo, ['container', 'stop', record.container], {
            timeoutMs: 35_000,
          })
          if (result.code !== 0) throw new Error(`停止容器失败：${outputTail(result).slice(-300)}`)
          const next = {
            ...record,
            state: 'stopped',
            stoppedAt: new Date().toISOString(),
            environmentName: env?.name ?? record.environmentName ?? '内联部署服务',
          }
          writeDeployment(store, environmentId, next)
          return { ok: true, deployment: { ...next, environmentId } }
        } finally {
          tools.close()
        }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async startDeployment(environmentId, { signal } = {}) {
      if ([...activeRuns.values()].some((task) => task.environmentIds?.has(environmentId)))
        return { ok: false, error: '该部署环境有流水线正在运行，请等待其结束后再启动服务' }
      try {
        const record = readDeployment(store, environmentId)
        if (!record) throw new Error('该部署环境当前没有已部署的服务')
        if ((record.state ?? 'running') === 'running') return { ok: false, error: '该服务正在运行中' }
        const env = resolveDeploymentEnvironment(environmentId, record)
        const runners = readRunners(store)
        const tools = createHostTools(AbortSignal.any([init.signal, signal ?? new AbortController().signal]))
        try {
          const hostInfo = await resolveHost(tools, runners, record.host)
          const result = await hostDocker(tools, hostInfo, ['container', 'start', record.container], {
            timeoutMs: 25_000,
          })
          if (result.code !== 0) {
            const inspect = await hostDocker(tools, hostInfo, ['container', 'inspect', '--format', '{{.Id}}', record.container], {
              timeoutMs: 8000,
            })
            if (inspect.code !== 0) throw new Error('部署容器已不存在，无法启动，请重新运行流水线部署')
            throw new Error(`启动容器失败：${outputTail(result).slice(-300)}`)
          }
          if (env?.healthPath) {
            const ready = await waitHealthy(tools, hostInfo, record.container, env, signal ?? AbortSignal.timeout(12_000))
            if (!ready) throw new Error('容器已启动，但未在等待时间内通过健康检查')
          }
          const next = {
            ...record,
            state: 'running',
            startedAt: new Date().toISOString(),
            environmentName: env?.name ?? record.environmentName ?? '内联部署服务',
          }
          writeDeployment(store, environmentId, next)
          return { ok: true, deployment: { ...next, environmentId } }
        } finally {
          tools.close()
        }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async deploymentLogs(environmentId, { tail = 200, since } = {}) {
      const record = readDeployment(store, environmentId)
      if (!record) throw new Error('该部署环境当前没有已部署的服务')
      const count = Math.min(2000, Math.max(1, Number.isInteger(tail) ? tail : 200))
      const runners = readRunners(store)
      const tools = createHostTools(init.signal)
      try {
        const hostInfo = await resolveHost(tools, runners, record.host)
        const args = ['logs', '--tail', String(count)]
        if (since) args.push('--since', String(since))
        args.push(record.container)
        const result = await hostDocker(tools, hostInfo, args, { timeoutMs: 20_000, outputLimit: 60_000 })
        if (result.code !== 0) throw new Error(`读取容器日志失败：${outputTail(result).slice(-300)}`)
        const combined = [result.stdout, result.stderr].filter((part) => part?.trim()).join('\n')
        return { logs: maskSecrets(combined.slice(-60_000)), tail: count }
      } finally {
        tools.close()
      }
    },
    deploymentHistory(environmentId) {
      return readDeploymentHistory(store, environmentId)
    },
    historyHealth(environmentId) {
      return readHealthHistory(store, environmentId)
    },
    async rollback(environmentId, deploymentId, { signal } = {}) {
      if ([...activeRuns.values()].some((task) => task.environmentIds?.has(environmentId)))
        return { ok: false, error: '该部署环境有流水线正在运行，请等待其结束后再回滚' }
      try {
        const history = readDeploymentHistory(store, environmentId)
        const item = history.items.find((row) => row.deploymentId === deploymentId)
        if (!item) throw new Error('部署历史中找不到该版本')
        const image = item.imageRef ?? item.image
        if (!image) throw new Error('该历史记录缺少镜像引用，无法回滚')
        const currentRecord = readDeployment(store, environmentId)
        const env = resolveDeploymentEnvironment(environmentId, currentRecord ?? item)
        if (!env) throw new Error('部署环境不存在或已删除')
        const runners = readRunners(store)
        const tools = createHostTools(AbortSignal.any([init.signal, signal ?? new AbortController().signal]))
        try {
          const deployment = await withLock(environmentLocks, environmentId, async () => {
            const tmpDir = await mkdtemp(join(tmpdir(), 'agh-rollback-'))
            try {
              return await deployImage({
                tools,
                signal: signal ?? init.signal,
                env,
                image,
                runners,
                kind: 'rollback',
                runId: undefined,
                pipelineId: item.pipelineId,
                pipelineName: item.pipelineName,
                nodeId: item.nodeId,
                nodeName: item.nodeName,
                tmpDir,
              })
            } finally {
              await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
            }
          })
          return { ok: true, deployment, history: readDeploymentHistory(store, environmentId) }
        } finally {
          tools.close()
        }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async healthCheck(environmentId, { signal } = {}) {
      try {
        const record = readDeployment(store, environmentId)
        if (!record) throw new Error('该部署环境当前没有已部署的服务')
        const env = resolveDeploymentEnvironment(environmentId, record)
        const runners = readRunners(store)
        const tools = createHostTools(AbortSignal.any([init.signal, signal ?? new AbortController().signal]))
        const started = Date.now()
        const checkedAt = new Date().toISOString()
        try {
          let dockerReachable = true
          let error
          let info
          try {
            const hostInfo = await resolveHost(tools, runners, record.host)
            const result = await hostDocker(
              tools,
              hostInfo,
              [
                'container',
                'inspect',
                '--format',
                '{{.State.Status}}|{{.State.Running}}|{{.State.StartedAt}}|{{.State.ExitCode}}|{{.RestartCount}}|{{.State.OOMKilled}}',
                record.container,
              ],
              { signal: AbortSignal.timeout(12_000), timeoutMs: 12_000 },
            )
            if (result.code !== 0) info = { exists: false, running: false, status: 'missing' }
            else {
              const [status, running, startedAt, exitCode, restarts, oomKilled] = result.stdout.trim().split('|')
              info = {
                exists: true,
                running: running === 'true',
                status: status || 'unknown',
                ...(startedAt && { startedAt }),
                ...(Number.isFinite(Number(exitCode)) && { exitCode: Number(exitCode) }),
                ...(Number.isFinite(Number(restarts)) && { restarts: Number(restarts) }),
                oomKilled: oomKilled === 'true',
              }
            }
            let http = null
            const healthPath = env?.healthPath || record.healthPath
            if (healthPath && info.running) {
              const httpStarted = Date.now()
              const healthPort = record.port ?? env.port
              const ok = await probeHttp(tools, hostInfo, healthPort, healthPath, AbortSignal.timeout(4000))
              http = { path: healthPath, port: healthPort, ok, durationMs: Date.now() - httpStarted }
            }
            const state = !info.exists ? 'missing' : info.running ? 'running' : 'stopped'
            const resultState = state === 'running' && (!http || http.ok) ? 'healthy' : 'unhealthy'
            const check = {
              checkedAt,
              result: resultState,
              dockerReachable,
              state,
              container: record.container,
              durationMs: Date.now() - started,
              ...(info.exists && {
                containerStatus: info.status,
                ...(info.startedAt && { startedAt: info.startedAt }),
                ...(info.exitCode !== undefined && { exitCode: info.exitCode }),
                ...(info.restarts !== undefined && { restarts: info.restarts }),
                oomKilled: Boolean(info.oomKilled),
              }),
              ...(http && { http }),
              ...(error && { error }),
            }
            const history = appendHealthRecord(store, environmentId, check)
            return { ok: true, environmentId, check, history }
          } catch (cause) {
            dockerReachable = false
            error = errorText(cause)
            const check = {
              checkedAt,
              result: 'unknown',
              dockerReachable,
              state: record.state ?? 'unknown',
              container: record.container,
              durationMs: Date.now() - started,
              error,
            }
            const history = appendHealthRecord(store, environmentId, check)
            return { ok: true, environmentId, check, history }
          }
        } finally {
          tools.close()
        }
      } catch (cause) {
        return { ok: false, error: errorText(cause) }
      }
    },
  }
}

async function waitHealthy(tools, hostInfo, container, env, signal) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (signal.aborted) return false
    const url = `http://127.0.0.1:${env.port}${env.healthPath}`
    const result =
      hostInfo.host === 'local'
        ? await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) }).then(
            (res) => {
              void res.body?.cancel().catch(() => {})
              return { code: res.ok ? 0 : 1 }
            },
            () => ({ code: 1 }),
          )
        : await tools
            .remote(hostInfo.runner, `curl --fail --silent --max-time 2 ${shellQuote(url)}`, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
              timeoutMs: 3500,
            })
            .catch(() => ({ code: 1 }))
    if (result.code === 0) return true
    try {
      await pause(800, undefined, { signal })
    } catch {
      return false
    }
  }
  return false
}
