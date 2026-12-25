import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendDeploymentRecord,
  deleteEnvironment,
  deleteNotificationChannel,
  deletePipeline,
  deleteRunner,
  ensureSchema,
  listPipelines,
  readDeployment,
  readDeploymentHistory,
  readEnvironments,
  readNotificationChannels,
  readRunners,
  getPipeline,
  importLegacyResources,
  maskPipeline,
  readRun,
  registerRun,
  saveEnvironment,
  saveNotificationChannel,
  savePipeline,
  saveRunner,
  runSummary,
  SECRET_MASK,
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


test('流水线密钥脱敏并在保存时沿用旧值', () => {
  const store = memoryStore()
  ensureSchema(store)
  const dingChannel = saveNotificationChannel(store, {
    name: '告警钉钉',
    type: 'dingtalk',
    webhook: 'https://oapi.dingtalk.com/robot/send?access_token=real-notify-ding',
    signSecret: 'SECnotifyRealSecret',
  })
  assert.equal(dingChannel.webhook, SECRET_MASK)
  assert.equal(dingChannel.signSecret, SECRET_MASK)
  assert.equal(JSON.stringify(dingChannel).includes('real-notify-ding'), false)
  // 编辑通知渠道名称且保留脱敏占位时，应沿用已保存的真实 Webhook 与加签密钥
  const updatedDing = saveNotificationChannel(store, {
    id: dingChannel.id,
    name: '值班告警钉钉',
    type: 'dingtalk',
    webhook: SECRET_MASK,
    signSecret: SECRET_MASK,
  })
  assert.equal(updatedDing.name, '值班告警钉钉')
  assert.equal(
    readNotificationChannels(store)[0].webhook,
    'https://oapi.dingtalk.com/robot/send?access_token=real-notify-ding',
  )
  assert.equal(readNotificationChannels(store)[0].signSecret, 'SECnotifyRealSecret')

  const saved = savePipeline(store, {
    name: 'secrets',
    variables: [
      { name: 'token', value: 'real-secret-token', secret: true },
      { name: 'env', value: 'prod' },
    ],
    notifications: {
      events: {
        failed: {
          enabled: true,
          channelIds: [dingChannel.id],
          title: '自定义告警：{{pipelineName}}',
          template: '故障：{{error}}',
        },
      },
    },
    stages: [
      {
        name: '阶段',
        nodes: [
          {
            id: 'n1',
            name: '通知',
            type: 'feishu',
            params: {
              webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/real-hook',
              message: 'hi',
              signSecret: 'real-sign-secret',
            },
          },
          {
            id: 'n2',
            name: '请求',
            type: 'http',
            params: {
              url: 'https://api.example.com/deploy',
              headers: 'Content-Type: application/json\nAuthorization: Bearer real-token',
            },
          },
          {
            id: 'n3',
            name: 'COS上传',
            type: 'cos',
            params: {
              action: 'upload',
              region: 'ap-guangzhou',
              bucket: 'demo-1250000000',
              secretId: 'AKIDRealSecretIdValue12345',
              secretKey: 'RealCosSecretKeyValue67890',
              objectKey: 'pkg/app.zip',
              localPath: 'dist/app.zip',
            },
          },
          {
            id: 'n4',
            name: '企微',
            type: 'wecom',
            params: {
              webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=real-wecom-key',
              msgType: 'text',
              message: 'ok',
            },
          },
          {
            id: 'n5',
            name: '钉钉',
            type: 'dingtalk',
            params: {
              webhook: 'https://oapi.dingtalk.com/robot/send?access_token=real-ding-token',
              msgType: 'markdown',
              title: '通知',
              message: 'ok',
              signSecret: 'SECrealDingSecret',
            },
          },
        ],
      },
    ],
  })
  const masked = maskPipeline(saved)
  assert.equal(masked.variables[0].value, SECRET_MASK)
  assert.equal(masked.variables[1].value, 'prod')
  assert.equal(masked.stages[0].nodes[0].params.webhook, SECRET_MASK)
  assert.equal(masked.stages[0].nodes[0].params.signSecret, SECRET_MASK)
  assert.match(masked.stages[0].nodes[1].params.headers, /Authorization: ••••••••/)
  assert.equal(masked.stages[0].nodes[2].params.secretId, SECRET_MASK)
  assert.equal(masked.stages[0].nodes[2].params.secretKey, SECRET_MASK)
  assert.equal(masked.stages[0].nodes[3].params.webhook, SECRET_MASK)
  assert.equal(masked.stages[0].nodes[4].params.webhook, SECRET_MASK)
  assert.equal(masked.stages[0].nodes[4].params.signSecret, SECRET_MASK)
  assert.equal(JSON.stringify(masked).includes('real-secret-token'), false)
  assert.equal(JSON.stringify(masked).includes('real-hook'), false)
  assert.equal(JSON.stringify(masked).includes('real-sign-secret'), false)
  assert.equal(JSON.stringify(masked).includes('AKIDRealSecretIdValue12345'), false)
  assert.equal(JSON.stringify(masked).includes('RealCosSecretKeyValue67890'), false)
  assert.equal(JSON.stringify(masked).includes('real-wecom-key'), false)
  assert.equal(JSON.stringify(masked).includes('real-ding-token'), false)
  assert.equal(JSON.stringify(masked).includes('SECrealDingSecret'), false)

  // 被流水线引用中的插件通知渠道拒绝直接删除
  assert.throws(() => deleteNotificationChannel(store, dingChannel.id), /正在被使用/)

  savePipeline(store, masked)
  const restored = getPipeline(store, saved.id)
  assert.equal(restored.variables[0].value, 'real-secret-token')
  assert.equal(restored.notifications.events.failed.title, '自定义告警：{{pipelineName}}')
  assert.equal(restored.notifications.events.failed.template, '故障：{{error}}')

  deletePipeline(store, saved.id)
  deleteNotificationChannel(store, dingChannel.id)
  assert.equal(readNotificationChannels(store).length, 0)
  assert.equal(restored.stages[0].nodes[0].params.webhook, 'https://open.feishu.cn/open-apis/bot/v2/hook/real-hook')
  assert.equal(restored.stages[0].nodes[0].params.signSecret, 'real-sign-secret')
  assert.equal(restored.stages[0].nodes[2].params.secretId, 'AKIDRealSecretIdValue12345')
  assert.equal(restored.stages[0].nodes[2].params.secretKey, 'RealCosSecretKeyValue67890')
  assert.equal(
    restored.stages[0].nodes[3].params.webhook,
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=real-wecom-key',
  )
  assert.equal(
    restored.stages[0].nodes[4].params.webhook,
    'https://oapi.dingtalk.com/robot/send?access_token=real-ding-token',
  )
  assert.equal(restored.stages[0].nodes[4].params.signSecret, 'SECrealDingSecret')
  assert.match(restored.stages[0].nodes[1].params.headers, /Authorization: Bearer real-token/)
})

test('Runner 保存禁止覆盖已有主机指纹和跳板机指纹', () => {
  const store = memoryStore()
  ensureSchema(store)
  const base = {
    name: 'runner-fp',
    host: '10.0.0.9',
    port: 22,
    username: 'root',
    authType: 'key',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\naaa',
    workdir: '/tmp/agh-runner',
  }
  const jumpBase = {
    host: '10.0.0.1',
    port: 22,
    username: 'jump',
    authType: 'key',
    privateKey: base.privateKey,
  }
  const runner = saveRunner(store, {
    ...base,
    fingerprint: `SHA256:${'a'.repeat(43)}=`,
    jump: { ...jumpBase, fingerprint: `SHA256:${'c'.repeat(43)}=` },
  })
  assert.throws(
    () => saveRunner(store, { ...base, id: runner.id, fingerprint: `SHA256:${'b'.repeat(43)}=` }),
    /不得覆盖已保存的主机指纹/,
  )
  assert.throws(
    () =>
      saveRunner(store, {
        ...base,
        id: runner.id,
        jump: { ...jumpBase, fingerprint: `SHA256:${'d'.repeat(43)}=` },
      }),
    /跳板机主机指纹/,
  )
})

test('部署记录写入清理 undefined，旧版 workflow-settings 环境可迁移', () => {
  const store = memoryStore()
  ensureSchema(store)
  const now = new Date().toISOString()
  writeDeployment(store, 'node:p:1', {
    deploymentId: 'd1',
    environmentId: 'node:p:1',
    container: 'c1',
    state: 'running',
    deployedAt: now,
    environmentName: undefined,
    stoppedAt: undefined,
  })
  const record = readDeployment(store, 'node:p:1')
  assert.equal(Object.values(record).some((value) => value === undefined), false)

  const target = memoryStore()
  ensureSchema(target)
  const legacy = memoryStore()
  legacy.set('workflow-settings', {
    environments: [
      { id: 'prod', name: '生产', host: 'local', bind: '0.0.0.0', port: 80, containerPort: 8080, url: '', healthPath: '/health' },
    ],
  })
  importLegacyResources(target, legacy)
  assert.ok(readEnvironments(target).some((env) => env.id === 'prod'))
  assert.equal(target.get('pl.legacyImported'), true)
})
