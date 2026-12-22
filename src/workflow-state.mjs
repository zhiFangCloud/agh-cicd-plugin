import { emptyWorkflowState, legacyWorkflowId } from './workflow-contract.mjs'

export const settingsKey = 'workflow-settings'
export const latestKey = 'latest-run'
export const runKey = (id) => `run:${id}`
export const partCollections = { workspace: 'workspaces', build: 'builds', image: 'images' }
export const partLabels = { workspace: '项目配置', build: '构建配置', image: '镜像存储配置' }

export function currentSettings(store) {
  const saved = store.get(settingsKey)
  if (!saved) return emptyWorkflowState
  if (saved.workspaces) return saved
  const { workflow, configurations, ...settings } = saved
  const previous = configurations ?? (workflow ? [{ ...workflow, id: legacyWorkflowId }] : [])
  return {
    ...settings,
    workspaces: previous.map(({ id, name, source }) => ({ id, name, value: source })),
    builds: previous.map(({ id, name, build }) => ({ id, name, value: build })),
    images: previous.map(({ id, name, image }) => ({ id, name, value: image })),
    workflows:
      settings.workflows ??
      (workflow
        ? [
            {
              id: legacyWorkflowId,
              name: workflow.name,
              configuration: legacyWorkflowId,
              environment: workflow.environment,
            },
          ]
        : []),
  }
}

export function workflowParts(row) {
  return {
    workspace: row.workspace ?? row.configuration,
    build: row.build ?? row.configuration,
    image: row.image ?? row.configuration,
  }
}

export function withLegacyConfigurations(settings) {
  const builds = new Map(settings.builds.map((row) => [row.id, row.value]))
  const images = new Map(settings.images.map((row) => [row.id, row.value]))
  const configurations = settings.workspaces.flatMap(({ id, name, value: source }) =>
    builds.has(id) && images.has(id)
      ? [{ id, name, source, build: builds.get(id), image: images.get(id) }]
      : [],
  )
  return { ...settings, configurations }
}

export function workflowReferences(store, kind, id) {
  const settings = currentSettings(store)
  const references = []
  if (kind === 'runner') {
    for (const row of settings.builds) {
      if (row.value.host === id) references.push(`构建配置「${row.name}」`)
    }
    for (const row of settings.images) {
      if (row.value.kind === 'server' && row.value.host === id) references.push(`镜像存储配置「${row.name}」`)
    }
    for (const row of settings.environments) {
      if (row.host === id) references.push(`部署配置「${row.name}」`)
    }
  }
  if (kind === 'configuration' || kind === 'environment' || Object.hasOwn(partCollections, kind)) {
    for (const row of settings.workflows) {
      const parts = workflowParts(row)
      const usesItem =
        kind === 'configuration'
          ? Object.values(parts).includes(id)
          : kind === 'environment'
            ? row.environment === id
            : parts[kind] === id
      if (usesItem) references.push(`工作流「${row.name}」`)
    }
  }
  const latest = store.get(latestKey)
  const run = latest && store.get(runKey(latest))
  if (run?.state === 'running') {
    const usesItem =
      kind === 'runner'
        ? run.runnerIds?.includes(id)
        : kind === 'workflow'
          ? (run.workflowId ?? legacyWorkflowId) === id
          : kind === 'configuration'
            ? run.configurationId === id || Object.values(run.partIds ?? {}).includes(id)
            : kind === 'environment'
              ? run.environmentId === id
              : (run.partIds?.[kind] ?? run.configurationId) === id
    if (usesItem) references.push(`正在运行的工作流「${run.workflowName ?? run.workflowId ?? '原有发布'}」`)
  }
  return references
}

export function removalBlocked(references) {
  return `此项正在被使用，请先解除绑定或结束运行：${references.join('、')}`
}
