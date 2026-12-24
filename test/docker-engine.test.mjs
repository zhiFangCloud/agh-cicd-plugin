import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { localCommand } from '../src/pipeline-exec.mjs'
import { startPipelineRuntime } from '../src/pipeline-engine.mjs'
import { ensureSchema, savePipeline, storeKeys } from '../src/pipeline-store.mjs'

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

function createRuntime(localCommand) {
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
    { localCommand, resolveDockerBinary: async () => 'docker' },
  )
  return { store, runtime, shutdown: () => shutdown?.() }
}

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
            params: { mode: 'build', projectDir: process.cwd(), imageName: 'web-app', tag: 'v1', context: '.', dockerfile: 'Dockerfile' },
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
            params: { mode: 'push', projectDir: process.cwd(), sourceImage: '', targetImage: 'localhost:5000/web-app:v1' },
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
            params: { mode: 'commands', projectDir: process.cwd(), commands: 'docker ps' },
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
