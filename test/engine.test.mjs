import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startPipelineRuntime } from '../src/pipeline-engine.mjs'
import { ensureSchema, savePipeline, SECRET_MASK, storeKeys } from '../src/pipeline-store.mjs'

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
    globalThis.fetch(String(url).replace('http://api.example.test', serverUrl).replace('https://open.feishu.cn', serverUrl), init)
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
