// 运行状态图布局：把一次运行的全部节点按依赖关系排成从左到右的分层 DAG。
// 纯函数、无 DOM 依赖，客户端据此绘制节点、连线与数据流向粒子；单测直接校验坐标与连线色调。

export const RUN_GRAPH_NODE_WIDTH = 208
export const RUN_GRAPH_NODE_HEIGHT = 88
export const RUN_GRAPH_COLUMN_GAP = 76
export const RUN_GRAPH_ROW_GAP = 16
export const RUN_GRAPH_PADDING = 16
export const RUN_GRAPH_PILL_WIDTH = 52
export const RUN_GRAPH_PILL_HEIGHT = 28
export const RUN_GRAPH_PILL_GAP = 44

const ACTIVE_STATES = new Set(['running', 'waiting_approval'])
const INACTIVE_STATES = new Set(['pending', 'skipped', 'cancelled'])

function round(value) {
  return Math.round(value * 10) / 10
}

// 连线色调：flow=数据正在向下游运行中节点流动，done=已完成的成功流转，
// error=上游失败阻断，idle=尚未开始，muted=跳过/取消等不参与流转的边。
export function runGraphEdgeTone({ kind, sourceState, targetState }) {
  if (kind === 'start') {
    if (targetState === 'succeeded') return 'done'
    if (ACTIVE_STATES.has(targetState)) return 'flow'
    if (targetState === 'failed') return 'error'
    if (targetState === 'pending') return 'idle'
    return 'muted'
  }
  if (kind === 'end') {
    if (sourceState === 'succeeded') return 'done'
    if (sourceState === 'failed') return 'error'
    if (INACTIVE_STATES.has(sourceState) && sourceState !== 'pending') return 'muted'
    return 'idle'
  }
  if (targetState === 'skipped' || targetState === 'cancelled') return 'muted'
  if (sourceState === 'failed') return 'error'
  if (sourceState === 'succeeded') {
    if (targetState === 'succeeded') return 'done'
    if (ACTIVE_STATES.has(targetState)) return 'flow'
    if (targetState === 'failed') return 'error'
    if (targetState === 'pending') return 'idle'
    return 'muted'
  }
  if (sourceState === 'skipped' || sourceState === 'cancelled') return 'muted'
  return 'idle'
}

// 粒子只在有数据流向的连线上出现：正在流动与已完成流转。
export function runGraphEdgeAnimated(tone) {
  return tone === 'flow' || tone === 'done'
}

function curvePath(from, to) {
  const sx = from.x + from.width
  const sy = from.y + from.height / 2
  const tx = to.x
  const ty = to.y + to.height / 2
  const distance = tx - sx
  const bend = Math.max(24, Math.min(110, Math.abs(distance) * 0.5))
  return `M ${round(sx)} ${round(sy)} C ${round(sx + bend)} ${round(sy)}, ${round(tx - bend)} ${round(ty)}, ${round(tx)} ${round(ty)}`
}

export function layoutRunGraph(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const byId = new Map(list.map((node) => [node.id, node]))
  const order = new Map(list.map((node, index) => [node.id, index]))
  const levels = new Map()
  const visiting = new Set()

  function levelOf(node) {
    if (levels.has(node.id)) return levels.get(node.id)
    if (visiting.has(node.id)) return 0
    visiting.add(node.id)
    let level = 0
    for (const dep of node.dependsOn ?? []) {
      const parent = byId.get(dep)
      if (parent) level = Math.max(level, levelOf(parent) + 1)
    }
    visiting.delete(node.id)
    levels.set(node.id, level)
    return level
  }

  for (const node of list) levelOf(node)

  const buckets = new Map()
  for (const node of list) {
    const level = levels.get(node.id) ?? 0
    if (!buckets.has(level)) buckets.set(level, [])
    buckets.get(level).push(node)
  }
  const columns = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, items]) =>
      [...items].sort(
        (a, b) => ((a.stageIndex ?? 0) - (b.stageIndex ?? 0)) || order.get(a.id) - order.get(b.id),
      ),
    )

  const maxRows = Math.max(1, ...columns.map((column) => column.length))
  const contentHeight = maxRows * RUN_GRAPH_NODE_HEIGHT + (maxRows - 1) * RUN_GRAPH_ROW_GAP
  const height = contentHeight + RUN_GRAPH_PADDING * 2
  const columnsStartX = RUN_GRAPH_PADDING + RUN_GRAPH_PILL_WIDTH + RUN_GRAPH_PILL_GAP

  const rects = new Map()
  columns.forEach((column, columnIndex) => {
    const x = columnsStartX + columnIndex * (RUN_GRAPH_NODE_WIDTH + RUN_GRAPH_COLUMN_GAP)
    const columnHeight = column.length * RUN_GRAPH_NODE_HEIGHT + (column.length - 1) * RUN_GRAPH_ROW_GAP
    const top = RUN_GRAPH_PADDING + (contentHeight - columnHeight) / 2
    column.forEach((node, rowIndex) => {
      rects.set(node.id, {
        id: node.id,
        x,
        y: top + rowIndex * (RUN_GRAPH_NODE_HEIGHT + RUN_GRAPH_ROW_GAP),
        width: RUN_GRAPH_NODE_WIDTH,
        height: RUN_GRAPH_NODE_HEIGHT,
      })
    })
  })

  const lastColumnRight = columns.length
    ? columnsStartX + (columns.length - 1) * (RUN_GRAPH_NODE_WIDTH + RUN_GRAPH_COLUMN_GAP) + RUN_GRAPH_NODE_WIDTH
    : RUN_GRAPH_PADDING + RUN_GRAPH_PILL_WIDTH
  const pillTop = RUN_GRAPH_PADDING + (contentHeight - RUN_GRAPH_PILL_HEIGHT) / 2
  const start = { x: RUN_GRAPH_PADDING, y: pillTop, width: RUN_GRAPH_PILL_WIDTH, height: RUN_GRAPH_PILL_HEIGHT }
  const end = {
    x: lastColumnRight + RUN_GRAPH_PILL_GAP,
    y: pillTop,
    width: RUN_GRAPH_PILL_WIDTH,
    height: RUN_GRAPH_PILL_HEIGHT,
  }
  const width = end.x + RUN_GRAPH_PILL_WIDTH + RUN_GRAPH_PADDING

  const edges = []
  const hasDependents = new Set()
  for (const node of list) {
    const knownDeps = (node.dependsOn ?? []).filter((dep) => byId.has(dep))
    if (knownDeps.length === 0) {
      edges.push({
        id: `start:${node.id}`,
        kind: 'start',
        from: null,
        to: node.id,
        path: curvePath(start, rects.get(node.id)),
        tone: runGraphEdgeTone({ kind: 'start', targetState: node.state }),
      })
      continue
    }
    for (const dep of knownDeps) {
      hasDependents.add(dep)
      edges.push({
        id: `edge:${dep}->${node.id}`,
        kind: 'node',
        from: dep,
        to: node.id,
        path: curvePath(rects.get(dep), rects.get(node.id)),
        tone: runGraphEdgeTone({
          kind: 'node',
          sourceState: byId.get(dep).state,
          targetState: node.state,
        }),
      })
    }
  }
  for (const node of list) {
    if (hasDependents.has(node.id)) continue
    edges.push({
      id: `end:${node.id}`,
      kind: 'end',
      from: node.id,
      to: null,
      path: curvePath(rects.get(node.id), end),
      tone: runGraphEdgeTone({ kind: 'end', sourceState: node.state }),
    })
  }

  return {
    width,
    height,
    start,
    end,
    nodes: list.map((node) => rects.get(node.id)).filter(Boolean),
    edges,
  }
}
