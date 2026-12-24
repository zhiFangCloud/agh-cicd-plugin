import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendDeploymentRecord,
  deleteEnvironment,
  deletePipeline,
  deleteRunner,
  ensureSchema,
  listPipelines,
  readDeployment,
  readDeploymentHistory,
  readEnvironments,
  readRunners,
  readRun,
  registerRun,
  saveEnvironment,
  savePipeline,
  saveRunner,
  runSummary,
  storeKeys,
  writeDeployment,
} from '../src/pipeline-store.mjs'

function memoryStore() {
  const map = new Map()
  return {
    map,
    get: (key) => map.get(key),
    set: (key, value) => map.set(key, value),
    delete: (key) => map.delete(key),
  }
}

test('1.0.0 升级清理旧数据并保留 Runner 与迁移部署环境', () => {
  const store = memoryStore()
  const oldRunner = {
    id: 'r1',
    name: 'runner-1',
    host: '10.0.0.5',
    port: 22,
    username: 'root',
    authType: 'key',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc',
    workdir: '/tmp/agh-runner',
    fingerprint: `SHA256:${'a'.repeat(43)}=`,
  }
  store.set('runners', [oldRunner])
  store.set('workflow-settings', {
    revision: 4,
    environments: [
      { id: 'local', name: '本地', host: 'local', bind: '127.0.0.1', port: 18080, containerPort: 8080, url: '', healthPath: '' },
      { id: 'prod', name: '生产', host: 'r1', bind: '0.0.0.0', port: 80, containerPort: 8080, url: 'https://example.com', healthPath: '/health' },
    ],
    workflows: [{ id: 'w1', name: 'old' }],
  })
  store.set('run-history', ['old-run'])
  store.set('run:old-run', { id: 'old-run' })
  store.set('deployed-environments', ['local'])
  store.set('deployment:local', { container: 'old-container' })
  store.set('deployment-history:local', [{ deploymentId: 'd1' }])
  store.set('health-history:local', [{ result: 'healthy' }])

  assert.equal(ensureSchema(store), true)
  assert.equal(store.get('workflow-settings'), undefined)
  assert.equal(store.get('run:old-run'), undefined)
  assert.equal(store.get('run-history'), undefined)
  assert.equal(store.get('deployment:local'), undefined)
  assert.equal(store.get('deployment-history:local'), undefined)
  assert.equal(readRunners(store).length, 1)
  assert.equal(readRunners(store)[0].privateKey.startsWith('-----BEGIN'), true)
  const environments = readEnvironments(store)
  assert.deepEqual(
    environments.map((env) => env.id),
    ['local', 'prod'],
  )
  assert.equal(store.get(storeKeys.schema), '1.0.0')
  assert.equal(ensureSchema(store), false)
})

test('流水线保存、校验失败、重名与删除', () => {
  const store = memoryStore()
  ensureSchema(store)
  const saved = savePipeline(store, {
    name: 'demo',
    stages: [{ name: '阶段一', nodes: [{ name: '脚本', type: 'script', params: { script: 'echo hi' } }] }],
  })
  assert.equal(saved.revision, 1)
  assert.match(saved.id, /^[0-9a-f-]{36}$/)
  assert.match(saved.stages[0].nodes[0].id, /^node_/)
  const updated = savePipeline(store, { ...saved, description: 'updated' })
  assert.equal(updated.revision, 2)
  assert.equal(updated.createdAt, saved.createdAt)
  assert.throws(
    () => savePipeline(store, { ...saved, id: undefined, name: 'demo', stages: saved.stages }),
    /同名流水线/,
  )
  assert.throws(() => savePipeline(store, { name: 'bad', stages: [] }), /至少需要定义一个阶段/)
  assert.equal(listPipelines(store).length, 1)
  deletePipeline(store, saved.id)
  assert.equal(listPipelines(store).length, 0)
})

test('Runner 与环境引用的删除保护', () => {
  const store = memoryStore()
  ensureSchema(store)
  const runner = saveRunner(store, {
    name: 'runner-a',
    host: '10.0.0.9',
    port: 22,
    username: 'root',
    authType: 'key',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\naaa',
    workdir: '/tmp/agh-runner',
  })
  assert.equal(runner.verified, false)
  const env = saveEnvironment(store, {
    name: '生产',
    host: runner.id,
    bind: '0.0.0.0',
    port: 8080,
    containerPort: 80,
    url: '',
    healthPath: '/health',
  })
  savePipeline(store, {
    name: 'refs',
    stages: [
      {
        name: '部署',
        nodes: [
          {
            name: '远端',
            type: 'runner',
            params: { runnerId: runner.id, script: 'uname -a' },
          },
          {
            name: '部署',
            type: 'deploy',
            params: { host: runner.id, bind: '0.0.0.0', port: 8080, containerPort: 80, image: 'app:1' },
          },
        ],
      },
    ],
  })
  assert.throws(() => deleteRunner(store, runner.id), /正在被使用/)
  // 部署节点改为节点内联配置后，环境资源不再被流水线引用
  deleteEnvironment(store, env.id)
  const pipelineId = listPipelines(store)[0].id
  deletePipeline(store, pipelineId)
  deleteRunner(store, runner.id)
  assert.equal(readRunners(store).length, 0)
})

test('运行记录、部署记录与历史裁剪', () => {
  const store = memoryStore()
  ensureSchema(store)
  registerRun(store, {
    id: 'run-1',
    state: 'running',
    startedAt: new Date().toISOString(),
    nodes: [
      { id: 'a', state: 'succeeded' },
      { id: 'b', state: 'failed' },
    ],
    approvals: [],
  })
  assert.equal(readRun(store, 'run-1').state, 'running')
  const summary = runSummary(readRun(store, 'run-1'))
  assert.equal(summary.taskCounts.succeeded, 1)
  assert.equal(summary.taskCounts.failed, 1)
  // 运行中的摘要不能带 undefined 字段，否则宿主会拒绝 query 输出（页面报后端不可用）。
  assert.equal('finishedAt' in summary, false)
  assert.deepEqual(Object.keys(summary).filter((key) => summary[key] === undefined), [])
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary)
  const now = new Date().toISOString()
  appendDeploymentRecord(
    store,
    'local',
    { deploymentId: 'd1', environmentId: 'local', kind: 'deploy', imageRef: 'app:1', deployedAt: now, healthStatus: 'unchecked' },
    { currentId: 'd1', limit: 1 },
  )
  appendDeploymentRecord(
    store,
    'local',
    { deploymentId: 'd2', environmentId: 'local', kind: 'deploy', imageRef: 'app:2', deployedAt: now, healthStatus: 'unchecked' },
    { currentId: 'd2', limit: 1 },
  )
  writeDeployment(store, 'local', {
    deploymentId: 'd2',
    environmentId: 'local',
    container: 'container-2',
    image: 'app:2',
    state: 'running',
    deployedAt: now,
  })
  const history = readDeploymentHistory(store, 'local')
  assert.equal(history.currentDeploymentId, 'd2')
  assert.deepEqual(
    history.items.map((item) => item.deploymentId),
    ['d2'],
  )
  assert.equal(readDeployment(store, 'local').container, 'container-2')
})
