import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

export const buildTimeout = 20 * 60_000
export const outputLimit = 9000

// 构建快照与 Runner 同步统一排除的敏感文件/目录。
export const excludedPattern =
  /^(?:\.git|\.agh|\.agh-local|\.ssh|node_modules|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|.*\.(?:pem|key|p12|pfx)|\.aws|\.kube|\.docker|\.agnes|kubeconfig|.*\.kubeconfig)$/iu

export function maskSecrets(text, secrets = []) {
  let out = String(text ?? '')
  const patterns = [
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/gu,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
    /\bsk-[A-Za-z0-9_-]{16,}\b/gu,
    /\bAKIA[0-9A-Z]{16}\b/gu,
    /\bAKID[0-9A-Za-z]{20,}\b/gu,
    /((?:token|password|passwd|secret|api[_-]?key|access[_-]?key)\s*[:=]\s*)['"]?[^\s'"]{6,}/giu,
  ]
  for (const pattern of patterns)
    out = out.replace(pattern, (match, prefix) => (typeof prefix === 'string' ? `${prefix}***` : '***'))
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 3) out = out.split(secret).join('***')
  }
  return out
}

// 子进程只继承运行本机脚本/Docker 必需的系统与工具变量；宿主环境里的模型密钥、
// 令牌等敏感变量（例如各种 *_API_KEY / *_TOKEN）不会透传给流水线子进程。
export const HOST_ENV_ALLOWLIST = new Set(
  [
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'COMSPEC',
    'WINDIR',
    'OS',
    'PROCESSOR_ARCHITECTURE',
    'PROCESSOR_IDENTIFIER',
    'NUMBER_OF_PROCESSORS',
    'COMPUTERNAME',
    'USERNAME',
    'USERDOMAIN',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'TERM',
    'PSMODULEPATH',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_CONFIG',
    'DOCKER_TLS_VERIFY',
    'DOCKER_CERT_PATH',
    'DOCKER_BUILDKIT',
    'DOCKER_DEFAULT_PLATFORM',
    'BUILDX_BUILDER',
    'SSH_AUTH_SOCK',
    'GIT_SSH',
    'GIT_SSH_COMMAND',
    'GIT_TERMINAL_PROMPT',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
    'all_proxy',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'REQUESTS_CA_BUNDLE',
    'CURL_CA_BUNDLE',
    'AGH_TAR_BIN',
    'GIT_ROOT',
  ].map((name) => name.toUpperCase()),
)

export function safeHostEnvironment(base = process.env) {
  const result = {}
  for (const [name, value] of Object.entries(base ?? {})) {
    if (!HOST_ENV_ALLOWLIST.has(name.toUpperCase())) continue
    if (value === undefined || value === 'undefined') continue
    result[name] = value
  }
  return result
}

export function localCommand(
  command,
  args,
  { cwd, signal, timeoutMs = 60_000, outputLimit: limit = outputLimit, env, onData } = {},
) {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('已取消'))
    const environment = { ...safeHostEnvironment(process.env), ...env, GIT_TERMINAL_PROMPT: '0' }
    for (const [name, value] of Object.entries(environment)) {
      // 某些宿主进程会把未定义变量序列化成字符串 "undefined"（曾导致 buildx 报 no builder "undefined" found）。
      if (value === undefined || value === 'undefined') delete environment[name]
    }
    const child = spawn(command, args, {
      cwd,
      signal,
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: environment,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-limit)
      onData?.(chunk)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-limit)
      onData?.(chunk)
    })
    let error
    child.once('error', (cause) => {
      error = cause
    })
    child.once('close', (code) => {
      if (error) return reject(error)
      resolveResult({ code, stdout, stderr })
    })
  })
}

export async function readLocalDockerContext(read) {
  const name = await read(['context', 'show'], '读取本机 Docker 上下文')
  if (!/^[\w.-]{1,128}$/u.test(name)) throw new Error('本机 Docker 上下文无效')
  const endpoint = await read(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', name],
    '检查本机 Docker 地址',
  )
  if (!/^(?:unix|npipe):\/\//u.test(endpoint))
    throw new Error('当前 Docker 上下文指向远程主机，本机 Docker 节点只支持 Docker Desktop 本机上下文')
  return name
}

export async function checkLocalDocker(docker, signal, run = localCommand) {
  const read = async (args, label) => {
    const result = await run(docker, args, { signal, timeoutMs: 8000 })
    if (result.code !== 0 || !result.stdout.trim()) throw new Error(label)
    return result.stdout.trim()
  }
  const context = await readLocalDockerContext(read)
  return {
    context,
    version: await read(['--context', context, 'version', '--format', '{{.Server.Version}}'], '本机 Docker 未运行或无法连接'),
  }
}

// Windows: PATH 常把 C:\Windows\System32\tar.exe（bsdtar）排在 GNU tar 之前，这里优先用 GNU tar。
export function localTarCommand() {
  const candidates = [
    process.env.AGH_TAR_BIN,
    'D:\\opt\\Git\\usr\\bin\\tar.exe',
    'C:\\Program Files\\Git\\usr\\bin\\tar.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\tar.exe',
    'D:\\opt\\Git\\mingw64\\bin\\tar.exe',
    process.env.GIT_ROOT ? `${process.env.GIT_ROOT}\\usr\\bin\\tar.exe` : null,
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return { command: candidate, prefix: ['--force-local'] }
  }
  if (process.platform === 'win32') return { command: 'tar', prefix: ['--force-local'] }
  return { command: 'tar', prefix: [] }
}

export function tarExcludeArgs() {
  return ['--exclude=node_modules', '--exclude=.agh', '--exclude=.agh-local', '--exclude=.env', '--exclude=.ssh']
}

export async function packDirectory(sourceDir, archivePath, signal) {
  const tar = localTarCommand()
  const result = await localCommand(tar.command, [...tar.prefix, '-czf', archivePath, '-C', sourceDir, ...tarExcludeArgs(), '.'], {
    signal,
    timeoutMs: 120_000,
  })
  if (result.code !== 0) throw new Error(`打包工作区失败：${(result.stderr || result.stdout).slice(-500)}`)
}

export async function extractArchive(archivePath, destinationDir, signal) {
  const tar = localTarCommand()
  await mkdir(destinationDir, { recursive: true })
  const result = await localCommand(tar.command, [...tar.prefix, '-xzf', archivePath, '-C', destinationDir], {
    signal,
    timeoutMs: 120_000,
  })
  if (result.code !== 0) throw new Error(`解包工作区失败：${(result.stderr || result.stdout).slice(-500)}`)
}

export async function snapshotDirectory(source, destination, signal) {
  let files = 0
  let bytes = 0
  await cp(source, destination, {
    recursive: true,
    filter: async (path) => {
      signal?.throwIfAborted()
      if (path !== source && excludedPattern.test(basename(path))) return false
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) return false
      if (!stat.isFile() && !stat.isDirectory()) return false
      files += 1
      if (stat.isFile()) bytes += stat.size
      if (files > 25_000 || bytes > 512 * 1024 * 1024)
        throw new Error('源码目录太大（超过 25000 个文件或 512 MiB），请选择更小的目录')
      return true
    },
  })
}

export function transfer(session, method, from, to, signal, timeoutMs = buildTimeout) {
  signal?.throwIfAborted()
  return new Promise((resolveTransfer, reject) => {
    const abort = () => {
      session.close()
      reject(signal.reason ?? new Error('已取消'))
    }
    const timer = setTimeout(() => {
      session.close()
      reject(new Error('传输文件超时'))
    }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    session[method](from, to)
      .then(resolveTransfer, reject)
      .finally(() => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      })
  })
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

export function shellExport(name, value) {
  return `export ${name}=${shellQuote(String(value ?? ''))}`
}

// 解析本机 Docker 自定义命令：只允许直接填写 docker 子命令，不交给 shell 解释，
// 拒绝管道/重定向/命令串联等任意 shell 语法与覆盖 Docker 连接目标的全局参数。
export function parseDockerCommand(line) {
  const text = String(line ?? '').trim()
  if (!text) throw new Error('Docker 命令为空')
  if (/[;&|<>`$()\r\n]/u.test(text))
    throw new Error('Docker 命令仅支持直接填写 docker 子命令，不支持管道、重定向、命令串联或变量展开')
  const tokens = []
  let current = ''
  let quote = ''
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/u.test(char)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (quote) throw new Error('Docker 命令引号未闭合')
  if (current) tokens.push(current)
  if (tokens[0] !== 'docker') throw new Error('Docker 命令必须以 docker 开头，例如 docker build -t app:latest .')
  const args = tokens.slice(1)
  if (!args.length) throw new Error('请填写完整的 docker 子命令')
  if (
    args.some(
      (arg) =>
        ['-H', '--host', '-c', '--context', '--config'].includes(arg) ||
        arg.startsWith('--host=') ||
        arg.startsWith('--context=') ||
        arg.startsWith('--config='),
    )
  )
    throw new Error('Docker 命令不能指定远程 Docker 地址或自定义上下文')
  if (args.some((arg) => /^--(?:tls|tlsverify)/u.test(arg)))
    throw new Error('Docker 命令不能修改 TLS 连接配置')
  return args
}
