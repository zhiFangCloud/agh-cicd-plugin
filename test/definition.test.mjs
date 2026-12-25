import assert from 'node:assert/strict'
import test from 'node:test'
import { NODE_DEFINITIONS, NODE_GROUPS, NODE_TYPES } from '../src/node-catalog.mjs'
import { compilePipeline, normalizePipeline } from '../src/pipeline-definition.mjs'
import { PIPELINE_SERVICES } from '../src/pipeline-contract.mjs'

const resources = {
  runners: [{ id: 'r1', name: 'runner-1' }],
  environments: [{ id: 'local', name: '本地' }],
}

function sample(overrides = {}) {
  return {
    name: 'demo',
    variables: [{ name: 'env', value: 'prod' }],
    stages: [
      {
        name: '构建',
        nodes: [
          {
            id: 'build',
            name: '构建镜像',
            type: 'docker',
            params: { mode: 'build', projectDir: process.cwd(), imageName: 'web-app', tag: 'latest' },
          },
          { id: 'lint', name: '检查', type: 'script', params: { script: 'echo ok' } },
        ],
      },
      {
        name: '部署',
        nodes: [
          {
            id: 'approve',
            name: '发布审批',
            type: 'approval',
            params: { message: '确认发布' },
          },
          {
            id: 'release',
            name: '部署',
            type: 'deploy',
            params: { host: 'local', bind: '127.0.0.1', port: 18080, containerPort: 8080, image: '${{ needs.构建镜像.outputs.image }}' },
            when: "vars.env == 'prod'",
          },
        ],
      },
    ],
    ...overrides,
  }
}

test('编译节点与默认阶段依赖：阶段内按顺序执行', () => {
  const result = compilePipeline(sample(), resources)
  assert.deepEqual(result.errors, [])
  assert.equal(result.nodes.length, 4)
  assert.deepEqual(result.nodes.find((node) => node.id === 'build').dependsOn, [])
  assert.deepEqual(result.nodes.find((node) => node.id === 'lint').dependsOn, ['build'])
  const approve = result.nodes.find((node) => node.id === 'approve')
  assert.deepEqual(approve.dependsOn.sort(), ['build', 'lint'])
  const release = result.nodes.find((node) => node.id === 'release')
  assert.deepEqual(release.dependsOn, ['approve'])
})

test('dependsOn 显式覆盖默认阶段依赖', () => {
  const pipeline = sample()
  pipeline.stages[1].nodes[1].dependsOn = ['approve']
  const result = compilePipeline(pipeline, resources)
  assert.deepEqual(result.errors, [])
  const approve = result.nodes.find((node) => node.id === 'approve')
  assert.deepEqual(approve.dependsOn.sort(), ['build', 'lint'])
  const release = result.nodes.find((node) => node.id === 'release')
  assert.deepEqual(release.dependsOn, ['approve'])
})

test('校验缺失机器、环境、表达式与环依赖', () => {
  const runnerMissing = sample()
  runnerMissing.stages[0].nodes.push({
    id: 'remote',
    name: '远端执行',
    type: 'runner',
    params: { runnerId: 'ghost', script: 'uname -a' },
  })
  assert.ok(compilePipeline(runnerMissing, resources).errors.some((e) => e.message.includes('Runner')))

  const hostMissing = sample()
  hostMissing.stages[1].nodes[1].params.host = 'ghost'
  assert.ok(compilePipeline(hostMissing, resources).errors.some((e) => e.message.includes('Runner')))

  const badDeployPort = sample()
  badDeployPort.stages[1].nodes[1].params.port = 70000
  assert.ok(compilePipeline(badDeployPort, resources).errors.some((e) => e.message.includes('对外端口')))

  const badExpr = sample()
  badExpr.stages[1].nodes[1].when = 'vars.env =='
  assert.ok(compilePipeline(badExpr, resources).errors.some((e) => e.message.includes('条件表达式无效')))

  const badTemplate = sample()
  badTemplate.stages[1].nodes[1].params.image = '${{ vars.env == }}'
  assert.ok(compilePipeline(badTemplate, resources).errors.some((e) => e.message.includes('无效的 ${{ }}')))

  const cycle = sample()
  cycle.stages[0].nodes[0].dependsOn = ['lint']
  cycle.stages[0].nodes[1].dependsOn = ['build']
  const cycleResult = compilePipeline(cycle, resources)
  assert.ok(cycleResult.errors.some((e) => e.message.includes('存在环')))
})

test('校验节点类型与参数，自动补全默认值', () => {
  assert.deepEqual(
    NODE_TYPES.sort(),
    [
      'approval',
      'cos',
      'deploy',
      'dingtalk',
      'docker',
      'feishu',
      'file_read',
      'file_write',
      'http',
      'runner',
      'script',
      'wecom',
    ].sort(),
  )

  const duplicate = sample()
  duplicate.stages[0].nodes[1].name = '构建镜像'
  assert.ok(compilePipeline(duplicate, resources).errors.some((e) => e.message.includes('重复')))

  const badDocker = sample()
  badDocker.stages[0].nodes[0].params.imageName = 'Bad Name'
  assert.ok(compilePipeline(badDocker, resources).errors.some((e) => e.message.includes('镜像名称')))

  const badPush = sample()
  badPush.stages[0].nodes[0].params.mode = 'push'
  badPush.stages[0].nodes[0].params.targetImage = 'not a ref!!'
  assert.ok(compilePipeline(badPush, resources).errors.some((e) => e.message.includes('目标镜像')))

  const unknown = sample()
  unknown.stages[0].nodes[1].type = 'magic'
  assert.ok(compilePipeline(unknown, resources).errors.some((e) => e.message.includes('不支持的节点类型')))

  const normalized = normalizePipeline({
    name: ' x ',
    stages: [{ name: 's', nodes: [{ name: 'n', type: 'script', params: { script: 'echo 1' } }] }],
  })
  assert.equal(normalized.name, 'x')
  assert.equal(normalized.source.kind, 'none')
  assert.equal(normalized.maxParallelNodes, 4)
  assert.equal(normalized.stages[0].nodes[0].timeoutSeconds, 1200)
  assert.equal(normalized.stages[0].nodes[0].retry.maxAttempts, 1)
  assert.match(normalized.stages[0].nodes[0].id, /^node_[a-f0-9]{12}$/)
})

test('校验 HTTP 请求与飞书机器人节点参数', () => {
  const valid = sample()
  valid.stages[0].nodes.push(
    {
      id: 'notify-http',
      name: '回调接口',
      type: 'http',
      params: {
        method: 'POST',
        url: 'https://example.com/hooks/${{ vars.env }}',
        headers: 'Content-Type: application/json\nAuthorization: Bearer ${{ vars.env }}',
        body: '{"env":"${{ vars.env }}"}',
      },
    },
    {
      id: 'notify-feishu',
      name: '飞书通知',
      type: 'feishu',
      params: {
        webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
        msgType: 'post',
        title: '流水线通知',
        message: '发布 ${{ vars.env }} 完成',
        signSecret: '${{ vars.env }}',
      },
    },
  )
  const compiled = compilePipeline(valid, resources)
  assert.deepEqual(compiled.errors, [])
  assert.equal(compiled.nodes.length, 6)

  const badHttp = sample()
  badHttp.stages[0].nodes[0] = {
    id: 'http',
    name: 'HTTP',
    type: 'http',
    params: { method: 'TRACE', url: 'ftp://example.com/a', headers: 'BadHeader', body: '${{ vars.env == }}' },
  }
  const httpErrors = compilePipeline(badHttp, resources).errors.map((item) => item.message)
  assert.ok(httpErrors.some((message) => message.includes('不支持的请求方法')))
  assert.ok(httpErrors.some((message) => message.includes('请求地址必须是有效的 HTTP')))
  assert.ok(httpErrors.some((message) => message.includes('请求头第 1 行格式应为 Key: Value')))
  assert.ok(httpErrors.some((message) => message.includes('无效的 ${{ }}')))

  const missingHttp = sample()
  missingHttp.stages[0].nodes[0] = { id: 'http', name: 'HTTP', type: 'http', params: { url: '' } }
  assert.ok(compilePipeline(missingHttp, resources).errors.some((item) => item.path === 'stages[0].nodes[0].params.url'))

  const badFeishu = sample()
  badFeishu.stages[0].nodes[0] = {
    id: 'feishu',
    name: '飞书',
    type: 'feishu',
    params: { webhook: 'not-a-url', msgType: 'card', message: '', signSecret: 'line1\nline2' },
  }
  const feishuErrors = compilePipeline(badFeishu, resources).errors.map((item) => item.message)
  assert.ok(feishuErrors.some((message) => message.includes('Webhook 地址必须是有效的 HTTP')))
  assert.ok(feishuErrors.some((message) => message.includes('消息类型必须是 text 或 post')))
  assert.ok(feishuErrors.some((message) => message.includes('请填写消息内容')))
  assert.ok(feishuErrors.some((message) => message.includes('签名密钥不能包含换行符')))

  const validExtra = sample()
  validExtra.stages[0].nodes.push(
    {
      id: 'fw',
      name: '写构建信息',
      type: 'file_write',
      params: { filePath: 'dist/info.json', content: '{"env":"${{ vars.env }}"}', projectDir: '.' },
    },
    {
      id: 'fr-local',
      name: '读本地配置',
      type: 'file_read',
      params: { filePath: 'config/local.json', sourceType: 'local', sourcePath: '/opt/shared/app.json' },
    },
    {
      id: 'fr-url',
      name: '读远程配置',
      type: 'file_read',
      params: { filePath: 'config/remote.json', sourceType: 'url', sourceUrl: 'https://example.com/${{ vars.env }}.json' },
    },
    {
      id: 'cos-up',
      name: '上传产物',
      type: 'cos',
      params: {
        action: 'upload',
        region: 'ap-guangzhou',
        bucket: 'demo-1250000000',
        secretId: '${{ vars.env }}',
        secretKey: '${{ vars.env }}',
        objectKey: 'releases/app.tar.gz',
        localPath: 'dist/app.tar.gz',
      },
    },
    {
      id: 'notify-wecom',
      name: '企微通知',
      type: 'wecom',
      params: {
        webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo',
        msgType: 'markdown',
        message: '发布 **${{ vars.env }}** 成功',
      },
    },
    {
      id: 'notify-dingtalk',
      name: '钉钉通知',
      type: 'dingtalk',
      params: {
        webhook: 'https://oapi.dingtalk.com/robot/send?access_token=demo',
        msgType: 'markdown',
        title: '发布通知',
        message: '发布 ${{ vars.env }} 成功',
        signSecret: 'SECdemo',
      },
    },
  )
  assert.deepEqual(compilePipeline(validExtra, resources).errors, [])

  const badExtra = sample()
  badExtra.stages[0].nodes = [
    { id: 'bad-fw', name: '越界写', type: 'file_write', params: { filePath: '../escape.txt', content: 'x' } },
    { id: 'bad-fr', name: '缺源读', type: 'file_read', params: { filePath: 'a.txt', sourceType: 'local', sourcePath: '' } },
    {
      id: 'bad-cos',
      name: '错COS',
      type: 'cos',
      params: {
        action: 'sync',
        region: 'BAD_REGION',
        bucket: 'BAD_BUCKET',
        secretId: '',
        secretKey: '',
        objectKey: 'a/../b',
        localPath: '../x',
      },
    },
    { id: 'bad-wecom', name: '错企微', type: 'wecom', params: { webhook: 'ftp://bad', msgType: 'card', message: '' } },
    { id: 'bad-ding', name: '错钉钉', type: 'dingtalk', params: { webhook: 'not-url', msgType: 'post', message: '' } },
  ]
  const extraErrors = compilePipeline(badExtra, resources).errors
  assert.ok(extraErrors.some((e) => e.path.endsWith('bad-fw') === false && e.path.includes('nodes[0].params.filePath')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[1].params.sourcePath')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.action')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.region')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.bucket')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.secretId')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.secretKey')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.objectKey')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[2].params.localPath')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[3].params.webhook')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[3].params.msgType')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[4].params.webhook')))
  assert.ok(extraErrors.some((e) => e.path.includes('nodes[4].params.msgType')))
})

test('Runner 工作目录支持相对路径与 Linux 绝对路径', () => {
  const pipeline = sample()
  const node = {
    id: 'remote',
    name: '远端执行',
    type: 'runner',
    params: { runnerId: 'r1', script: 'uname -a' },
  }
  pipeline.stages[0].nodes.push(node)
  assert.deepEqual(compilePipeline(pipeline, resources).errors, [])
  node.params.workdir = 'scripts'
  assert.deepEqual(compilePipeline(pipeline, resources).errors, [])
  node.params.workdir = '/opt/app'
  assert.deepEqual(compilePipeline(pipeline, resources).errors, [])
  node.params.workdir = '../escape'
  assert.ok(compilePipeline(pipeline, resources).errors.some((e) => e.path.endsWith('params.workdir')))
})

test('节点能力分组覆盖全部内置节点且顺序固定', () => {
  assert.deepEqual(
    NODE_GROUPS.map((group) => group.label),
    ['命令', '文件操作', '发布部署', '流程控制', '其它', '消息通知'],
  )
  const grouped = NODE_GROUPS.flatMap((group) => group.types)
  assert.deepEqual([...grouped].sort(), [...NODE_TYPES].sort())
  assert.equal(new Set(grouped).size, grouped.length)
  for (const group of NODE_GROUPS) {
    assert.ok(group.icon, `${group.label} 缺少分组图标`)
    assert.ok(group.types.length > 0, `${group.label} 分组为空`)
  }
})

test('节点字段的 placeholder 与默认值一致', () => {
  for (const [type, definition] of Object.entries(NODE_DEFINITIONS)) {
    for (const field of definition.fields) {
      if (!Object.hasOwn(field, 'placeholder')) continue
      assert.equal(
        String(definition.defaults[field.key] ?? ''),
        field.placeholder,
        `${type}.${field.key} 默认值应与 placeholder 一致`,
      )
    }
  }
})

test('校验代码来源配置', () => {
  const local = sample({ source: { kind: 'local', directory: 'relative/dir' } })
  assert.ok(compilePipeline(local, resources).errors.some((e) => e.path === 'source.directory'))
  const github = sample({ source: { kind: 'github', repository: 'git@github.com:a/b.git', ref: 'main' } })
  assert.ok(compilePipeline(github, resources).errors.some((e) => e.path === 'source.repository'))
  const ok = sample({ source: { kind: 'github', repository: 'https://github.com/org/repo', ref: 'main' } })
  assert.deepEqual(compilePipeline(ok, resources).errors, [])
})

test('effect 服务必须声明 requiresApproval always', () => {
  const effects = PIPELINE_SERVICES.filter((item) => item.kind === 'effect')
  assert.ok(effects.length > 0)
  for (const item of effects) assert.equal(item.effectPolicy.requiresApproval, 'always', item.name)
})

test('校验工作流通知提醒渠道引用与自定义模板规则', () => {
  const notifyResources = {
    ...resources,
    notificationChannels: [
      { id: 'ch_wecom', name: '研发企微群', type: 'wecom' },
      { id: 'ch_ding', name: '值班钉钉群', type: 'dingtalk' },
      { id: 'ch_feishu', name: '发布飞书群', type: 'feishu' },
      { id: 'ch_hook', name: '运维回调', type: 'webhook' },
    ],
  }
  const valid = sample({
    notifications: {
      events: {
        started: {
          enabled: true,
          channelIds: ['ch_wecom'],
          title: '【启动】{{pipelineName}}',
          template: '环境 {{vars.env}} 已启动 (#{{shortRunId}})',
        },
        running: { enabled: true, channelIds: ['ch_wecom', 'ch_feishu'] },
        succeeded: { enabled: true, channelIds: ['ch_wecom', 'ch_hook'] },
        failed: {
          enabled: true,
          channelIds: ['ch_ding', 'ch_hook'],
          title: '【告警】{{pipelineName}} 失败',
          template: '原因：{{error}}，耗时 {{duration}}',
        },
      },
    },
  })
  const compiled = compilePipeline(valid, notifyResources)
  assert.deepEqual(compiled.errors, [])
  assert.equal(compiled.pipeline.notifications.events.started.title, '【启动】{{pipelineName}}')

  const invalid = sample({
    notifications: {
      events: {
        started: { enabled: true, channelIds: [], title: 'a\nb' },
        failed: { enabled: true, channelIds: ['missing'], template: 'x'.repeat(9000) },
      },
    },
  })
  const errs = compilePipeline(invalid, notifyResources).errors
  assert.ok(errs.some((e) => e.path === 'notifications.events.started.channelIds'))
  assert.ok(errs.some((e) => e.path === 'notifications.events.started.title'))
  assert.ok(errs.some((e) => e.path === 'notifications.events.failed.channelIds'))
  assert.ok(errs.some((e) => e.path === 'notifications.events.failed.template'))
})
