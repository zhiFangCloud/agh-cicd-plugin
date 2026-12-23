import { spawn } from 'node:child_process'
import { copyFile, cp, lstat, mkdir, mkdtemp, open, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { dockerIgnoreRules } from './dockerignore.mjs'
import { imageStorageHost } from './workflow-validation.mjs'

// Windows: PATH 常把 C:\Windows\System32\tar.exe（bsdtar）排在 GNU tar 之前，且 EXEC 方式不经过
// shell 时 TAR_OPTIONS 不生效。显式优先用 GNU tar 绝对路径并加 --force-local，避免 bsdtar
// 退出码 5 / GNU tar 把盘符路径当远程主机的两类失败。
function localTarCommand() {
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

const buildTimeout = 20 * 60_000
const outputLimit = 9000
// 构建快照与远端打包统一的敏感文件/目录排除规则（凭据、密钥、环境文件、常见本机凭据目录）。
const excluded =
  /^(?:\.git|\.agh|\.agh-local|\.ssh|node_modules|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|.*\.(?:pem|key|p12|pfx)|\.aws|\.kube|\.docker|\.agnes|kubeconfig|.*\.kubeconfig)$/iu
const quote = (arg) => `'${String(arg).replaceAll("'", "'\\''")}'`

export function localCommand(command, args, { cwd, signal, timeoutMs = 60_000, outputLimit: limit = outputLimit } = {}) {
  return new Promise((resolveResult, reject) => {
    signal?.throwIfAborted()
    const child = spawn(command, args, {
      cwd,
      signal,
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    let stdout = '',
      stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-limit)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-limit)
    })
    let error
    child.once('error', (cause) => {
      error = cause
    })
    child.once('close', (code) => (error ? reject(error) : resolveResult({ code, stdout, stderr })))
  })
}

async function localDockerContext(read) {
  const name = await read(['context', 'show'], '读取本机 Docker 上下文')
  if (!/^[\w.-]{1,128}$/u.test(name)) throw new Error('本机 Docker 上下文无效')
  const endpoint = await read(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', name],
    '检查本机 Docker 地址',
  )
  if (!/^(unix|npipe):\/\//u.test(endpoint))
    throw new Error('当前 Docker 上下文指向远程主机，请切换到本机 Docker 或选用 SSH 服务器')
  return name
}

export async function checkLocalWorkflowDocker(docker, signal, run = localCommand) {
  const read = async (args, label) => {
    const result = await run(docker, args, { signal, timeoutMs: 6000 })
    if (result.code !== 0 || !result.stdout.trim()) throw new Error(label)
    return result.stdout.trim()
  }
  const context = await localDockerContext(read)
  return read(
    ['--context', context, 'version', '--format', '{{.Server.Version}}'],
    '本机 Docker 引擎未运行或无法连接',
  )
}

async function snapshot(source, destination, signal) {
  let files = 0,
    bytes = 0
  await cp(source, destination, {
    recursive: true,
    filter: async (path) => {
      signal.throwIfAborted()
      if (path !== source && excluded.test(basename(path))) return false
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) return false
      if (!stat.isFile() && !stat.isDirectory()) return false
      files += 1
      if (stat.isFile()) bytes += stat.size
      if (files > 25000 || bytes > 512 * 1024 * 1024) throw new Error('构建目录太大，请选择更小的源码目录。')
      return true
    },
  })
}

async function remoteSnapshot(source, destination, build, signal) {
  const [[, dockerfile], [, context]] = buildPaths(build)
  const contextPrefix = context === '.' ? '' : context + '/'
  const defaultIgnore = contextPrefix + '.dockerignore'
  const specificIgnore = dockerfile + '.dockerignore'
  let ignorePath
  let ignoreContents
  for (const candidate of [specificIgnore, defaultIgnore]) {
    signal.throwIfAborted()
    const absolute = resolve(source, candidate)
    const stat = await lstat(absolute).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) continue
    if (!stat.isFile()) throw new Error('Docker 忽略规则必须是普通文件，不可使用符号链接')
    const file = await open(absolute, 'r')
    try {
      const contents = Buffer.alloc(64 * 1024 + 1)
      const { bytesRead } = await file.read(contents, 0, contents.length, 0)
      if (bytesRead === contents.length) throw new Error('Docker 忽略规则文件不能超过 64 KiB')
      ignoreContents = contents.subarray(0, bytesRead)
      ignorePath = candidate
    } finally {
      await file.close()
    }
    break
  }
  const rules = dockerIgnoreRules(ignoreContents?.toString('utf8') ?? '')
  const hasReinclusions = rules.some((rule) => rule.negate)
  const required = [dockerfile, ignorePath, context].filter(Boolean)
  let scanned = 0
  let copied = 0
  let bytes = 0
  let checks = 0
  async function visit(relativePath, inherited = []) {
    signal.throwIfAborted()
    if (++scanned > 100_000) throw new Error('构建目录文件过多，请缩小构建范围。')
    const tree = relativePath.startsWith(contextPrefix)
    const inContext = relativePath && tree && relativePath !== context
    const needed = required.includes(relativePath)
    const ancestor = !relativePath || required.some((path) => path.startsWith(relativePath + '/'))
    if (!tree && !needed && !ancestor) return
    const from = resolve(source, relativePath)
    const to = resolve(destination, relativePath)
    const stat = await lstat(from)
    if (!stat.isFile() && !stat.isDirectory()) return
    let ignored = false
    const matches = inContext ? rules.map((rule, index) => {
      if (++checks > 2_000_000) throw new Error('Docker 忽略规则匹配范围过大，请缩小构建范围。')
      const match = inherited[index] || rule.matches(relativePath.slice(contextPrefix.length))
      if (match) ignored = !rule.negate
      return match
    }) : []
    if (stat.isDirectory()) {
      if (ignored && !ancestor && !hasReinclusions) return
      if ((!ignored && tree) || needed || !relativePath) await mkdir(to, { recursive: true })
      for await (const entry of await opendir(from)) {
        if (!excluded.test(entry.name)) {
          await visit(relativePath ? relativePath + '/' + entry.name : entry.name, matches)
        }
      }
    } else if (needed || (inContext && !ignored)) {
      bytes += relativePath === ignorePath ? ignoreContents.length : stat.size
      if (++copied > 25000 || bytes > 512 * 1024 * 1024) throw new Error('构建目录太大，请选择更小的源码目录。')
      await mkdir(resolve(to, '..'), { recursive: true })
      if (relativePath === ignorePath) await writeFile(to, ignoreContents)
      else await copyFile(from, to)
    }
  }
  await visit('')
}

function within(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

function buildPaths(build) {
  return [
    ['dockerfile', posix.normalize(build.dockerfile).replace(/\/$/u, ''), 'blob'],
    ['context', posix.normalize(build.context).replace(/\/$/u, ''), 'tree'],
  ]
}

function missingBuildPath(key, path) {
  return key === 'dockerfile'
    ? `找不到 ${path}。请添加 Dockerfile，或选择已有文件。`
    : `找不到构建目录 ${path}，请检查路径。`
}

function configuredBuildPath(source, path) {
  return source.kind === 'github'
    ? `${source.repository}（${source.ref}）中的 ${path}`
    : resolve(source.directory, path)
}

export async function checkLocalBuild(directory, build, signal, configuredSource = { kind: 'local', directory }) {
  const source = await realpath(directory).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    return null
  })
  if (!source || !(await lstat(source)).isDirectory()) {
    return { directory: `找不到项目目录 ${configuredBuildPath(configuredSource, '.')}，请检查代码来源。` }
  }
  const errors = {}
  for (const [key, path, kind] of buildPaths(build)) {
    let entry = source
    let stat = await lstat(source)
    for (const part of path.split('/')) {
      signal?.throwIfAborted()
      entry = resolve(entry, part)
      if (!within(source, entry) || excluded.test(part)) {
        stat = null
        break
      }
      stat = await lstat(entry).catch((error) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
        return null
      })
      if (!stat || stat.isSymbolicLink()) {
        stat = null
        break
      }
    }
    if (!(kind === 'blob' ? stat?.isFile() : stat?.isDirectory()))
      errors[key] = missingBuildPath(key, configuredBuildPath(configuredSource, path))
  }
  return errors
}

const cloneArgs = (source) => ['--depth', '1', '--single-branch', '--branch', source.ref]

export async function checkWorkflowSource(source, build, signal) {
  if (source.kind === 'local') return checkLocalBuild(source.directory, build, signal)
  const temporary = await mkdtemp(join(tmpdir(), 'agh-ci-check-'))
  try {
    const options = { cwd: temporary, signal, timeoutMs: 18_000 }
    const clone = await localCommand(
      'git',
      ['clone', ...cloneArgs(source), '--filter=blob:none', '--no-checkout', '--', source.repository, '.'],
      options,
    )
    if (clone.code !== 0) return { repository: '无法读取 GitHub 仓库，请检查地址、分支和 Git 凭据。' }
    const errors = {}
    const paths = buildPaths(build).filter(([, path, kind]) => path !== '.' || kind !== 'tree')
    await Promise.all(
      paths.map(async ([key, path, kind]) => {
        const parent = posix.dirname(path)
        const filename = posix.basename(path)
        const tree = await localCommand(
          'git',
          ['ls-tree', '-z', parent === '.' ? 'HEAD' : `HEAD:${parent}`, '--', filename],
          options,
        )
        const row = tree.stdout.split('\0').find((entry) => entry.slice(entry.indexOf('\t') + 1) === filename)
        const [mode, type] = (row ?? '').split(' ')
        if (
          tree.code !== 0 ||
          type !== kind ||
          mode === '120000' ||
          path.split('/').some((part) => excluded.test(part))
        )
          errors[key] = missingBuildPath(key, configuredBuildPath(source, path))
      }),
    )
    return errors
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {})
  }
}

function transfer(session, method, from, to, signal) {
  signal.throwIfAborted()
  return new Promise((resolveTransfer, reject) => {
    const abort = () => {
      session.close()
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      session.close()
      reject(new Error('传输文件超时'))
    }, buildTimeout)
    signal.addEventListener('abort', abort, { once: true })
    session[method](from, to)
      .then(resolveTransfer, reject)
      .finally(() => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      })
  })
}

export async function executeWorkflow(plan, runId, signal, record, previous, io = {}) {
  const exec = io.localCommand ?? localCommand
  const transport = io.transport
  const docker = io.docker ?? 'docker'
  const temporary = await mkdtemp(join(tmpdir(), 'agh-ci-'))
  const sessions = new Map()
  const directories = new Map()
  const { workflow, environment, hosts } = plan
  // Docker names and archive paths are unique to this run.
  const image = `agh-workflow/${workflow.image.name}:${runId}`
  const container = `agh-ci-${runId}`
  const options = { signal, timeoutMs: buildTimeout }
  let localContext
  const runLocal = (command, args, overrides) => exec(command, args, { ...options, ...overrides })
  async function checked(result, label, stageLog = true) {
    const { code, stdout, stderr } = await result
    const output = `${stdout}\n${stderr}`.trim()
    if (stageLog && output) record.log(`[${label}]\n${output.slice(-outputLimit)}`)
    if (code !== 0) throw new Error(`${label}失败 (${code ?? 'timeout'})`)
    return stdout.trim()
  }
  async function session(host) {
    if (sessions.has(host)) return sessions.get(host)
    signal.throwIfAborted()
    const runner = hosts[host]
    if (!transport || !runner) throw new Error('SSH 执行连接不可用')
    const connection = await transport.connect(runner, runner.fingerprint, runner.jump?.fingerprint)
    sessions.set(host, connection)
    signal.throwIfAborted()
    return connection
  }
  async function remote(host, args, cwd, override) {
    const client = await session(host)
    const command = `${cwd ? `cd ${quote(cwd)} && ` : ''}${args.map(quote).join(' ')}`
    return client.exec(command, { ...options, ...override })
  }
  async function directory(host) {
    if (host === 'local') return temporary
    if (directories.has(host)) return directories.get(host)
    const created = await checked(
      remote(host, ['mktemp', '-d', '/tmp/agh-ci-XXXXXXXXXX']),
      '创建远程目录',
      false,
    )
    if (!/^\/tmp\/agh-ci-[a-zA-Z0-9]{10}$/.test(created)) throw new Error('远程工作目录无效')
    directories.set(host, created)
    return created
  }
  function dockerCommand(host, args, cwd, override) {
    return host === 'local'
      ? runLocal(docker, ['--context', localContext, ...args], { cwd, ...override })
      : remote(host, ['docker', ...args], cwd, override)
  }
  async function copyImage(from, to, reference = image) {
    if (from === to) return
    const archive = join(temporary, 'image.tar')
    const fromArchive = from === 'local' ? archive : `${await directory(from)}/image.tar`
    const toArchive = to === 'local' ? archive : `${await directory(to)}/image.tar`
    await checked(dockerCommand(from, ['image', 'save', '-o', fromArchive, reference]), '导出镜像')
    if (from !== 'local') await transfer(await session(from), 'download', fromArchive, archive, signal)
    if (to !== 'local') await transfer(await session(to), 'upload', archive, toArchive, signal)
    await checked(dockerCommand(to, ['image', 'load', '-i', toArchive]), '导入镜像')
  }
  async function imageId(host, ref) {
    const id = await checked(
      dockerCommand(host, ['image', 'inspect', '--format', '{{.Id}}', ref]),
      '读取镜像标识',
      false,
    )
    if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error('镜像标识无效')
    return id
  }

  async function buildAndStore(storage, registry) {
    const staged = join(temporary, 'source')
    let source
    let commit
    if (workflow.source.kind === 'github') {
      source = join(temporary, 'checkout')
      await checked(
        runLocal('git', ['clone', ...cloneArgs(workflow.source), '--', workflow.source.repository, source]),
        '拉取源码',
      )
      commit = await checked(
        runLocal('git', ['rev-parse', 'HEAD'], { cwd: source }),
        '读取 Git 提交',
        false,
      )
    } else {
      source = await realpath(workflow.source.directory)
      if (!(await lstat(source)).isDirectory()) throw new Error('代码来源必须是本地目录')
      if (within(source, temporary)) throw new Error('源码目录包含插件临时目录，请选择更具体的源码目录')
    }
    const [sourceError] = Object.values(await checkLocalBuild(source, workflow.build, signal, workflow.source))
    if (sourceError) throw new Error(sourceError)
    const builder = workflow.build.host
    if (builder === 'local') await snapshot(source, staged, signal)
    else await remoteSnapshot(source, staged, workflow.build, signal)
    const context = resolve(staged, workflow.build.context)
    const dockerfile = resolve(staged, workflow.build.dockerfile)
    const [snapshotError] = Object.values(await checkLocalBuild(staged, workflow.build, signal, workflow.source))
    if (snapshotError) throw new Error(snapshotError)
    record.update({ source: workflow.source, ...(commit && { commit }) })
    record.done('source')

    record.stage('build')
    if (builder === 'local') {
      await checked(
        dockerCommand(builder, ['build', '--tag', image, '--file', dockerfile, context], staged),
        '构建镜像',
      )
    } else {
      const dir = await directory(builder)
      const archive = join(temporary, 'source.tgz')
      const tar = localTarCommand()
      await checked(
        runLocal(tar.command, [...tar.prefix, '-czf', 'source.tgz', '-C', staged, '.'], { cwd: temporary }),
        '打包源码',
      )
      await transfer(await session(builder), 'upload', archive, `${dir}/source.tgz`, signal)
      await checked(remote(builder, ['mkdir', '-p', `${dir}/source`]), '创建构建目录')
      await checked(remote(builder, ['tar', '-xzf', `${dir}/source.tgz`, '-C', `${dir}/source`]), '解包源码')
      await checked(
        dockerCommand(
          builder,
          ['build', '--tag', image, '--file', workflow.build.dockerfile, workflow.build.context],
          `${dir}/source`,
        ),
        '构建镜像',
      )
    }
    const builtId = await imageId(builder, image)
    record.done('build')

    record.stage('storage')
    const published = registry ? `${workflow.image.registry}/${workflow.image.name}:${runId}` : image
    if (registry) {
      await checked(dockerCommand(builder, ['image', 'tag', image, published]), '标记镜像')
      await checked(dockerCommand(builder, ['image', 'push', published]), '推送镜像')
    } else {
      await copyImage(builder, storage)
      if (storage !== builder && (await imageId(storage, image)) !== builtId) {
        throw new Error('存放端镜像与本次构建不一致')
      }
    }
    record.update({ image: published, imageId: builtId })
    record.done('storage')
    return { published, builtId }
  }

  const registry = workflow.image.kind === 'registry'
  const storage = imageStorageHost(workflow.image)
  const builder = workflow.build.host
  const destination = plan.mode === 'build' ? undefined : environment.host
  try {
    record.stage(plan.mode === 'deploy' ? 'deploy' : 'source')
    if (
      (plan.mode !== 'deploy' && builder === 'local') ||
      (!registry && storage === 'local') ||
      destination === 'local'
    ) {
      localContext = await localDockerContext((args, label) => checked(runLocal(docker, args), label, false))
    }
    const built = plan.mode === 'deploy' ? null : await buildAndStore(storage, registry)
    if (!destination) return {}

    if (built) record.stage('deploy')
    const published = built?.published ?? plan.imageRef
    let builtId
    if (!built) {
      if (registry) {
        await checked(dockerCommand(destination, ['image', 'pull', published]), '拉取所选镜像')
        builtId = await imageId(destination, published)
      } else {
        builtId = await imageId(storage, published)
        await copyImage(storage, destination, builtId)
      }
      record.update({ image: published, imageId: builtId })
    } else {
      builtId = built.builtId
      if (registry && builder !== destination)
        await checked(dockerCommand(destination, ['image', 'pull', published]), '拉取镜像')
      else if (!registry && destination !== builder) await copyImage(storage, destination)
    }
    const destinationRef = !built && !registry ? builtId : published
    if ((await imageId(destination, destinationRef)) !== builtId) throw new Error('部署端镜像与所选镜像不一致')
    const canReplace =
      previous?.host === destination &&
      previous.targetRevision === plan.targetRevision &&
      previous.port === environment.port &&
      /^agh-ci-[a-z0-9-]+$/.test(previous.container)
    let containerId
    let stopRequested = false,
      attempted = false
    async function probe(path, requestSignal) {
      const url = 'http://127.0.0.1:' + environment.port + path
      if (destination !== 'local') {
        return (await remote(destination, ['curl', '--fail', '--silent', '--max-time', '2', url], undefined, {
          signal: requestSignal,
          timeoutMs: 3000,
        })).code === 0
      }
      return (io.fetch ?? fetch)(url, {
        signal: AbortSignal.any([requestSignal, AbortSignal.timeout(2000)]),
      }).then(
        (res) => {
          void res.body?.cancel().catch(() => {})
          return res.ok
        },
        () => false,
      )
    }
    try {
      if (canReplace) {
        const inspected = await dockerCommand(destination, [
          'container',
          'inspect',
          '--format',
          '{{.State.Running}}',
          previous.container,
        ])
        if (inspected.code === 0 && inspected.stdout.trim() === 'true') {
          stopRequested = true
          await checked(dockerCommand(destination, ['container', 'stop', previous.container]), '停止旧部署')
        }
      }
      attempted = true
      containerId = await checked(
        dockerCommand(destination, [
          'run',
          '-d',
          '--pull=never',
          '--name',
          container,
          '--label',
          `agnes.cicd.run=${runId}`,
          '--publish',
          `${environment.bind}:${environment.port}:${environment.containerPort}`,
          '--env',
          `PORT=${environment.containerPort}`,
          builtId,
        ]),
        '启动容器',
      )
      for (let attempt = 0; ; attempt++) {
        const running = await checked(
          dockerCommand(destination, ['container', 'inspect', '--format', '{{.State.Running}}', container]),
          '检查容器',
          false,
        )
        if (running !== 'true') throw new Error('部署容器已退出')
        if (!environment.healthPath) break
        if (await probe(environment.healthPath, signal)) break
        if (attempt >= 19) throw new Error('容器在等待时间内未通过就绪检查')
        await pause(1000, undefined, { signal })
      }
    } catch (error) {
      const cleanup = { signal: undefined, timeoutMs: 3000 }
      if (attempted)
        await checked(
          dockerCommand(destination, ['container', 'rm', '-f', container], undefined, cleanup),
          '清理新容器',
        ).catch((cause) => record.log(cause.message))
      if (stopRequested) {
        let recovery
        try {
          const oldCommand = (command, args = []) =>
            dockerCommand(destination, ['container', command, ...args, previous.container], undefined, cleanup)
          const running = () => checked(oldCommand('inspect', ['--format', '{{.State.Running}}']), '检查旧容器', false)
          let isRunning = (await running()) === 'true'
          if (!isRunning) {
            await checked(oldCommand('start'), '启动旧容器').catch((cause) => record.log(cause.message))
            isRunning = (await running()) === 'true'
          }
          if (!isRunning) recovery = '旧服务未恢复，旧容器未运行。'
          else if (previous.healthPath) {
            const recoverySignal = AbortSignal.timeout(6500)
            let ready = await probe(previous.healthPath, recoverySignal)
            while (!ready && !recoverySignal.aborted) {
              await pause(500, undefined, { signal: recoverySignal }).catch(() => {})
              if (!recoverySignal.aborted) ready = await probe(previous.healthPath, recoverySignal)
            }
            recovery = ready
              ? '旧服务已恢复，就绪检查通过。'
              : '旧容器已启动，但旧服务未通过就绪检查。'
          } else {
            recovery = '旧容器已恢复运行。此版本没有配置可核对的就绪检查。'
          }
        } catch (cause) {
          recovery = '未能确认旧服务恢复。' + cause.message + '。'
        }
        record.update({ recovery })
        record.log(recovery)
      } else if (attempted) {
        record.update({ recovery: '本次没有停止旧容器。' })
      }
      throw error
    }
    if (stopRequested)
      await dockerCommand(destination, ['container', 'rm', previous.container]).catch(() => {})
    record.done('deploy')
    return {
      container,
      ...(/^[a-f0-9]{64}$/u.test(containerId) && { containerId }),
      url: environment.url || (destination === 'local' ? `http://127.0.0.1:${environment.port}` : ''),
      host: destination,
      port: environment.port,
      healthPath: environment.healthPath,
      targetRevision: plan.targetRevision,
    }
  } finally {
    await Promise.allSettled(
      [...directories].map(([host, dir]) =>
        sessions.get(host)?.exec(['rm', '-rf', '--', dir].map(quote).join(' '), { timeoutMs: 3000 }),
      ),
    )
    for (const connection of sessions.values()) connection.close()
    await rm(temporary, { recursive: true, force: true }).catch(() => {})
  }
}

// ---- deployed container lifecycle and logs -----------------------------------

async function withHostSession(hosts, host, signal, io, work) {
  const { docker = 'docker', transport } = io ?? {}
  if (host === 'local') {
    const read = async (args, label) => {
      const result = await localCommand(docker, args, { signal, timeoutMs: 6000 })
      if (result.code !== 0 || !result.stdout.trim()) throw new Error(label)
      return result.stdout.trim()
    }
    const context = await localDockerContext(read)
    const execDocker = (args, override) =>
      localCommand(docker, ['--context', context, ...args], { signal, timeoutMs: 15_000, ...override })
    const execShell = (command, override) =>
      localCommand(command[0], command.slice(1), { signal, timeoutMs: 15_000, ...override })
    return work({ execDocker, execShell })
  }
  const runner = hosts?.[host]
  if (!runner) throw new Error('部署服务器不存在或已被删除')
  if (!transport) throw new Error('SSH 执行连接不可用')
  const connection = await transport.connect(runner, runner.fingerprint, runner.jump?.fingerprint)
  try {
    const execDocker = (args, override) =>
      connection.exec(['docker', ...args].map(quote).join(' '), { signal, timeoutMs: 15_000, ...override })
    const execShell = (command, override) =>
      connection.exec(command.map(quote).join(' '), { signal, timeoutMs: 15_000, ...override })
    return await work({ execDocker, execShell })
  } finally {
    connection.close()
  }
}

function failureText(result) {
  return `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`.trim().slice(-1200)
}

export async function containerState(hosts, host, container, signal, io) {
  return withHostSession(hosts, host, signal, io, async ({ execDocker }) => {
    const result = await execDocker(
      ['container', 'inspect', '--format', '{{.State.Status}}', container],
      { timeoutMs: 12_000 },
    )
    if (result.code !== 0) return { exists: false, running: false, status: 'missing' }
    const status = String(result.stdout ?? '').trim() || 'unknown'
    return { exists: true, running: status === 'running', status }
  })
}

export async function stopContainer(hosts, host, container, signal, io) {
  return withHostSession(hosts, host, signal, io, async ({ execDocker }) => {
    const result = await execDocker(['container', 'stop', container], { timeoutMs: 35_000 })
    if (result.code !== 0) throw new Error(`停止容器失败：${failureText(result) || `退出码 ${result.code}`}`)
    return true
  })
}

export async function startContainer(hosts, host, container, signal, io) {
  return withHostSession(hosts, host, signal, io, async ({ execDocker }) => {
    const result = await execDocker(['container', 'start', container], { timeoutMs: 25_000 })
    if (result.code !== 0) throw new Error(`启动容器失败：${failureText(result) || `退出码 ${result.code}`}`)
    return true
  })
}

export async function readContainerLogs(hosts, host, container, { tail = 200, since } = {}, signal, io) {
  const count = Math.min(2000, Math.max(1, Number.isInteger(tail) ? tail : 200))
  return withHostSession(hosts, host, signal, io, async ({ execDocker }) => {
    const args = ['logs', '--tail', String(count)]
    if (since) args.push('--since', String(since))
    args.push(container)
    const result = await execDocker(args, { timeoutMs: 20_000, outputLimit: 60_000 })
    if (result.code !== 0) throw new Error(`读取容器日志失败：${failureText(result) || `退出码 ${result.code}`}`)
    const combined = [result.stdout, result.stderr].filter((part) => part && part.trim()).join('\n')
    return { logs: combined.slice(-60_000), tail: count }
  })
}

export async function probeHostHttp(hosts, host, port, path, signal, io) {
  const url = `http://127.0.0.1:${port}${path}`
  if (host === 'local') {
    return (io?.fetch ?? fetch)(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) }).then(
      (res) => {
        void res.body?.cancel().catch(() => {})
        return res.ok
      },
      () => false,
    )
  }
  try {
    return await withHostSession(hosts, host, signal, io, async ({ execShell }) => {
      const result = await execShell(['curl', '--fail', '--silent', '--max-time', '2', url], { timeoutMs: 3000 })
      return result.code === 0
    })
  } catch {
    return false
  }
}
