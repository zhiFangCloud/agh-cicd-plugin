const string = (maxLength = 512) => ({ type: 'string', minLength: 1, maxLength })
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const oneOf = (...values) => ({ type: 'string', enum: values })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

const revision = integer(0, Number.MAX_SAFE_INTEGER)
const source = object(
  { kind: oneOf('local', 'github'), directory: string(1024), repository: string(), ref: string(128) },
  ['kind'],
)
const build = object({ host: string(128), context: string(), dockerfile: string() })
const image = object(
  { kind: oneOf('local', 'server', 'registry'), name: string(160), host: string(128), registry: string(240) },
  ['kind', 'name'],
)
const workflow = object({ name: string(100), source, build, image, environment: string(64) })
const configuration = object({ id: string(64), name: string(100), source, build, image })
const workflowIdentity = {
  id: string(64),
  name: string(100),
  environment: string(64),
}
const savedWorkflow = {
  oneOf: [
    object({ ...workflowIdentity, configuration: string(64) }),
    object({ ...workflowIdentity, workspace: string(64), build: string(64), image: string(64) }),
  ],
}
const partSchemas = { workspace: source, build, image }
const removable = ['configuration', ...Object.keys(partSchemas), 'environment', 'workflow']
const removalKind = oneOf('runner', ...removable)
const removalId = string(128)
const environment = object({
  id: string(64),
  name: string(100),
  host: string(128),
  bind: oneOf('127.0.0.1', '0.0.0.0'),
  port: integer(1, 65535),
  containerPort: integer(1, 65535),
  url: { type: 'string', maxLength: 512 },
  healthPath: { type: 'string', maxLength: 256 },
})

const service = (
  name,
  kind,
  inputSchema,
  approval = 'never',
  maxResultBytes = 65536,
  { destructive = approval === 'always', openWorld = approval === 'always' } = {},
) => ({
  name: `cicd.workflow.${name}`,
  scope: 'profile',
  kind,
  inputSchema,
  outputSchema: { type: 'object', additionalProperties: true },
  timeoutMs: 30000,
  maxResultBytes,
  ...(kind === 'effect'
    ? {
        effectPolicy: {
          isOpenWorld: openWorld,
          isDestructive: destructive,
          replay: 'never',
          requiresApproval: approval,
          approvalScopes: [],
        },
      }
    : {}),
})

const settingsService = (name, kind, inputSchema) => service(name, kind, inputSchema, 'never', 131072)
// 除只读查询外，修改工作流配置（可能绑定本地目录或暴露端口）的服务都要求人工审批。
const approvedSettingsService = (name, kind, inputSchema) =>
  service(name, kind, inputSchema, 'always', 131072, { destructive: true, openWorld: false })

export const workflowServices = {
  state: settingsService('state', 'query', object({})),
  deployments: service('deployments', 'query', object({ refresh: { type: 'boolean' } }, [])),
  save: approvedSettingsService('save', 'effect', object({ revision, workflow })),
  configuration: approvedSettingsService('configuration', 'effect', object({ revision, configuration })),
  part: approvedSettingsService(
    'part',
    'effect',
    object({
      revision,
      configuration: {
        oneOf: Object.entries(partSchemas).map(([kind, value]) =>
          object({ kind: oneOf(kind), part: object({ id: string(64), name: string(100), value }) }),
        ),
      },
    }),
  ),
  manage: approvedSettingsService('manage', 'effect', object({ revision, workflow: savedWorkflow })),
  docker: service('docker', 'query', object({})),
  preflight: service('preflight', 'query', object({ source, build })),
  environment: approvedSettingsService('environment', 'effect', object({ revision, environment })),
  removal: service('removal', 'query', object({ kind: removalKind, id: removalId })),
  remove: service(
    'remove',
    'effect',
    object({
      revision,
      kind: oneOf(...removable),
      id: removalId,
    }),
    'always',
    131072,
    { destructive: true, openWorld: true },
  ),
  run: service('run', 'effect', object({ revision, workflowId: string(64) }, ['revision']), 'always', 65536, { destructive: true, openWorld: true }),
  status: service('status', 'query', object({ runId: string(64) })),
  cancel: service('cancel', 'effect', object({ runId: string(64) }), 'always', 65536, { destructive: true, openWorld: true }),
  stop: service(
    'stop',
    'effect',
    object({ environmentId: string(64) }),
    'always',
    65536,
    { destructive: true, openWorld: true },
  ),
  start: service(
    'start',
    'effect',
    object({ environmentId: string(64) }),
    'always',
    65536,
    { destructive: false, openWorld: true },
  ),
  logs: service(
    'logs',
    'query',
    object(
      { environmentId: string(64), tail: integer(1, 2000), since: { type: 'string', maxLength: 64 } },
      ['environmentId'],
    ),
  ),
}

export const workflowRuntimeId = 'cicdworkflow'
export const workflowRuntimeCapability = {
  id: workflowRuntimeId,
  scope: 'profile',
  artifact: { kind: 'in-process' },
  healthPath: '/health',
  listeners: [],
  startupTimeoutMs: 10000,
  shutdownTimeoutMs: 5000,
  apiVersion: '1.0.0',
  requires: [],
}

export const initialEnvironment = {
  id: 'local',
  name: '本地预览',
  host: 'local',
  bind: '127.0.0.1',
  port: 18080,
  containerPort: 8080,
  url: '',
  healthPath: '',
}

export const emptyWorkflowState = {
  revision: 0,
  workspaces: [],
  builds: [],
  images: [],
  workflows: [],
  environments: [initialEnvironment],
}

export const legacyWorkflowId = 'original'
