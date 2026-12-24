import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RUN_GRAPH_NODE_HEIGHT,
  RUN_GRAPH_NODE_WIDTH,
  layoutRunGraph,
  runGraphEdgeAnimated,
  runGraphEdgeTone,
} from '../src/run-graph-layout.mjs'

function node(id, overrides = {}) {
  return { id, name: id, type: 'script', stageIndex: 0, stageName: '主流程', dependsOn: [], state: 'pending', ...overrides }
}

test('串行依赖排成从左到右的分层，开始/结束与节点首尾相连', () => {
  const nodes = [
    node('a', { state: 'succeeded' }),
    node('b', { dependsOn: ['a'], state: 'running' }),
    node('c', { dependsOn: ['b'], state: 'pending' }),
  ]
  const layout = layoutRunGraph(nodes)
  const [a, b, c] = layout.nodes
  assert.ok(a.x < b.x && b.x < c.x)
  assert.equal(a.y, b.y)
  assert.equal(b.y, c.y)
  assert.ok(layout.start.x < a.x)
  assert.ok(layout.end.x > c.x + RUN_GRAPH_NODE_WIDTH)
  assert.ok(layout.width > layout.end.x + layout.end.width)
  assert.deepEqual(
    layout.edges.map((edge) => [edge.kind, edge.from, edge.to]),
    [
      ['start', null, 'a'],
      ['node', 'a', 'b'],
      ['node', 'b', 'c'],
      ['end', 'c', null],
    ],
  )
  assert.equal(layout.edges.find((edge) => edge.kind === 'node' && edge.to === 'b').tone, 'flow')
  assert.equal(layout.edges.find((edge) => edge.kind === 'node' && edge.to === 'c').tone, 'idle')
  assert.equal(layout.edges.find((edge) => edge.kind === 'end').tone, 'idle')
  assert.equal(layout.edges.find((edge) => edge.kind === 'start').tone, 'done')
})

test('并行分支同列堆叠，汇聚节点位于右侧并生成全部连线', () => {
  const nodes = [
    node('root', { state: 'succeeded' }),
    node('left', { dependsOn: ['root'], state: 'succeeded', stageIndex: 1 }),
    node('right', { dependsOn: ['root'], state: 'running', stageIndex: 1 }),
    node('join', { dependsOn: ['left', 'right'], state: 'pending', stageIndex: 2 }),
  ]
  const layout = layoutRunGraph(nodes)
  const byId = new Map(layout.nodes.map((item) => [item.id, item]))
  const root = byId.get('root')
  const left = byId.get('left')
  const right = byId.get('right')
  const join = byId.get('join')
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
})

test('连线色调区分失败、跳过与取消，粒子仅出现在流转中的连线', () => {
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'failed', targetState: 'pending' }), 'error')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'failed' }), 'error')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'skipped' }), 'muted')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'cancelled', targetState: 'pending' }), 'muted')
  assert.equal(runGraphEdgeTone({ kind: 'node', sourceState: 'succeeded', targetState: 'waiting_approval' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'end', sourceState: 'failed' }), 'error')
  assert.equal(runGraphEdgeTone({ kind: 'end', sourceState: 'succeeded' }), 'done')
  assert.equal(runGraphEdgeTone({ kind: 'start', targetState: 'running' }), 'flow')
  assert.equal(runGraphEdgeTone({ kind: 'start', targetState: 'cancelled' }), 'muted')
  assert.equal(runGraphEdgeAnimated('flow'), true)
  assert.equal(runGraphEdgeAnimated('done'), true)
  assert.equal(runGraphEdgeAnimated('idle'), false)
  assert.equal(runGraphEdgeAnimated('error'), false)
})

test('空节点与循环依赖不会导致布局死循环', () => {
  const empty = layoutRunGraph([])
  assert.equal(empty.nodes.length, 0)
  assert.equal(empty.edges.length, 0)
  assert.ok(empty.width > 0 && empty.height > 0)

  const cyclic = layoutRunGraph([
    node('x', { dependsOn: ['y'], state: 'pending' }),
    node('y', { dependsOn: ['x'], state: 'pending' }),
  ])
  assert.equal(cyclic.nodes.length, 2)
  assert.ok(cyclic.width > 0 && cyclic.height > 0)
  assert.ok(cyclic.edges.every((edge) => typeof edge.path === 'string' && edge.path.startsWith('M ')))
})
