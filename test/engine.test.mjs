import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startPipelineRuntime } from '../src/pipeline-engine.mjs'
import { ensureSchema, saveNotificationChannel, savePipeline, SECRET_MASK, storeKeys } from '../src/pipeline-store.mjs'

function memoryStore() {
  const map = new Map()
  return {
    map,
    get: (key) => map.get(key),
    set: (key, value) => map.set(key, value),
    delete: (key) => map.delete(key),
  }
}

function createRuntime(ioOverrides = {}) {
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
    {
      localCommand: undefined,
      resolveDockerBinary: async () => {
        throw new Error('本测试未启用 Docker')
      },
      lookupHost: async () => [{ address: '93.184.216.34', family: 4 }],
      ...ioOverrides,
    },
  )
  return { store, runtime, controller, shutdown: () => shutdown?.() }
}

// 用公网测试域名触发真实 SSRF 校验，再把请求转发到本机测试服务器。
function testFetch(serverUrl) {
  return (url, init) =>
    globalThis.fetch(
      String(url)
        .replace('http://api.example.test', serverUrl)
        .replace('https://open.feishu.cn', serverUrl)
        .replace('https://qyapi.weixin.qq.com', serverUrl)
        .replace('https://oapi.dingtalk.com', serverUrl)
        .replace('https://demo-1250000000.cos.ap-guangzhou.myqcloud.com', serverUrl),
      init,
    )
}

async function waitFor(check, label = '条件', timeoutMs = 8000) {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`)
    await delay(30)
  }
}

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'unknown'])
const waitRun = (store, runId) =>
  waitFor(() => {
    const run = store.get(storeKeys.run(runId))
    return run && terminal.has(run.state) ? run : null
  }, `运行 ${runId} 结束`)

function basePipeline(nodes, extra = {}) {
  return {
    name: `test-${Math.random().toString(36).slice(2, 8)}`,
    stages: [{ name: '主流程', nodes }],
    ...extra,
  }
}

test('阶段内按顺序执行脚本节点并注入变量', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(store, {
    name: 'parallel-script',
    variables: [{ name: 'greeting', value: 'hello' }],
    stages: [
      {
        name: '阶段一',
        nodes: [
          { id: 'a', name: 'A', type: 'script', params: { script: 'echo ${{ vars.greeting }}-A' } },
          { id: 'b', name: 'B', type: 'script', params: { script: 'echo ${{ vars.greeting }}-B' } },
        ],
      },
      {
        name: '阶段二',
        nodes: [{ id: 'c', name: 'C', type: 'script', params: { script: 'echo final' }, dependsOn: ['a', 'b'] }],
      },
    ],
  })
  const { runId } = runtime.start(pipeline.id, { greeting: 'hi' })
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  assert.equal(run.nodes.find((node) => node.id === 'a').log.includes('hi-A'), true)
  assert.equal(run.nodes.find((node) => node.id === 'c').state, 'succeeded')
  const first = run.nodes.find((node) => node.id === 'a')
  const second = run.nodes.find((node) => node.id === 'b')
  assert.ok(Date.parse(second.startedAt) >= Date.parse(first.finishedAt), '同阶段后一节点应等待前一节点结束')
  assert.ok(Date.parse(run.nodes.find((node) => node.id === 'c').startedAt) >= Date.parse(second.finishedAt))
})

test('条件跳过节点并继续下游', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline(
      [
        { id: 'skip', name: '跳过', type: 'script', when: "vars.env == 'prod'", params: { script: 'echo skipped' } },
        { id: 'next', name: '继续', type: 'script', dependsOn: ['skip'], params: { script: 'echo next' } },
      ],
      { variables: [{ name: 'env', value: 'dev' }] },
    ),
  )
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  assert.equal(run.nodes.find((node) => node.id === 'skip').state, 'skipped')
  assert.equal(run.nodes.find((node) => node.id === 'skip').skipReason, 'condition')
  assert.equal(run.nodes.find((node) => node.id === 'next').state, 'succeeded')
})

test('失败节点阻断下游并支持重试', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([
      {
        id: 'fail',
        name: '失败节点',
        type: 'script',
        retry: { maxAttempts: 2, intervalSeconds: 0 },
        params: { script: 'exit 1' },
      },
      { id: 'after', name: '下游', type: 'script', dependsOn: ['fail'], params: { script: 'echo never' } },
    ]),
  )
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'failed')
  const failed = run.nodes.find((node) => node.id === 'fail')
  assert.equal(failed.state, 'failed')
  assert.equal(failed.attempts, 2)
  const after = run.nodes.find((node) => node.id === 'after')
  assert.equal(after.state, 'skipped')
  assert.equal(after.skipReason, 'upstream')
})

test('continueOnError 容忍失败并继续下游', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([
      { id: 'soft', name: '容忍失败', type: 'script', continueOnError: true, params: { script: 'exit 3' } },
      { id: 'after', name: '下游', type: 'script', dependsOn: ['soft'], params: { script: 'echo ok' } },
    ]),
  )
  const { runId } = runtime.start(pipeline.id)
  const run = await waitRun(store, runId)
  const soft = run.nodes.find((node) => node.id === 'soft')
  assert.equal(soft.state, 'failed')
  assert.equal(soft.tolerated, true)
  assert.equal(run.nodes.find((node) => node.id === 'after').state, 'succeeded')
  assert.equal(run.state, 'succeeded')
})

test('审批节点暂停运行并支持批准与拒绝', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([
      { id: 'gate', name: '发布审批', type: 'approval', params: { message: '确认发布', timeoutSeconds: 0 } },
      { id: 'deploy', name: '后续', type: 'script', dependsOn: ['gate'], params: { script: 'echo released' } },
    ]),
  )
  const { runId } = runtime.start(pipeline.id)
  const waiting = await waitFor(() => {
    const run = store.get(storeKeys.run(runId))
    return run?.state === 'waiting_approval' ? run : null
  }, '等待审批')
  const approvalId = waiting.approvals[0].id
  assert.equal(runtime.approve(runId, approvalId, 'approve').ok, true)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'succeeded')
  assert.equal(run.approvals[0].status, 'approved')

  const second = runtime.start(pipeline.id)
  const waiting2 = await waitFor(() => {
    const current = store.get(storeKeys.run(second.runId))
    return current?.state === 'waiting_approval' ? current : null
  }, '等待第二次审批')
  assert.equal(runtime.approve(second.runId, waiting2.approvals[0].id, 'reject', '不发布').ok, true)
  const rejectedRun = await waitRun(store, second.runId)
  assert.equal(rejectedRun.state, 'failed')
  assert.match(rejectedRun.nodes.find((node) => node.id === 'gate').error, /审批被拒绝/)
  assert.equal(rejectedRun.nodes.find((node) => node.id === 'deploy').state, 'skipped')
})

test('取消运行会中止正在执行的节点', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([
      { id: 'slow', name: '慢任务', type: 'script', params: { script: 'node -e "setTimeout(()=>{}, 5000)"' } },
      { id: 'next', name: '后续', type: 'script', dependsOn: ['slow'], params: { script: 'echo never' } },
    ]),
  )
  const { runId } = runtime.start(pipeline.id)
  await waitFor(() => {
    const run = store.get(storeKeys.run(runId))
    return run?.nodes.find((node) => node.id === 'slow')?.state === 'running' ? run : null
  }, '节点开始运行')
  assert.equal(runtime.cancel(runId).ok, true)
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'cancelled')
  assert.equal(run.nodes.find((node) => node.id === 'slow').state, 'cancelled')
  assert.equal(run.nodes.find((node) => node.id === 'next').state, 'skipped')
})

test('拒绝未定义变量与保存错误的流水线', () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([{ id: 'a', name: 'A', type: 'script', params: { script: 'echo a' } }], {
      variables: [{ name: 'known', value: '1' }],
    }),
  )
  assert.throws(() => runtime.start(pipeline.id, { unknown: 'x' }), /未定义的变量/)
  assert.throws(() => savePipeline(store, { name: 'bad', stages: [] }), /至少需要定义一个阶段/)
})

async function withServer(handler) {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    try {
      handler(req, res, body)
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(String(error))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('http 节点发送请求、引用变量并脱敏响应内容', async () => {
  const requests = []
  const server = await withServer((req, res, body) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ echo: body, auth: req.headers.authorization, path: req.url }))
  })
  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(store, {
      name: 'http-flow',
      variables: [
        { name: 'env', value: 'prod' },
        { name: 'token', value: 'super-secret-token', secret: true },
      ],
      stages: [
        {
          name: '调用',
          nodes: [
            {
              id: 'call',
              name: '调用接口',
              type: 'http',
              params: {
                method: 'POST',
                url: `http://api.example.test/deploy?env=\${{ vars.env }}`,
                headers: 'Content-Type: application/json\nAuthorization: Bearer ${{ vars.token }}',
                body: '{"env":"${{ vars.env }}"}',
              },
            },
          ],
        },
      ],
    })
    const { runId } = runtime.start(pipeline.id)
    const run = await waitRun(store, runId)
    assert.equal(run.state, 'succeeded')
    const call = run.nodes.find((node) => node.id === 'call')
    assert.equal(call.outputs.status, 200)
    assert.match(call.outputs.body, /deploy\?env=prod/)
    assert.equal(call.outputs.body.includes('super-secret-token'), false)
    assert.equal(call.outputs.body.includes('***'), true)
    assert.equal(call.log.includes('super-secret-token'), false)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].method, 'POST')
    assert.equal(requests[0].url, '/deploy?env=prod')
    assert.equal(requests[0].headers.authorization, 'Bearer super-secret-token')
    assert.equal(requests[0].body, '{"env":"prod"}')
  } finally {
    await server.close()
  }
})

test('http 节点非 2xx 失败并阻断下游', async () => {
  const server = await withServer((_req, res) => {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('upstream down')
  })
  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(
      store,
      basePipeline([
        { id: 'bad', name: '失败请求', type: 'http', params: { method: 'GET', url: 'http://api.example.test/fail' } },
        { id: 'after', name: '下游', type: 'script', dependsOn: ['bad'], params: { script: 'echo never' } },
      ]),
    )
    const { runId } = runtime.start(pipeline.id)
    const run = await waitRun(store, runId)
    assert.equal(run.state, 'failed')
    const bad = run.nodes.find((node) => node.id === 'bad')
    assert.equal(bad.state, 'failed')
    assert.match(bad.error, /状态码 502/)
    assert.match(bad.error, /upstream down/)
    assert.equal(run.nodes.find((node) => node.id === 'after').state, 'skipped')
  } finally {
    await server.close()
  }
})

test('feishu 节点发送富文本消息并支持签名校验', async () => {
  const received = []
  const server = await withServer((req, res, body) => {
    const payload = JSON.parse(body)
    received.push({ url: req.url, payload })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/fail') {
      res.end(JSON.stringify({ code: 19001, msg: 'sign match fail' }))
      return
    }
    const expected = payload.timestamp
      ? createHmac('sha256', `${payload.timestamp}\nsecret-value`).update('').digest('base64')
      : undefined
    res.end(
      JSON.stringify(
        payload.sign && payload.sign === expected ? { code: 0, msg: 'success' } : { code: 19001, msg: 'sign match fail' },
      ),
    )
  })
  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(store, {
      name: 'feishu-flow',
      variables: [
        { name: 'env', value: 'prod' },
        { name: 'hookSecret', value: 'secret-value', secret: true },
      ],
      stages: [
        {
          name: '通知',
          nodes: [
            {
              id: 'notify',
              name: '飞书通知',
              type: 'feishu',
              params: {
                webhook: 'https://open.feishu.cn/hook',
                msgType: 'post',
                title: '发布通知',
                message: '流水线 ${{ vars.env }} 完成',
                signSecret: '${{ vars.hookSecret }}',
              },
            },
          ],
        },
      ],
    })
    const { runId } = runtime.start(pipeline.id)
    const run = await waitRun(store, runId)
    assert.equal(run.state, 'succeeded')
    const notify = run.nodes.find((node) => node.id === 'notify')
    assert.equal(notify.outputs.ok, true)
    assert.equal(received.length, 1)
    const payload = received[0].payload
    assert.equal(payload.msg_type, 'post')
    assert.equal(payload.content.post.zh_cn.title, '发布通知')
    assert.equal(payload.content.post.zh_cn.content[0][0].text, '流水线 prod 完成')
    assert.ok(payload.timestamp)
    assert.ok(payload.sign)
    assert.equal(JSON.stringify(payload).includes('secret-value'), false)
    // 运行快照里的节点参数与变量同样不能明文保留敏感值。
    assert.equal(notify.params.webhook, SECRET_MASK)
    assert.equal(notify.params.signSecret, SECRET_MASK)
    assert.equal(run.variables.find((item) => item.name === 'hookSecret').value, '***')
    assert.equal(JSON.stringify(run).includes('secret-value'), false)

    const failing = savePipeline(
      store,
      basePipeline([
        {
          id: 'bad',
          name: '失败通知',
          type: 'feishu',
          params: { webhook: 'https://open.feishu.cn/fail', msgType: 'text', message: 'hello' },
        },
      ]),
    )
    const second = runtime.start(failing.id)
    const failedRun = await waitRun(store, second.runId)
    assert.equal(failedRun.state, 'failed')
    const bad = failedRun.nodes.find((node) => node.id === 'bad')
    assert.match(bad.error, /code=19001/)
    assert.match(bad.error, /sign match fail/)
  } finally {
    await server.close()
  }
})

test('插件关闭时中断的运行标记为 unknown', async () => {
  const { store, runtime, controller, shutdown } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([{ id: 'slow', name: '慢任务', type: 'script', params: { script: 'node -e "setTimeout(()=>{}, 5000)"' } }]),
  )
  const { runId } = runtime.start(pipeline.id)
  await waitFor(() => {
    const run = store.get(storeKeys.run(runId))
    return run?.nodes.find((node) => node.id === 'slow')?.state === 'running'
  }, '节点开始运行')
  const controllerAbort = new Promise((resolve) => controller.signal.addEventListener('abort', resolve, { once: true }))
  // 模拟宿主关闭：信号中止后运行应进入 unknown
  controller.abort()
  await controllerAbort
  const run = await waitRun(store, runId)
  assert.equal(run.state, 'unknown')
  assert.match(run.error, /插件重启前未确认运行结果/)
  void shutdown
})

test('运行时 data 接口与引擎共用同一存储（Agent 工具读写一致性）', async () => {
  const { store, runtime } = createRuntime()
  const saved = runtime.data.savePipeline({
    name: 'data-api',
    stages: [{ name: '主流程', nodes: [{ id: 'n1', name: 'N1', type: 'script', params: { script: 'echo ok' } }] }],
  })
  assert.equal(runtime.data.getPipeline(saved.id).name, 'data-api')
  assert.ok(runtime.data.listPipelines().some((item) => item.id === saved.id))
  const started = runtime.start(saved.id, {})
  const run = await waitRun(store, started.runId)
  assert.equal(run.state, 'succeeded')
  assert.equal(runtime.data.listRunIds()[0], started.runId)
  assert.equal(runtime.data.readRun(started.runId).state, 'succeeded')
  runtime.data.deletePipeline(saved.id)
  assert.equal(runtime.data.getPipeline(saved.id), null)
  assert.deepEqual(runtime.data.readRunners(), [])
  assert.ok(Array.isArray(runtime.data.readEnvironments()))
})


test('http 节点拒绝内网地址与自动跟随重定向', async () => {
  const { store, runtime } = createRuntime()
  const blocked = savePipeline(
    store,
    basePipeline([{ id: 'ssrf', name: '内网请求', type: 'http', params: { method: 'GET', url: 'http://127.0.0.1:4177/health' } }]),
  )
  const blockedRun = await waitRun(store, runtime.start(blocked.id).runId)
  assert.equal(blockedRun.state, 'failed')
  assert.match(blockedRun.nodes[0].error, /不能指向本机、内网或保留地址/)

  const server = await withServer((_req, res) => {
    res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' })
    res.end()
  })
  try {
    const { store: redirectStore, runtime: redirectRuntime } = createRuntime({ fetch: testFetch(server.url) })
    const redirect = savePipeline(
      redirectStore,
      basePipeline([{ id: 'redir', name: '重定向请求', type: 'http', params: { method: 'GET', url: 'http://api.example.test/start' } }]),
    )
    const redirectRun = await waitRun(redirectStore, redirectRuntime.start(redirect.id).runId)
    assert.equal(redirectRun.state, 'failed')
    assert.match(redirectRun.nodes[0].error, /重定向（302）/)
  } finally {
    await server.close()
  }
})

test('script 节点工作目录限制在工作区或代码来源目录内', async () => {
  const { store, runtime } = createRuntime()
  const pipeline = savePipeline(
    store,
    basePipeline([{ id: 'escape', name: '越界目录', type: 'script', params: { script: 'echo hi', cwd: '..' } }]),
  )
  const run = await waitRun(store, runtime.start(pipeline.id).runId)
  assert.equal(run.state, 'failed')
  assert.match(run.nodes[0].error, /必须位于运行工作区或本地代码来源目录内/)
})

test('文件操作节点：写文件、读宿主机与网络文件，并拦截越界路径与敏感文件读取', async () => {
  const hostTemp = await mkdtemp(join(tmpdir(), 'cicd-file-node-'))
  const hostInput = join(hostTemp, 'seed.json')
  const protectedEnv = join(hostTemp, '.env.production')
  await writeFile(hostInput, '{"from":"host"}', 'utf8')
  await writeFile(protectedEnv, 'SECRET_KEY=topsecret', 'utf8')

  const server = await withServer((req, res) => {
    if (req.url === '/remote.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('hello-from-remote')
      return
    }
    res.writeHead(404)
    res.end('missing')
  })

  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(store, {
      name: 'file-ops-flow',
      variables: [{ name: 'tag', value: 'v1.2.0' }],
      stages: [
        {
          name: '文件读写',
          nodes: [
            {
              id: 'w1',
              name: '写版本文件',
              type: 'file_write',
              params: { filePath: 'out/meta.txt', content: 'tag=${{ vars.tag }}' },
            },
            {
              id: 'r1',
              name: '读宿主机种子',
              type: 'file_read',
              params: { filePath: 'in/seed.json', sourceType: 'local', sourcePath: hostInput },
            },
            {
              id: 'r2',
              name: '读网络配置',
              type: 'file_read',
              params: { filePath: 'in/remote.txt', sourceType: 'url', sourceUrl: 'http://api.example.test/remote.txt' },
            },
            {
              id: 'w2',
              name: '合并写入',
              type: 'file_write',
              params: {
                filePath: 'out/merged.txt',
                content: '${{ needs.读宿主机种子.outputs.content }}|${{ needs.读网络配置.outputs.content }}',
              },
            },
            {
              id: 'verify-meta',
              name: '回读版本文件',
              type: 'file_read',
              params: {
                filePath: 'verify/meta-copy.txt',
                sourceType: 'local',
                sourcePath: 'out/meta.txt',
              },
            },
            {
              id: 'verify-merged',
              name: '回读合并文件',
              type: 'file_read',
              params: {
                filePath: 'verify/merged-copy.txt',
                sourceType: 'local',
                sourcePath: 'out/merged.txt',
              },
            },
          ],
        },
      ],
    })
    const run = await waitRun(store, runtime.start(pipeline.id).runId)
    assert.equal(run.state, 'succeeded', run.error)
    assert.equal(run.nodes.find((n) => n.id === 'w1').outputs.path, 'out/meta.txt')
    assert.equal(run.nodes.find((n) => n.id === 'r2').outputs.content, 'hello-from-remote')
    assert.equal(run.nodes.find((n) => n.id === 'verify-meta').outputs.content, 'tag=v1.2.0')
    assert.equal(
      run.nodes.find((n) => n.id === 'verify-merged').outputs.content,
      '{"from":"host"}|hello-from-remote',
    )

    // 拒绝读取受保护敏感文件（如 .env*）
    const sensitivePipeline = savePipeline(
      store,
      basePipeline([
        {
          id: 'steal',
          name: '读取敏感文件',
          type: 'file_read',
          params: { filePath: 'dump.txt', sourceType: 'local', sourcePath: protectedEnv },
        },
      ]),
    )
    const blockedSensitive = await waitRun(store, runtime.start(sensitivePipeline.id).runId)
    assert.equal(blockedSensitive.state, 'failed')
    assert.match(blockedSensitive.nodes[0].error, /安全限制/)

    // 拒绝通过指向受保护目录（如 .ssh / .aws / .agh）的父目录符号链接绕过读取
    const protectedSshDir = join(hostTemp, '.ssh')
    await mkdir(protectedSshDir, { recursive: true })
    await writeFile(join(protectedSshDir, 'config'), 'Host internal\n  IdentityFile ~/.ssh/id_ed25519\n', 'utf8')
    const symlinkParent = join(hostTemp, 'safe-parent-link')
    await symlink(protectedSshDir, symlinkParent, 'dir').catch(() =>
      symlink(protectedSshDir, symlinkParent, 'junction'),
    )
    const symlinkParentPipeline = savePipeline(
      store,
      basePipeline([
        {
          id: 'steal-via-parent-symlink',
          name: '父目录软链读取受保护目录',
          type: 'file_read',
          params: {
            filePath: 'dump-ssh-config.txt',
            sourceType: 'local',
            sourcePath: join(symlinkParent, 'config'),
          },
        },
      ]),
    )
    const blockedParentSymlink = await waitRun(store, runtime.start(symlinkParentPipeline.id).runId)
    assert.equal(blockedParentSymlink.state, 'failed')
    assert.match(blockedParentSymlink.nodes[0].error, /安全限制/)

    // 拒绝通过表达式注入 .. 越界写入项目目录外
    const traversalPipeline = savePipeline(store, {
      name: 'file-escape',
      variables: [{ name: 'badPath', value: '../escape.txt' }],
      stages: [
        {
          name: '越界',
          nodes: [
            {
              id: 'esc',
              name: '越界写入',
              type: 'file_write',
              params: { filePath: '${{ vars.badPath }}', content: 'nope' },
            },
          ],
        },
      ],
    })
    const blockedTraversal = await waitRun(store, runtime.start(traversalPipeline.id).runId)
    assert.equal(blockedTraversal.state, 'failed')
    assert.match(blockedTraversal.nodes[0].error, /相对文件路径/)
  } finally {
    await server.close()
    await rm(hostTemp, { recursive: true, force: true })
  }
})

test('COS 操作节点：支持签名上传与下载并脱敏密钥、解析错误响应', async () => {
  const objects = new Map()
  const authHeaders = []
  const server = await withServer((req, res, body) => {
    authHeaders.push({ method: req.method, url: req.url, auth: req.headers.authorization })
    if (req.url === '/forbidden/item.txt') {
      res.writeHead(403, { 'Content-Type': 'application/xml' })
      res.end('<Error><Code>AccessDenied</Code><Message>Access Denied.</Message></Error>')
      return
    }
    if (req.method === 'PUT') {
      objects.set(req.url, body)
      res.writeHead(200, { ETag: '"etag-1"' })
      res.end()
      return
    }
    if (req.method === 'GET' && objects.has(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.end(objects.get(req.url))
      return
    }
    res.writeHead(404, { 'Content-Type': 'application/xml' })
    res.end('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>')
  })

  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(store, {
      name: 'cos-roundtrip',
      stages: [
        {
          name: 'COS 传输',
          nodes: [
            {
              id: 'prep',
              name: '生成产物',
              type: 'file_write',
              params: { filePath: 'dist/artifact.txt', content: 'cos-payload-123' },
            },
            {
              id: 'up',
              name: '上传到COS',
              type: 'cos',
              params: {
                action: 'upload',
                region: 'ap-guangzhou',
                bucket: 'demo-1250000000',
                secretId: 'AKIDTestCosId99999999999',
                secretKey: 'TestCosSecretKey8888888888',
                objectKey: 'releases/v1/artifact.txt',
                localPath: 'dist/artifact.txt',
              },
            },
            {
              id: 'down',
              name: '从COS下载',
              type: 'cos',
              params: {
                action: 'download',
                region: 'ap-guangzhou',
                bucket: 'demo-1250000000',
                secretId: 'AKIDTestCosId99999999999',
                secretKey: 'TestCosSecretKey8888888888',
                objectKey: 'releases/v1/artifact.txt',
                localPath: 'restored/artifact.txt',
              },
            },
            {
              id: 'check',
              name: '校验下载文件',
              type: 'file_read',
              params: {
                filePath: 'verify/artifact-copy.txt',
                sourceType: 'local',
                sourcePath: 'restored/artifact.txt',
              },
            },
          ],
        },
      ],
    })
    const run = await waitRun(store, runtime.start(pipeline.id).runId)
    assert.equal(run.state, 'succeeded', run.error)
    assert.equal(objects.get('/releases/v1/artifact.txt'), 'cos-payload-123')
    assert.equal(authHeaders.length, 2)
    assert.match(authHeaders[0].auth, /^q-sign-algorithm=sha1&q-ak=AKIDTestCosId99999999999&/)
    assert.match(authHeaders[1].auth, /&q-header-list=host&q-url-param-list=&q-signature=[0-9a-f]{40}$/)
    const upNode = run.nodes.find((n) => n.id === 'up')
    assert.equal(upNode.outputs.ok, true)
    assert.equal(upNode.outputs.bytes, 15)
    assert.equal(upNode.params.secretId, SECRET_MASK)
    assert.equal(upNode.params.secretKey, SECRET_MASK)
    assert.equal(JSON.stringify(run).includes('TestCosSecretKey8888888888'), false)
    assert.equal(run.nodes.find((n) => n.id === 'check').outputs.content, 'cos-payload-123')

    const denied = savePipeline(
      store,
      basePipeline([
        {
          id: 'deny',
          name: '无权限下载',
          type: 'cos',
          params: {
            action: 'download',
            region: 'ap-guangzhou',
            bucket: 'demo-1250000000',
            secretId: 'AKIDTestCosId99999999999',
            secretKey: 'TestCosSecretKey8888888888',
            objectKey: 'forbidden/item.txt',
            localPath: 'out.txt',
          },
        },
      ]),
    )
    const deniedRun = await waitRun(store, runtime.start(denied.id).runId)
    assert.equal(deniedRun.state, 'failed')
    assert.match(deniedRun.nodes[0].error, /AccessDenied/)
  } finally {
    await server.close()
  }
})

test('企微机器人与钉钉机器人节点：发送消息、加签校验与官方域名限制', async () => {
  const received = []
  const server = await withServer((req, res, body) => {
    const payload = JSON.parse(body)
    received.push({ url: req.url, payload })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url.startsWith('/cgi-bin/webhook/send')) {
      res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }))
      return
    }
    if (req.url.startsWith('/robot/send')) {
      const parsed = new URL(req.url, 'http://localhost')
      const ts = parsed.searchParams.get('timestamp')
      const sign = parsed.searchParams.get('sign')
      const expected = ts
        ? createHmac('sha256', 'SECdingSecret123').update(`${ts}\nSECdingSecret123`).digest('base64')
        : ''
      if (sign !== expected) {
        res.end(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }))
        return
      }
      res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }))
      return
    }
    res.end(JSON.stringify({ errcode: 40001, errmsg: 'unknown endpoint' }))
  })

  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const pipeline = savePipeline(store, {
      name: 'chatops-bots',
      variables: [{ name: 'env', value: 'staging' }],
      stages: [
        {
          name: '通知',
          nodes: [
            {
              id: 'wc',
              name: '企微通知',
              type: 'wecom',
              params: {
                webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-secret-key',
                msgType: 'markdown',
                message: '环境 **${{ vars.env }}** 构建完成',
              },
            },
            {
              id: 'dt',
              name: '钉钉通知',
              type: 'dingtalk',
              params: {
                webhook: 'https://oapi.dingtalk.com/robot/send?access_token=ding-secret-token',
                msgType: 'markdown',
                title: '构建战报',
                message: '环境 ${{ vars.env }} 已就绪',
                signSecret: 'SECdingSecret123',
              },
            },
          ],
        },
      ],
    })
    const run = await waitRun(store, runtime.start(pipeline.id).runId)
    assert.equal(run.state, 'succeeded', run.error)
    assert.equal(received.length, 2)
    assert.deepEqual(received[0].payload, {
      msgtype: 'markdown',
      markdown: { content: '环境 **staging** 构建完成' },
    })
    assert.deepEqual(received[1].payload, {
      msgtype: 'markdown',
      markdown: { title: '构建战报', text: '环境 staging 已就绪' },
    })
    assert.equal(JSON.stringify(run).includes('wecom-secret-key'), false)
    assert.equal(JSON.stringify(run).includes('ding-secret-token'), false)
    assert.equal(JSON.stringify(run).includes('SECdingSecret123'), false)

    // 拒绝非官方 Webhook 域名
    const spoofed = savePipeline(
      store,
      basePipeline([
        {
          id: 'bad-host',
          name: '伪造域名',
          type: 'wecom',
          params: { webhook: 'https://evil.example.com/hook', msgType: 'text', message: 'hi' },
        },
      ]),
    )
    const spoofedRun = await waitRun(store, runtime.start(spoofed.id).runId)
    assert.equal(spoofedRun.state, 'failed')
    assert.match(spoofedRun.nodes[0].error, /qyapi\.weixin\.qq\.com/)
  } finally {
    await server.close()
  }
})

test('工作流通知提醒：引用插件全局通知渠道、支持自定义消息模板与变量插值且失败不阻断流水线', async () => {
  const deliveries = []
  const server = await withServer((req, res, body) => {
    const payload = JSON.parse(body)
    deliveries.push({ url: req.url, headers: req.headers, payload })
    if (req.url.startsWith('/fail-hook')) {
      res.writeHead(502, { 'Content-Type': 'text/plain' })
      res.end('gateway bad')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ errcode: 0, code: 0, errmsg: 'ok' }))
  })

  try {
    const { store, runtime } = createRuntime({ fetch: testFetch(server.url) })
    const wcChannel = saveNotificationChannel(store, {
      name: '日常企微群',
      type: 'wecom',
      webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=notify-wc-secret',
    })
    const customChannel = saveNotificationChannel(store, {
      name: '运维网关',
      type: 'webhook',
      webhook: 'http://api.example.test/hooks/cicd',
      secretToken: 'notify-header-secret',
    })
    const brokenChannel = saveNotificationChannel(store, {
      name: '异常回调',
      type: 'webhook',
      webhook: 'http://api.example.test/fail-hook',
    })
    const dtChannel = saveNotificationChannel(store, {
      name: '值班钉钉',
      type: 'dingtalk',
      webhook: 'https://oapi.dingtalk.com/robot/send?access_token=notify-dt-secret',
      signSecret: 'SECnotifyDing999',
    })

    const okPipeline = savePipeline(store, {
      name: 'notify-success-flow',
      variables: [
        { name: 'env', value: 'prod-cn' },
        { name: 'apiKey', value: 'TOP_SECRET_999', secret: true },
      ],
      notifications: {
        events: {
          started: {
            enabled: true,
            channelIds: [wcChannel.id],
            title: '【自定义启动】{{pipelineName}} ({{vars.env}})',
            template: '启动环境：{{vars.env}} · 密钥掩码：{{vars.apiKey}} · #{{shortRunId}}',
          },
          running: {
            enabled: true,
            channelIds: [customChannel.id],
            title: '【自定义进度】{{pipelineName}}',
            template: '进展={{detail}} ({{completedNodes}}/{{totalNodes}})',
          },
          succeeded: { enabled: true, channelIds: [wcChannel.id, brokenChannel.id] },
          failed: { enabled: true, channelIds: [customChannel.id] },
        },
      },
      stages: [
        {
          name: '构建',
          nodes: [{ id: 's1', name: '步骤一', type: 'script', params: { script: 'echo step1' } }],
        },
        {
          name: '验证',
          nodes: [{ id: 's2', name: '步骤二', type: 'script', params: { script: 'echo step2' } }],
        },
      ],
    })

    const { runId: okRunId } = runtime.start(okPipeline.id)
    await waitRun(store, okRunId)
    const okRun = await waitFor(() => {
      const current = store.get(storeKeys.run(okRunId))
      return current && runtime.activeRunIds().length === 0 ? current : null
    }, '成功流水线通知投递完成')
    // 即使 brokenChannel 返回 502，也不应导致流水线自身失败
    assert.equal(okRun.state, 'succeeded', okRun.error)
    assert.equal(okRun.notifications.length, 5)
    assert.equal(okRun.notifications.filter((item) => item.event === 'started').length, 1)
    assert.equal(okRun.notifications.filter((item) => item.event === 'running').length, 2)
    assert.equal(okRun.notifications.filter((item) => item.event === 'succeeded').length, 2)
    assert.equal(okRun.notifications.some((item) => item.channelId === brokenChannel.id && item.ok === false), true)
    assert.equal(JSON.stringify(okRun).includes('notify-wc-secret'), false)
    assert.equal(JSON.stringify(okRun).includes('notify-header-secret'), false)
    assert.equal(JSON.stringify(okRun).includes('TOP_SECRET_999'), false)

    const wcStarted = deliveries.find(
      (d) => d.url.startsWith('/cgi-bin/webhook/send') && d.payload.markdown?.content?.includes('【自定义启动】'),
    )
    assert.ok(wcStarted)
    assert.match(wcStarted.payload.markdown.content, /prod-cn/)
    assert.match(wcStarted.payload.markdown.content, /密钥掩码：\*\*\*/)
    assert.equal(wcStarted.payload.markdown.content.includes('TOP_SECRET_999'), false)

    const customRunning = deliveries.find((d) => d.url === '/hooks/cicd' && d.payload.event === 'running')
    assert.ok(customRunning)
    assert.equal(customRunning.headers['x-cicd-token'], 'notify-header-secret')
    assert.equal(customRunning.payload.title, '【自定义进度】notify-success-flow')
    assert.match(customRunning.payload.body, /进入阶段 1\/2「构建」/)

    // 失败流水线仅触发勾选了 failed 的钉钉渠道并渲染自定义失败模板
    deliveries.length = 0
    const failPipeline = savePipeline(store, {
      name: 'notify-fail-flow',
      notifications: {
        events: {
          started: { enabled: false, channelIds: [dtChannel.id] },
          running: { enabled: false, channelIds: [] },
          succeeded: { enabled: false, channelIds: [] },
          failed: {
            enabled: true,
            channelIds: [dtChannel.id],
            title: '【紧急告警】{{pipelineName}} 执行失败',
            template: '故障摘要：{{error}}\n耗时：{{duration}}',
          },
        },
      },
      stages: [
        {
          name: '失败阶段',
          nodes: [{ id: 'boom', name: '故意失败', type: 'script', params: { script: 'exit 1' } }],
        },
      ],
    })
    const { runId: failRunId } = runtime.start(failPipeline.id)
    await waitRun(store, failRunId)
    const failRun = await waitFor(() => {
      const current = store.get(storeKeys.run(failRunId))
      return current && runtime.activeRunIds().length === 0 ? current : null
    }, '失败流水线通知投递完成')
    assert.equal(failRun.state, 'failed')
    assert.equal(deliveries.length, 1)
    assert.equal(deliveries[0].payload.msgtype, 'markdown')
    assert.equal(deliveries[0].payload.markdown.title, '【紧急告警】notify-fail-flow 执行失败')
    assert.match(deliveries[0].payload.markdown.text, /故障摘要：.*故意失败/)
    assert.equal(failRun.notifications.length, 1)
    assert.equal(failRun.notifications[0].event, 'failed')
    assert.equal(failRun.notifications[0].ok, true)
  } finally {
    await server.close()
  }
})
