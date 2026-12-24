import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RUN_GRAPH_NODE_HEIGHT,
  RUN_GRAPH_NODE_WIDTH,
  RUN_GRAPH_STAGE_WIDTH,
  directDependencies,
  layoutRunGraph,
  runGraphEdgeAnimated,
  runGraphEdgeTone,
  runGraphStageState,
  sameStageCurve,
} from '../src/run-graph-layout.mjs'

function node(id, overrides = {}) {
  return { id, name: id, type: 'script', stageIndex: 0, stageName: '主流程', dependsOn: [], state: 'pending', ...overrides }
}

test('同阶段相邻节点上下直线连线，跨阶段仍走左右曲线', () => {
  const nodes = [
    node('a', { state: 'succeeded' }),
    node('b', { dependsOn: ['a'], state: 'running' }),
    node('c', { dependsOn: ['b'], state: 'pending' }),
  ]
  const layout = layoutRunGraph(nodes)
  const [a, b, c] = layout.nodes
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0].name, '主流程')
  assert.equal(layout.stages[0].label, '01')
  assert.equal(layout.stages[0].state, 'running')
  assert.deepEqual(layout.stages[0].counts, { total: 3, succeeded: 1, skipped: 0, active: 1, failed: 0, pending: 1, completed: 1 })
  assert.deepEqual(layout.stages[0].nodeIds, ['a', 'b', 'c'])
  assert.equal(a.x, b.x)
  assert.equal(b.x, c.x)
  assert.ok(a.y < b.y && b.y < c.y)
  const stage = layout.stages[0]
  for (const rect of [a, b, c]) {
    assert.ok(rect.x > stage.x && rect.x + rect.width < stage.x + stage.width)
    assert.ok(rect.y > stage.y && rect.y + rect.height <= stage.y + stage.height)
  }
  assert.ok(layout.start.x < stage.x)
  assert.ok(layout.end.x > stage.x + stage.width)
  assert.ok(layout.width > layout.end.x + layout.end.width)
  assert.ok(layout.height > stage.y + stage.height)
  assert.deepEqual(
    layout.edges.map((edge) => [edge.kind, edge.from, edge.to]),
    [
      ['start', null, 'a'],
      ['node', 'a', 'b'],
      ['node', 'b', 'c'],
      ['end', 'c', null],
    ],
  )
  const ab = layout.edges.find((edge) => edge.id === 'edge:a->b')
  assert.equal(ab.route, 'vertical')
  const centerX = a.x + RUN_GRAPH_NODE_WIDTH / 2
  assert.equal(ab.path, `M ${centerX} ${a.y + RUN_GRAPH_NODE_HEIGHT} L ${centerX} ${b.y}`)
  assert.deepEqual(ab.fromPoint, { x: centerX, y: a.y + RUN_GRAPH_NODE_HEIGHT })
  assert.deepEqual(ab.toPoint, { x: centerX, y: b.y })
  assert.deepEqual(ab.gradient, { x1: centerX, y1: a.y + RUN_GRAPH_NODE_HEIGHT, x2: centerX, y2: b.y })
  assert.equal(ab.tone, 'flow')
  assert.equal(layout.start.tone, 'done')
  assert.equal(layout.end.tone, 'idle')
  const bc = layout.edges.find((edge) => edge.id === 'edge:b->c')
  assert.equal(bc.route, 'vertical')
  assert.equal(bc.tone, 'idle')
  assert.equal(layout.edges.find((edge) => edge.kind === 'start').route, 'horizontal')
  assert.equal(layout.edges.find((edge) => edge.kind === 'start').tone, 'done')
  assert.equal(layout.edges.find((edge) => edge.kind === 'end').route, 'horizontal')
  assert.equal(layout.edges.find((edge) => edge.kind === 'end').tone, 'idle')
})

test('不同阶段从左到右分列，阶段内并行分支同列堆叠且不凭空连线', () => {
  const nodes = [
    node('root', { state: 'succeeded' }),
    node('left', { dependsOn: ['root'], state: 'succeeded', stageIndex: 1, stageName: '并行执行' }),
    node('right', { dependsOn: ['root'], state: 'running', stageIndex: 1, stageName: '并行执行' }),
    node('join', { dependsOn: ['left', 'right'], state: 'pending', stageIndex: 2, stageName: '收尾' }),
  ]
  const layout = layoutRunGraph(nodes)
  const byId = new Map(layout.nodes.map((item) => [item.id, item]))
  const root = byId.get('root')
  const left = byId.get('left')
  const right = byId.get('right')
  const join = byId.get('join')
  assert.deepEqual(
    layout.stages.map((stage) => [stage.label, stage.name, stage.nodeIds.length]),
    [
      ['01', '主流程', 1],
      ['02', '并行执行', 2],
      ['03', '收尾', 1],
    ],
  )
  assert.ok(layout.stages[0].x < layout.stages[1].x && layout.stages[1].x < layout.stages[2].x)
  assert.equal(layout.stages[0].width, RUN_GRAPH_STAGE_WIDTH)
  assert.ok(root.x < left.x)
  assert.equal(left.x, right.x)
  assert.equal(left.height, RUN_GRAPH_NODE_HEIGHT)
  assert.equal(left.width, RUN_GRAPH_NODE_WIDTH)
  assert.ok(right.y - left.y >= RUN_GRAPH_NODE_HEIGHT)
  assert.ok(join.x > left.x)
  const tones = Object.fromEntries(layout.edges.map((edge) => [edge.id, edge.tone]))
  assert.equal(tones['edge:root->left'], 'done')
  assert.equal(tones['edge:root->right'], 'flow')
  assert.equal(tones['edge:left->join'], 'idle')
  assert.equal(tones['edge:right->join'], 'idle')
  assert.equal(tones['end:join'], 'idle')
  assert.equal(layout.edges.filter((edge) => edge.kind === 'end').length, 1)
  // left 与 right 同阶段但无依赖：两者之间不能出现连线。
  assert.equal(layout.edges.some((edge) => edge.from === 'left' && edge.to === 'right'), false)
  assert.equal(layout.edges.some((edge) => edge.from === 'right' && edge.to === 'left'), false)
  // 跨阶段边统一走水平路由。
  for (const edge of layout.edges.filter((item) => item.kind === 'node')) {
    assert.equal(edge.route, 'horizontal')
  }
  assert.equal(layout.stages[1].state, 'running')
  assert.equal(layout.stages[2].state, 'pending')
})

test('同阶段跨行依赖经阶段侧边通道绕行，避开中间节点', () => {
  const layout = layoutRunGraph([
    node('top', { state: 'succeeded' }),
    node('middle', { state: 'succeeded' }),
    node('bottom', { dependsOn: ['top'], state: 'pending' }),
  ])
  const stage = layout.stages[0]
  const [top, middle, bottom] = layout.nodes
  const edge = layout.edges.find((item) => item.id === 'edge:top->bottom')
  assert.equal(edge.route, 'lane')
  assert.ok(edge.path.includes('Q'))
  assert.ok(stage.laneX > middle.x + middle.width, '走线通道必须位于节点右侧之外')
  assert.ok(stage.laneX < stage.x + stage.width, '走线通道必须在阶段框内部')
  assert.ok(edge.path.includes(String(stage.laneX)))
  assert.equal(edge.gradient.x1, top.x + top.width)
  assert.equal(edge.gradient.x2, edge.gradient.x1 + 1)
  assert.deepEqual(edge.fromPoint, { x: top.x + top.width, y: top.y + top.height / 2 })
  assert.deepEqual(edge.toPoint, { x: bottom.x + bottom.width, y: bottom.y + bottom.height / 2 })
  assert.ok(edge.gradient.y2 > edge.gradient.y1)
  assert.equal(edge.tone, 'idle')

  // 反向（下游在上方）同样走侧边通道并保持从上游到下游的方向。
  const upward = sameStageCurve(bottom, top, stage.laneX)
  assert.equal(upward.route, 'lane')
  assert.ok(upward.gradient.y1 > upward.gradient.y2)
  assert.ok(upward.path.startsWith(`M ${bottom.x + bottom.width} `))
})

test('传递冗余依赖不画直连线：默认依赖展开后的“上一阶段全部节点”只保留直接调用边', () => {
  // 真实场景复刻：飞书消息留空默认依赖上一阶段全部节点（Runner + HTTP），而 HTTP 本身依赖 Runner。
  const nodes = [
    node('build', { stageIndex: 0, stageName: '构建', state: 'succeeded' }),
    node('runner', { stageIndex: 1, stageName: '测试部署', dependsOn: ['build'], state: 'succeeded' }),
    node('http', { stageIndex: 1, stageName: '测试部署', dependsOn: ['runner'], state: 'failed' }),
    node('feishu', { stageIndex: 2, stageName: '消息通知', dependsOn: ['runner', 'http'], state: 'succeeded' }),
  ]
  assert.deepEqual(Object.fromEntries(directDependencies(nodes)), {
    build: [],
    runner: ['build'],
    http: ['runner'],
    feishu: ['http'],
  })
  const layout = layoutRunGraph(nodes)
  assert.deepEqual(
    layout.edges.map((edge) => `${edge.kind}:${edge.from ?? '∅'}->${edge.to ?? '∅'}`),
    ['start:∅->build', 'node:build->runner', 'node:runner->http', 'node:http->feishu', 'end:feishu->∅'],
  )
  assert.equal(layout.edges.some((edge) => edge.from === 'runner' && edge.to === 'feishu'), false)
  const tones = Object.fromEntries(layout.edges.map((edge) => [edge.id, edge.tone]))
  assert.equal(tones['edge:runner->http'], 'error')
  // HTTP 失败只影响进入 HTTP 的边；它到已成功的飞书消息节点是成功流转态。
  assert.equal(tones['edge:http->feishu'], 'done')
  assert.equal(tones['end:feishu'], 'done')
  assert.equal(layout.start.tone, 'done')
  assert.equal(layout.end.tone, 'done')
  // 同阶段相邻依赖仍是上下直线。
  assert.equal(layout.edges.find((edge) => edge.id === 'edge:runner->http').route, 'vertical')
})

test('并行分支汇合时各分支直接依赖全部保留', () => {
  const nodes = [
    node('root', { stageIndex: 0, state: 'succeeded' }),
    node('left', { stageIndex: 1, dependsOn: ['root'], state: 'succeeded' }),
    node('right', { stageIndex: 1, dependsOn: ['root'], state: 'succeeded' }),
    node('join', { stageIndex: 2, dependsOn: ['left', 'right'], state: 'pending' }),
  ]
  assert.deepEqual(Object.fromEntries(directDependencies(nodes)), {
    root: [],
    left: ['root'],
    right: ['root'],
    join: ['left', 'right'],
  })
  const ids = layoutRunGraph(nodes).edges.map((edge) => edge.id)
  assert.ok(ids.includes('edge:left->join'))
  assert.ok(ids.includes('edge:right->join'))
  assert.equal(ids.includes('edge:root->join'), false)
})

test('阶段按 stageIndex 排序列，连线携带沿路径方向的渐变坐标', () => {
  const layout = layoutRunGraph([
    node('late', { stageIndex: 2, stageName: '发布', dependsOn: ['early'], state: 'pending' }),
    node('early', { stageIndex: 0, stageName: '构建', state: 'succeeded' }),
    node('mid', { stageIndex: 1, stageName: '测试', dependsOn: ['early'], state: 'running' }),
  ])
  assert.deepEqual(
    layout.stages.map((stage) => stage.name),
    ['构建', '测试', '发布'],
  )
  assert.deepEqual(
    layout.stages.map((stage) => stage.label),
    ['01', '02', '03'],
  )
  const edge = layout.edges.find((item) => item.id === 'edge:early->late')
  assert.ok(edge.path.startsWith('M '))
  assert.equal(edge.route, 'horizontal')
  assert.ok(edge.gradient.x1 < edge.gradient.x2)
  assert.equal(edge.tone, 'idle')
})

test('阶段聚合状态按失败、进行中、待审批、待核对、等待、终态依次归并', () => {
  assert.equal(runGraphStageState([{ state: 'failed' }, { state: 'running' }]), 'failed')
  assert.equal(runGraphStageState([{ state: 'succeeded' }, { state: 'running' }]), 'running')
  assert.equal(runGraphStageState([{ state: 'waiting_approval' }, { state: 'pending' }]), 'waiting_approval')
  assert.equal(runGraphStageState([{ state: 'succeeded' }, { state: 'pending' }]), 'pending')
  assert.equal(runGraphStageState([{ state: 'succeeded' }, { state: 'skipped' }]), 'succeeded')
  assert.equal(runGraphStageState([{ state: 'skipped' }, { state: 'cancelled' }]), 'muted')
  // unknown 与无法识别的状态不得落入成功分支，空阶段也按等待处理。
  assert.equal(runGraphStageState([{ state: 'succeeded' }, { state: 'unknown' }]), 'unknown')
  assert.equal(runGraphStageState([{ state: 'unknown' }, { state: 'failed' }]), 'failed')
  assert.equal(runGraphStageState([{ state: 'something-else' }]), 'unknown')
  assert.equal(runGraphStageState([]), 'pending')
})

test('跳过节点计入阶段完成数与进度口径一致', () => {
  const layout = layoutRunGraph([
    node('ok', { stageIndex: 0, stageName: '构建', state: 'succeeded' }),
    node('skip', { stageIndex: 1, stageName: '发布', state: 'skipped' }),
  ])
  const build = layout.stages.find((stage) => stage.name === '构建')
  const release = layout.stages.find((stage) => stage.name === '发布')
  assert.equal(build.counts.completed, 1)
  assert.equal(build.counts.succeeded + build.counts.skipped, 1)
  assert.equal(release.counts.skipped, 1)
  assert.equal(release.counts.completed, 1)
})

test('连线状态跟随目标节点状态：进入失败为 error，进入成功为 done，上游失败不污染出边', () => {
  // 进入失败节点的边：error（无论来自开始还是上游节点）。
  assert.equal(runGraphEdgeTone({ kind: 'start', targetState: 'failed' }), 'error')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'failed' }), 'error')
  // 失败节点到已成功的下游节点：连线是成功流转态 done，不能继承上游的失败。
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'succeeded' }), 'done')
  // 失败节点的出边不受失败影响：下游运行中/待审批为 flow，仅下游仍等待未开始为 blocked，跳过为 muted，也失败才是 error。
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'running' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'waiting_approval' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'pending' }), 'blocked')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'skipped' }), 'muted')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'failed' }), 'error')
  // 其余既有语义。
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'skipped' }), 'muted')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'cancelled', targetState: 'pending' }), 'muted')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'waiting_approval' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'pending' }), 'idle')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'pending', targetState: 'pending' }), 'idle')
  assert.equal(runGraphEdgeTone({ kind: 'end', sourceState: 'failed' }), 'error')
  assert.equal(runGraphEdgeTone({ kind: 'end', sourceState: 'succeeded' }), 'done')
  assert.equal(runGraphEdgeTone({ kind: 'start', targetState: 'running' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'start', targetState: 'cancelled' }), 'muted')
  assert.equal(runGraphEdgeAnimated('flow'), true)
  // 终态连线的流光与粒子动画关闭，历史运行查看时不再持续消耗资源。
  assert.equal(runGraphEdgeAnimated('done'), false)
  assert.equal(runGraphEdgeAnimated('idle'), false)
  assert.equal(runGraphEdgeAnimated('error'), false)
  assert.equal(runGraphEdgeAnimated('blocked'), false)
  assert.equal(runGraphEdgeAnimated('muted'), false)
})

test('失败节点的出边按下游节点状态显示：成功下游为 done、等待下游为 blocked', () => {
  const layout = layoutRunGraph([
    node('boom', { state: 'failed', stageIndex: 0, stageName: '构建' }),
    node('waits', { dependsOn: ['boom'], state: 'pending', stageIndex: 1, stageName: '部署' }),
    node('skipped', { dependsOn: ['boom'], state: 'skipped', stageIndex: 1, stageName: '部署' }),
    node('ok', { dependsOn: ['boom'], state: 'succeeded', stageIndex: 1, stageName: '部署' }),
    node('next', { dependsOn: ['waits'], state: 'pending', stageIndex: 2, stageName: '发布' }),
    node('dead', { state: 'failed', stageIndex: 2, stageName: '发布' }),
  ])
  const tones = Object.fromEntries(layout.edges.map((edge) => [edge.id, edge.tone]))
  assert.equal(tones['start:boom'], 'error')
  assert.equal(tones['edge:boom->waits'], 'blocked')
  assert.equal(tones['edge:boom->skipped'], 'muted')
  // 失败节点 → 成功下游：按目标节点状态为成功流转态。
  assert.equal(tones['edge:boom->ok'], 'done')
  assert.equal(tones['end:ok'], 'done')
  assert.equal(tones['edge:waits->next'], 'idle')
  // 独立失败节点：开始进入它与它到结束胶囊的边都保持 error。
  assert.equal(tones['start:dead'], 'error')
  assert.equal(tones['end:dead'], 'error')
  assert.equal(layout.start.tone, 'error')
  assert.equal(layout.end.tone, 'error')
  assert.equal(tones['end:next'], 'idle')
  assert.equal(tones['end:skipped'], 'muted')
  assert.equal(layout.edges.some((edge) => edge.id === 'end:boom'), false)
})

test('环依赖遇到外部祖先时不会因缓存截断结果而漏掉直接依赖', () => {
  // a → c → b → a 构成三节点环，其中 b、d 都依赖外部节点 x；b 同时直接依赖 a 与 d。
  // 旧实现在环处将截断的上游集合写入缓存，导致 b 到 a 的直接依赖被误删。
  const nodes = [
    node('a', { dependsOn: ['c'] }),
    node('b', { dependsOn: ['a', 'd'] }),
    node('c', { dependsOn: ['b', 'x'] }),
    node('d', { dependsOn: ['b', 'x'] }),
    node('x', { dependsOn: [] }),
  ]
  const direct = Object.fromEntries(directDependencies(nodes))
  assert.deepEqual(direct.a, ['c'])
  assert.deepEqual(direct.b, ['a', 'd'])
  assert.deepEqual(direct.c, ['b'])
  assert.deepEqual(direct.d, ['b'])
  assert.deepEqual(direct.x, [])
  // 同一批节点重复调用结果稳定（缓存不随调用顺序退化）。
  const reversed = Object.fromEntries(directDependencies([...nodes].reverse()))
  assert.deepEqual(reversed.b, ['a', 'd'])
  assert.deepEqual(reversed.a, ['c'])
})

test('空节点与循环依赖不会导致布局死循环', () => {
  const empty = layoutRunGraph([])
  assert.equal(empty.nodes.length, 0)
  assert.equal(empty.stages.length, 0)
  assert.equal(empty.edges.length, 0)
  assert.ok(empty.width > 0 && empty.height > 0)

  const cyclic = layoutRunGraph([
    node('x', { dependsOn: ['y'], state: 'pending' }),
    node('y', { dependsOn: ['x'], state: 'pending' }),
  ])
  assert.equal(cyclic.nodes.length, 2)
  assert.equal(cyclic.stages.length, 1)
  assert.ok(cyclic.width > 0 && cyclic.height > 0)
  assert.ok(cyclic.edges.every((edge) => typeof edge.path === 'string' && edge.path.startsWith('M ')))
})
