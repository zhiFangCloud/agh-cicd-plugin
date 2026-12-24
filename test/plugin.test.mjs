import assert from 'node:assert/strict'
import test from 'node:test'
import { registerPlugin } from '../src/plugin.mjs'
import { SECRET_MASK } from '../src/pipeline-store.mjs'

function memoryStore() {
  const map = new Map()
  return {
    map,
    get: (key) => map.get(key),
    set: (key, value) => map.set(key, value),
    delete: (key) => map.delete(key),
  }
}

async function createProfile(legacyStore) {
  const store = memoryStore()
  const services = new Map()
  let config
  const controller = new AbortController()
  let started
  registerPlugin({
    profileRuntime: {
      register(value) {
        config = value
        return { get: async () => started }
      },
    },
    services: {
      register(definition) {
        services.set(definition.name, definition)
      },
    },
  })
  started = await config.start({
    store,
    signal: controller.signal,
    onShutdown() {},
    assertCurrent() {},
    ready() {},
  })
  const call = (name, input) =>
    services.get(`cicd.${name}`).handler(input, {
      signal: controller.signal,
      store: legacyStore ?? store,
      throwIfAborted() {},
    })
  return { store, call }
}

test('同进程多 profile 的托管存储与旧数据导入互不串扰', async () => {
  const legacyA = memoryStore()
  legacyA.set('workflow-settings', {
    environments: [
      { id: 'prod-a', name: '生产 A', host: 'local', bind: '127.0.0.1', port: 18081, containerPort: 8080, url: '', healthPath: '' },
    ],
  })
  const legacyB = memoryStore()
  legacyB.set('workflow-settings', {
    environments: [
      { id: 'prod-b', name: '生产 B', host: 'local', bind: '127.0.0.1', port: 18082, containerPort: 8080, url: '', healthPath: '' },
    ],
  })
  const profileA = await createProfile(legacyA)
  const profileB = await createProfile(legacyB)

  const savedA = await profileA.call('pipeline.save', {
    pipeline: {
      name: 'alpha',
      variables: [{ name: 'token', value: 'secret-a', secret: true }],
      stages: [{ name: '阶段', nodes: [{ id: 'n1', name: '脚本', type: 'script', params: { script: 'echo a' } }] }],
    },
  })
  assert.equal(savedA.ok, true, savedA.error)
  const savedB = await profileB.call('pipeline.save', {
    pipeline: {
      name: 'beta',
      stages: [{ name: '阶段', nodes: [{ id: 'n1', name: '脚本', type: 'script', params: { script: 'echo b' } }] }],
    },
  })
  assert.equal(savedB.ok, true, savedB.error)

  const stateA = await profileA.call('state', {})
  const stateB = await profileB.call('state', {})
  assert.deepEqual(
    stateA.pipelines.map((item) => item.name),
    ['alpha'],
  )
  assert.deepEqual(
    stateB.pipelines.map((item) => item.name),
    ['beta'],
  )
  assert.ok(stateA.environments.some((env) => env.id === 'prod-a'))
  assert.equal(stateA.environments.some((env) => env.id === 'prod-b'), false)
  assert.ok(stateB.environments.some((env) => env.id === 'prod-b'))
  assert.equal(stateB.environments.some((env) => env.id === 'prod-a'), false)
  assert.equal(stateA.pipelines[0].variables[0].value, SECRET_MASK)
  assert.equal(JSON.stringify(stateA).includes('secret-a'), false)

  const cross = await profileA.call('pipeline.get', { id: savedB.pipeline.id })
  assert.equal(cross.ok, false)
  assert.match(cross.error, /流水线不存在/)
  const own = await profileA.call('pipeline.get', { id: savedA.pipeline.id })
  assert.equal(own.ok, true)
  assert.equal(own.pipeline.variables[0].value, SECRET_MASK)
  assert.equal(JSON.stringify(own).includes('secret-a'), false)
})


test('已保存飞书流水线经脱敏读取后仍可校验，脱敏占位不会误报地址错误', async () => {
  const profile = await createProfile()
  const saved = await profile.call('pipeline.save', {
    pipeline: {
      name: 'feishu-validate',
      stages: [
        {
          name: '通知',
          nodes: [
            {
              id: 'notify',
              name: '飞书通知',
              type: 'feishu',
              params: {
                webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/real-hook-id',
                message: 'hello',
                signSecret: 'real-sign-secret',
              },
            },
          ],
        },
      ],
    },
  })
  assert.equal(saved.ok, true, saved.error)
  const masked = await profile.call('pipeline.get', { id: saved.pipeline.id })
  assert.equal(masked.ok, true, masked.error)
  assert.equal(masked.pipeline.stages[0].nodes[0].params.webhook, SECRET_MASK)
  const validated = await profile.call('pipeline.validate', { pipeline: masked.pipeline })
  assert.equal(validated.ok, true, validated.error)
  assert.deepEqual(validated.errors, [])
  assert.equal(validated.nodes.length, 1)
  assert.equal(JSON.stringify(validated).includes('real-hook-id'), false)
})
