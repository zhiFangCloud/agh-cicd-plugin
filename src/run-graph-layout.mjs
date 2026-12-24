// 运行状态图布局：把一次运行按「阶段」分列展示，阶段内节点纵向堆叠，连线严格按 dependsOn
// 生成：跨阶段依赖走左右 S 曲线，同阶段相邻行直接上下直线，同阶段跨行则走阶段框右侧的
// 窄走线通道绕开中间节点。纯函数、无 DOM 依赖，客户端据此绘制阶段框、节点卡片、渐变连线
// 与数据流向粒子；单测直接校验坐标、路由、阶段聚合状态与连线色调。

export const RUN_GRAPH_NODE_WIDTH = 220
export const RUN_GRAPH_NODE_HEIGHT = 94
export const RUN_GRAPH_COLUMN_GAP = 84
export const RUN_GRAPH_ROW_GAP = 18
export const RUN_GRAPH_PADDING = 24
export const RUN_GRAPH_STAGE_PAD_X = 18
export const RUN_GRAPH_STAGE_PAD_Y = 16
export const RUN_GRAPH_STAGE_LANE_WIDTH = 22
export const RUN_GRAPH_STAGE_HEADER_HEIGHT = 26
export const RUN_GRAPH_STAGE_HEADER_GAP = 10
export const RUN_GRAPH_STAGE_WIDTH =
  RUN_GRAPH_STAGE_PAD_X + RUN_GRAPH_NODE_WIDTH + RUN_GRAPH_STAGE_LANE_WIDTH
export const RUN_GRAPH_PILL_WIDTH = 68
export const RUN_GRAPH_PILL_HEIGHT = 32
export const RUN_GRAPH_PILL_GAP = 46

const ACTIVE_STATES = new Set(['running', 'waiting_approval'])
const INACTIVE_STATES = new Set(['pending', 'skipped', 'cancelled'])
const STAGE_STATES = new Set([
  'pending',
  'running',
  'waiting_approval',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
])
const LANE_RADIUS = 8

function round(value) {
  return Math.round(value * 10) / 10
}

// 连线色调：flow=数据正在向下游运行中节点流动，done=已完成的成功流转，
// error=进入失败节点的连线或失败节点到结束，blocked=失败节点的出边（下游被阻断），
// idle=尚未开始，muted=跳过/取消等不参与流转的边。
export function runGraphEdgeTone({ kind, sourceState, targetState }) {
  if (kind === 'start') {
    if (targetState === 'failed') return 'error'
    if (targetState === 'succeeded') return 'done'
    if (ACTIVE_STATES.has(targetState)) return 'flow'
    if (INACTIVE_STATES.has(targetState) && targetState !== 'pending') return 'muted'
    return 'idle'
  }
  if (kind === 'end') {
    if (sourceState === 'failed') return 'error'
    if (sourceState === 'succeeded') return 'done'
    if (INACTIVE_STATES.has(sourceState) && sourceState !== 'pending') return 'muted'
    return 'idle'
  }
  // 节点依赖边：连线状态跟随目标节点状态——进入失败节点的边是 error，进入成功节点的边是
  // done（即使上游失败），进入运行中/待审批节点是 flow，进入跳过/取消节点是 muted。
  // 上游失败只影响进入该失败节点的那条边，不能把失败节点的出边标成失败；仅当下游仍在等待
  // 未开始时以 blocked 区分于普通 idle。
  if (targetState === 'failed') return 'error'
  if (targetState === 'succeeded') return 'done'
  if (ACTIVE_STATES.has(targetState)) return 'flow'
  if (targetState === 'skipped' || targetState === 'cancelled') return 'muted'
  if (sourceState === 'failed') return 'blocked'
  if (sourceState === 'skipped' || sourceState === 'cancelled') return 'muted'
  return 'idle'
}

// 粒子与流动虚线只在运行中的流转（flow）上出现；done/error/blocked/idle/muted
// 等静态状态不运行动画，避免查看历史运行时持续消耗 CPU/GPU。
export function runGraphEdgeAnimated(tone) {
  return tone === 'flow'
}

// 直接依赖（传递归约）：运行快照里的 dependsOn 是编译后的有效依赖，留空的“默认依赖”
// 会被展开成上一阶段全部节点。这里去掉能经由其它直接依赖传递到达的冗余上游边，只保留
// 节点之间的真实直接依赖，避免画出“上游→下游”并不存在的直连线。
export function directDependencies(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const byId = new Map(list.map((node) => [node.id, node]))
  const upstreamCache = new Map()

  // 返回 { set, cyclic }：递归途中遇到环时集合被截断，只对本次计算有效，不能写回缓存，
  // 否则后续调用会复用残缺的上游集合，在环带外部祖先时误删真实直接依赖。
  function upstreamInfo(id, stack = new Set()) {
    const cached = upstreamCache.get(id)
    if (cached) return { set: cached, cyclic: false }
    if (stack.has(id)) return { set: new Set(), cyclic: true }
    const node = byId.get(id)
    const result = new Set()
    let cyclic = false
    if (node) {
      stack.add(id)
      for (const dep of node.dependsOn ?? []) {
        if (dep === id || !byId.has(dep)) continue
        result.add(dep)
        const ancestors = upstreamInfo(dep, stack)
        if (ancestors.cyclic) cyclic = true
        for (const ancestor of ancestors.set) result.add(ancestor)
      }
      stack.delete(id)
    }
    if (!cyclic) upstreamCache.set(id, result)
    return { set: result, cyclic }
  }

  function upstreamOf(id) {
    return upstreamInfo(id).set
  }

  const direct = new Map()
  for (const node of list) {
    const deps = [...new Set((node.dependsOn ?? []).filter((dep) => byId.has(dep) && dep !== node.id))]
    direct.set(
      node.id,
      deps.filter((dep) =>
        deps.every(
          (other) =>
            other === dep ||
            !upstreamOf(other).has(dep) ||
            // 互相可达的环不回删，保持原有双向边可见。
            upstreamOf(dep).has(other),
        ),
      ),
    )
  }
  return direct
}

// 阶段聚合状态：失败优先、其次进行中/待审批，再依次是待核对、等待、静默；
// 只有所有节点都明确成功才归为成功。空阶段返回 pending，不误判为成功。
export function runGraphStageState(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const states = list.map((node) => node.state ?? 'pending')
  if (states.length === 0) return 'pending'
  if (states.some((state) => state === 'failed')) return 'failed'
  if (states.some((state) => state === 'running')) return 'running'
  if (states.some((state) => state === 'waiting_approval')) return 'waiting_approval'
  if (states.some((state) => state === 'unknown' || !STAGE_STATES.has(state))) return 'unknown'
  if (states.some((state) => state === 'pending')) return 'pending'
  if (states.every((state) => state === 'skipped' || state === 'cancelled')) return 'muted'
  if (states.every((state) => state === 'succeeded' || state === 'skipped' || state === 'cancelled')) return 'succeeded'
  return 'muted'
}

function stageGroupKey(node, index) {
  if (Number.isFinite(node?.stageIndex)) return `index:${node.stageIndex}`
  if (node?.stageName) return `name:${node.stageName}`
  return `order:${index}`
}

// 跨阶段边：上游右缘中点到下游左缘中点的 S 形曲线，渐变沿路径方向横向铺开。
function horizontalCurve(from, to) {
  const sx = from.x + from.width
  const sy = from.y + from.height / 2
  const tx = to.x
  const ty = to.y + to.height / 2
  const distance = tx - sx
  const bend = distance >= 0 ? Math.max(24, Math.min(110, distance * 0.5)) : 64
  return {
    route: 'horizontal',
    path: `M ${round(sx)} ${round(sy)} C ${round(sx + bend)} ${round(sy)}, ${round(tx - bend)} ${round(ty)}, ${round(tx)} ${round(ty)}`,
    fromPoint: { x: round(sx), y: round(sy) },
    toPoint: { x: round(tx), y: round(ty) },
    gradient: {
      x1: round(sx),
      y1: round(sy),
      x2: round(tx === sx ? tx + 1 : tx),
      y2: round(ty),
    },
  }
}

// 同阶段边：相邻行直接上下直线连接；跨行时经阶段内右侧走线通道绕行，避开中间节点。
export function sameStageCurve(from, to, laneX) {
  const centerX = from.x + from.width / 2
  const adjacent = Math.abs(to.y - from.y) === RUN_GRAPH_NODE_HEIGHT + RUN_GRAPH_ROW_GAP
  if (adjacent) {
    const fromAbove = from.y < to.y
    const sy = fromAbove ? from.y + from.height : from.y
    const ty = fromAbove ? to.y : to.y + to.height
    return {
      route: 'vertical',
      path: `M ${round(centerX)} ${round(sy)} L ${round(centerX)} ${round(ty)}`,
      fromPoint: { x: round(centerX), y: round(sy) },
      toPoint: { x: round(centerX), y: round(ty) },
      gradient: {
        x1: round(centerX),
        y1: round(sy),
        x2: round(centerX),
        y2: round(ty),
      },
    }
  }
  const sx = from.x + from.width
  const sy = from.y + from.height / 2
  const tx = to.x + to.width
  const ty = to.y + to.height / 2
  const radius = Math.min(LANE_RADIUS, Math.max(4, Math.abs(ty - sy) / 2))
  const direction = ty > sy ? 1 : -1
  const path = [
    `M ${round(sx)} ${round(sy)}`,
    `L ${round(laneX - radius)} ${round(sy)}`,
    `Q ${round(laneX)} ${round(sy)} ${round(laneX)} ${round(sy + direction * radius)}`,
    `L ${round(laneX)} ${round(ty - direction * radius)}`,
    `Q ${round(laneX)} ${round(ty)} ${round(laneX - radius)} ${round(ty)}`,
    `L ${round(tx)} ${round(ty)}`,
  ].join(' ')
  return {
    route: 'lane',
    path,
    fromPoint: { x: round(sx), y: round(sy) },
    toPoint: { x: round(tx), y: round(ty) },
    gradient: {
      x1: round(sx),
      y1: round(sy),
      x2: round(tx === sx ? tx + 1 : tx),
      y2: round(ty),
    },
  }
}

function resolvePillTone(edges, kind, hasActiveNodes = false) {
  if (!edges.length) return 'idle'
  if (edges.some((edge) => edge.tone === 'error')) return 'error'
  if (kind === 'start') {
    if (edges.some((edge) => edge.tone === 'flow')) return 'flow'
    if (edges.some((edge) => edge.tone === 'done')) return 'done'
    if (edges.every((edge) => edge.tone === 'muted')) return 'muted'
    return 'idle'
  }
  if (edges.every((edge) => edge.tone === 'done' || edge.tone === 'muted') && edges.some((edge) => edge.tone === 'done')) {
    return 'done'
  }
  if (edges.some((edge) => edge.tone === 'flow') || (hasActiveNodes && edges.some((edge) => edge.tone === 'done'))) {
    return 'flow'
  }
  if (edges.every((edge) => edge.tone === 'muted')) return 'muted'
  return 'idle'
}

export function layoutRunGraph(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : []
  const byId = new Map(list.map((node) => [node.id, node]))

  // 先按阶段聚合，再做阶段内排序；阶段顺序以 stageIndex 为主、出现顺序为辅。
  const groups = new Map()
  list.forEach((node, index) => {
    const key = stageGroupKey(node, index)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        stageIndex: Number.isFinite(node?.stageIndex) ? node.stageIndex : null,
        firstOrder: index,
        name: node?.stageName || `阶段 ${groups.size + 1}`,
        nodes: [],
      }
      groups.set(key, group)
    }
    group.nodes.push(node)
  })
  const stageGroups = [...groups.values()].sort((a, b) => {
    const ai = a.stageIndex ?? a.firstOrder
    const bi = b.stageIndex ?? b.firstOrder
    return ai - bi || a.firstOrder - b.firstOrder
  })

  const headerTop = RUN_GRAPH_PADDING
  const boxesTop = headerTop + RUN_GRAPH_STAGE_HEADER_HEIGHT + RUN_GRAPH_STAGE_HEADER_GAP
  const stagesStartX = RUN_GRAPH_PADDING + RUN_GRAPH_PILL_WIDTH + RUN_GRAPH_PILL_GAP
  const boxHeightOf = (group) =>
    RUN_GRAPH_STAGE_PAD_Y * 2 +
    group.nodes.length * RUN_GRAPH_NODE_HEIGHT +
    Math.max(0, group.nodes.length - 1) * RUN_GRAPH_ROW_GAP
  const maxBoxHeight = Math.max(0, ...stageGroups.map(boxHeightOf))
  const height = boxesTop + maxBoxHeight + RUN_GRAPH_PADDING

  const stages = []
  const rects = new Map()
  stageGroups.forEach((group, columnIndex) => {
    const x = stagesStartX + columnIndex * (RUN_GRAPH_STAGE_WIDTH + RUN_GRAPH_COLUMN_GAP)
    const boxHeight = boxHeightOf(group)
    const laneX = x + RUN_GRAPH_STAGE_PAD_X + RUN_GRAPH_NODE_WIDTH + RUN_GRAPH_STAGE_LANE_WIDTH / 2
    // completed 与运行详情的「已完成」进度口径一致：成功 + 跳过。
    const counts = { total: group.nodes.length, succeeded: 0, skipped: 0, active: 0, failed: 0, pending: 0, completed: 0 }
    for (const node of group.nodes) {
      const state = node.state ?? 'pending'
      if (state === 'succeeded') {
        counts.succeeded += 1
        counts.completed += 1
      } else if (state === 'skipped') {
        counts.skipped += 1
        counts.completed += 1
      } else if (state === 'running' || state === 'waiting_approval') counts.active += 1
      else if (state === 'failed') counts.failed += 1
      else counts.pending += 1
    }
    stages.push({
      key: group.key,
      index: group.stageIndex ?? columnIndex,
      order: columnIndex,
      label: String(columnIndex + 1).padStart(2, '0'),
      name: group.name,
      state: runGraphStageState(group.nodes),
      counts,
      x,
      y: boxesTop,
      width: RUN_GRAPH_STAGE_WIDTH,
      height: boxHeight,
      laneX,
      header: { x, y: headerTop, width: RUN_GRAPH_STAGE_WIDTH, height: RUN_GRAPH_STAGE_HEADER_HEIGHT },
      nodeIds: group.nodes.map((node) => node.id),
    })
    group.nodes.forEach((node, rowIndex) => {
      rects.set(node.id, {
        id: node.id,
        stageKey: group.key,
        x: x + RUN_GRAPH_STAGE_PAD_X,
        y: boxesTop + RUN_GRAPH_STAGE_PAD_Y + rowIndex * (RUN_GRAPH_NODE_HEIGHT + RUN_GRAPH_ROW_GAP),
        width: RUN_GRAPH_NODE_WIDTH,
        height: RUN_GRAPH_NODE_HEIGHT,
      })
    })
  })
  const laneByStage = new Map(stages.map((stage) => [stage.key, stage.laneX]))

  const lastBoxRight = stageGroups.length
    ? stagesStartX +
      (stageGroups.length - 1) * (RUN_GRAPH_STAGE_WIDTH + RUN_GRAPH_COLUMN_GAP) +
      RUN_GRAPH_STAGE_WIDTH
    : RUN_GRAPH_PADDING + RUN_GRAPH_PILL_WIDTH
  const pillTop = boxesTop + (maxBoxHeight - RUN_GRAPH_PILL_HEIGHT) / 2
  const start = { x: RUN_GRAPH_PADDING, y: pillTop, width: RUN_GRAPH_PILL_WIDTH, height: RUN_GRAPH_PILL_HEIGHT }
  const end = {
    x: lastBoxRight + RUN_GRAPH_PILL_GAP,
    y: pillTop,
    width: RUN_GRAPH_PILL_WIDTH,
    height: RUN_GRAPH_PILL_HEIGHT,
  }
  const width = end.x + RUN_GRAPH_PILL_WIDTH + RUN_GRAPH_PADDING

  const edges = []
  const hasDependents = new Set()
  const directDeps = directDependencies(list)
  // 节点依赖边严格由 dependsOn 生成（传递归约后的直接依赖），不因阶段内相邻而补线。
  for (const node of list) {
    const knownDeps = directDeps.get(node.id) ?? []
    if (knownDeps.length === 0) {
      const curve = horizontalCurve(start, rects.get(node.id))
      edges.push({
        id: `start:${node.id}`,
        kind: 'start',
        route: curve.route,
        from: null,
        to: node.id,
        path: curve.path,
        fromPoint: curve.fromPoint,
        toPoint: curve.toPoint,
        gradient: curve.gradient,
        tone: runGraphEdgeTone({ kind: 'start', targetState: node.state }),
      })
      continue
    }
    for (const dep of knownDeps) {
      hasDependents.add(dep)
      const fromRect = rects.get(dep)
      const toRect = rects.get(node.id)
      const sameStage = fromRect.stageKey === toRect.stageKey
      const curve = sameStage
        ? sameStageCurve(fromRect, toRect, laneByStage.get(fromRect.stageKey))
        : horizontalCurve(fromRect, toRect)
      edges.push({
        id: `edge:${dep}->${node.id}`,
        kind: 'node',
        route: curve.route,
        from: dep,
        to: node.id,
        path: curve.path,
        fromPoint: curve.fromPoint,
        toPoint: curve.toPoint,
        gradient: curve.gradient,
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
    const curve = horizontalCurve(rects.get(node.id), end)
    edges.push({
      id: `end:${node.id}`,
      kind: 'end',
      route: curve.route,
      from: node.id,
      to: null,
      path: curve.path,
      fromPoint: curve.fromPoint,
      toPoint: curve.toPoint,
      gradient: curve.gradient,
      tone: runGraphEdgeTone({ kind: 'end', sourceState: node.state }),
    })
  }

  const hasActiveNodes = list.some((node) => ACTIVE_STATES.has(node.state))
  start.tone = resolvePillTone(
    edges.filter((edge) => edge.kind === 'start'),
    'start',
    hasActiveNodes,
  )
  end.tone = resolvePillTone(
    edges.filter((edge) => edge.kind === 'end'),
    'end',
    hasActiveNodes,
  )

  return {
    width,
    height,
    start,
    end,
    stages,
    nodes: list.map((node) => rects.get(node.id)).filter(Boolean),
    edges,
  }
}
