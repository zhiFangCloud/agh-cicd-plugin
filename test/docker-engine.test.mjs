import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { localCommand, safeHostEnvironment } from '../src/pipeline-exec.mjs'
import { startPipelineRuntime } from '../src/pipeline-engine.mjs'
import { ensureSchema, readDeploymentHistory, savePipeline, storeKeys, writeDeployment } from '../src/pipeline-store.mjs'

function memoryStore() {
  const map = new Map()
  return {
    map,
    get: (key) => map.get(key),
    set: (key, value) => map.set(key, value),
    delete: (key) => map.delete(key),
  }
}

function ok(stdout = '') {
  return { code: 0, stdout, stderr: '' }
}

function mockDocker() {
  const calls = []
  const localCommand = async (command, args) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    if (line.includes('context show')) return ok('desktop-linux')
    if (line.includes('context inspect')) return ok('npipe:////./pipe/dockerDesktopLinuxEngine')
    if (line.includes('version')) return ok('27.0.1')
    if (line.includes('image inspect')) return ok(`sha256:${'a'.repeat(64)}`)
    if (line.includes('container inspect') && args.includes('{{.State.Running}}')) return ok('true')
    if (line.includes('container inspect') && args.some((arg) => arg.includes('{{.State.Status}}|')))
      return ok('running|true|2026-01-01T00:00:00Z|0|0|false')
    if (line.includes('container inspect') && args.includes('{{.State.Status}}')) return ok('running')
    if (line.includes(' container rm')) return ok('')
    if (args.includes('run')) return ok('container-id')
    if (args.includes('build')) return ok('Successfully built image')
    if (args.includes('tag')) return ok('')
    if (args.includes('push')) return ok('pushed')
    if (args.includes('start') || args.includes('stop')) return ok('')
    return ok('')
  }
  return { calls, localCommand }
}

function createRuntime(localCommand, ioOverrides = {}) {
  const store = memoryStore()
  ensureSchema(store)
  const controller = new AbortController()
  let shutdown
  const runtime = startPipelineRuntime(
    {
      store,
      signal: controller.signal,
      onShutdown: (fn) => {
        shutdown = fn
      },
      assertCurrent() {},
      ready() {},
    },
    { localCommand, resolveDockerBinary: async () => 'docker', ...ioOverrides },
  )
  return { store, runtime, shutdown: () => shutdown?.() }
}

const basePipeline = (nodes) => ({
  name: `docker-test-${Math.random().toString(36).slice(2, 8)}`,
  stages: [{ name: '主流程', nodes }],
})

async function waitRun(store, runId) {
  const start = Date.now()
  for (;;) {
    const run = store.get(storeKeys.run(runId))
    if (run && ['succeeded', 'failed', 'cancelled', 'unknown'].includes(run.state)) return run
    if (Date.now() - start > 8000) throw new Error('等待运行结束超时')
    await delay(30)
  }
}

test('docker 节点：构建输出镜像，推送节点复用上游镜像', async () => {
  const { calls, localCommand } = mockDocker()
  const { store, runtime } = createRuntime(localCommand)
  const pipeline = savePipeline(store, {
    name: 'docker-flow',
    stages: [
      {
        name: '构建',
        nodes: [
          {
            id: 'build',
            name: '构建',
            type: 'docker',
            params: { mode: 'build', projectDir: '.', imageName: 'web-app', tag: 'v1', context: '.', dockerfile: 'Dockerfile' },
          },
        ],
      },
      {
        name: '推送',
        nodes: [
          {
            id: 'push',
            name: '推送',
            type: 'docker',
            params: { mode: 'push', projectDir: '.', sourceImage: '', targetImage: 'localhost:5000/web-app:v1' },
          },
        ],
      },
    ],
  })
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  assert.equal(run.nodes.find((node) => node.id === 'build').outputs.image, 'web-app:v1')
  assert.equal(run.nodes.find((node) => node.id === 'push').outputs.image, 'localhost:5000/web-app:v1')
  assert.ok(calls.some((line) => line.includes('--context desktop-linux build -t web-app:v1')))
  assert.ok(calls.some((line) => line.includes('--context desktop-linux tag web-app:v1 localhost:5000/web-app:v1')))
  assert.ok(calls.some((line) => line.includes('--context desktop-linux push localhost:5000/web-app:v1')))
  assert.ok(!calls.some((line) => line.includes('--context undefined') || line.includes('--context null')))
})

test('docker 自定义命令与 deploy 节点部署到本地环境并记录历史', async () => {
  const { calls, localCommand } = mockDocker()
  const { store, runtime } = createRuntime(localCommand)
  const pipeline = savePipeline(store, {
    name: 'deploy-flow',
    stages: [
      {
        name: '执行',
        nodes: [
          {
            id: 'cmd',
            name: 'docker 命令',
            type: 'docker',
            params: { mode: 'commands', projectDir: '.', commands: 'docker ps' },
          },
        ],
      },
      {
        name: '部署',
        nodes: [
          {
            id: 'release',
            name: '部署',
            type: 'deploy',
            params: { host: 'local', bind: '127.0.0.1', port: 18080, containerPort: 8080, image: 'web-app:v1', healthPath: '' },
          },
        ],
      },
    ],
  })
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  const release = run.nodes.find((node) => node.id === 'release')
  assert.match(release.outputs.container, /^agh-pl-/)
  const inlineEnvId = `node:${pipeline.id}:release`
  const record = store.get(storeKeys.deployment(inlineEnvId))
  assert.ok(record?.container)
  assert.equal(record.image, 'web-app:v1')
  const history = store.get(storeKeys.deploymentHistory(inlineEnvId))
  assert.equal(history.length, 1)
  assert.equal(history[0].imageRef, 'web-app:v1')
  const deployments = await runtime.deployments(false)
  assert.equal(deployments.length, 1)
  assert.equal(deployments[0].environmentId, inlineEnvId)
  for (const value of Object.values(deployments[0])) assert.notEqual(value, undefined)
  assert.equal(calls.filter((line) => line.includes(' run -d')).length, 1)
})

test('本机命令环境剔除被序列化成 undefined 的环境变量', async () => {
  const script = "process.stdout.write(String(process.env.BUILDX_BUILDER ?? ''))"
  const clean = await localCommand(process.execPath, ['-e', script], {
    env: { BUILDX_BUILDER: undefined },
    timeoutMs: 15_000,
  })
  assert.equal(clean.code, 0)
  assert.equal(clean.stdout, '')

  const kept = await localCommand(process.execPath, ['-e', 'process.stdout.write(process.env.AGH_TEST_FLAG ?? "")'], {
    env: { AGH_TEST_FLAG: 'yes' },
    timeoutMs: 15_000,
  })
  assert.equal(kept.stdout, 'yes')
})


test('内联 deploy 节点在缺少预设环境时支持刷新、停止、启动、健康检查与回滚', async () => {
  const { localCommand } = mockDocker()
  const fetchOk = async () => ({ ok: true, status: 200, body: { cancel: async () => {} } })
  const { store, runtime } = createRuntime(localCommand, { fetch: fetchOk })
  const pipeline = savePipeline(store, {
    name: 'inline-ops',
    stages: [
      {
        name: '部署',
        nodes: [
          {
            id: 'release',
            name: '线上服务',
            type: 'deploy',
            params: { host: 'local', name: '线上服务', bind: '127.0.0.1', port: 18081, containerPort: 8080, image: 'web-app:v2', healthPath: '' },
          },
        ],
      },
    ],
  })
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  const envId = `node:${pipeline.id}:release`
  const initial = store.get(storeKeys.deployment(envId))
  assert.equal(initial.bind, '127.0.0.1')
  assert.equal(initial.containerPort, 8080)
  assert.equal(initial.environmentName, '线上服务')

  const stopped = await runtime.stopDeployment(envId)
  assert.equal(stopped.ok, true, stopped.error)
  assert.equal(store.get(storeKeys.deployment(envId)).state, 'stopped')
  assert.equal(store.get(storeKeys.deployment(envId)).environmentName, '线上服务')

  // refresh 不能跳过内联部署记录；模拟容器仍在运行，状态应刷新回 running。
  const rows = await runtime.deployments(true)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].environmentName, '线上服务')
  assert.equal(rows[0].state, 'running')

  await runtime.stopDeployment(envId)
  const started = await runtime.startDeployment(envId)
  assert.equal(started.ok, true, started.error)
  assert.equal(started.deployment.environmentName, '线上服务')
  assert.equal(Object.values(store.get(storeKeys.deployment(envId))).some((value) => value === undefined), false)

  // 健康检查按部署记录中保存的 healthPath 回退执行，而不是跳过 HTTP 探测。
  writeDeployment(store, envId, { ...store.get(storeKeys.deployment(envId)), healthPath: '/health' })
  const health = await runtime.healthCheck(envId)
  assert.equal(health.ok, true, health.error)
  assert.equal(health.check.result, 'healthy')
  assert.equal(health.check.http?.path, '/health')

  const history = readDeploymentHistory(store, envId)
  const rolled = await runtime.rollback(envId, history.items[0].deploymentId)
  assert.equal(rolled.ok, true, rolled.error)
  assert.equal(rolled.deployment.port, 18081)
  assert.equal(store.get(storeKeys.deployment(envId)).environmentName, '线上服务')
})

test('Docker 自定义命令拒绝非 docker 语法与远程连接参数', async () => {
  const { localCommand } = mockDocker()
  const { store, runtime } = createRuntime(localCommand)
  for (const [commands, pattern] of [
    ['docker ps; echo hacked', /仅支持直接填写 docker 子命令/],
    ['bash -c "id"', /必须以 docker 开头/],
    ['docker --context other ps', /不能指定远程 Docker 地址/],
  ]) {
    const pipeline = savePipeline(
      store,
      basePipeline([{ id: 'cmd', name: '命令', type: 'docker', params: { mode: 'commands', projectDir: '.', commands } }]),
    )
    const run = await waitRun(store, runtime.start(pipeline.id).runId)
    assert.equal(run.state, 'failed')
    assert.match(run.nodes[0].error, pattern)
  }
})

test('子进程环境变量白名单剥离宿主敏感变量', async () => {
  const env = safeHostEnvironment({
    PATH: '/usr/bin',
    DOCKER_HOST: 'npipe:////./pipe/docker_engine',
    OPENAI_API_KEY: 'host-model-key',
    AGH_SESSION_TOKEN: 'host-token',
    AWS_SECRET_ACCESS_KEY: 'host-aws-secret',
    HOME: '/home/user',
  })
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.DOCKER_HOST, 'npipe:////./pipe/docker_engine')
  assert.equal(env.HOME, '/home/user')
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.AGH_SESSION_TOKEN, undefined)
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
})
