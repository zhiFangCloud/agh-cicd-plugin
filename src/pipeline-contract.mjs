// 服务契约：同时用于插件运行时注册与 package.json 清单生成，保证两处完全一致。

const str = (min = 1, max = 512) => ({ type: 'string', minLength: min, maxLength: max })
const optionalStr = (max = 1024) => ({ type: 'string', maxLength: max })
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const bool = () => ({ type: 'boolean' })
const looseObject = () => ({ type: 'object', additionalProperties: true })
const object = (properties = {}, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

function service(name, kind, inputSchema, options = {}) {
  const {
    timeoutMs = 30_000,
    maxResultBytes = 65_536,
    approval = 'always',
    destructive = false,
    openWorld = false,
  } = options
  return {
    name: `cicd.${name}`,
    scope: 'profile',
    kind,
    inputSchema,
    outputSchema: { type: 'object', additionalProperties: true },
    timeoutMs,
    maxResultBytes,
    ...(kind === 'effect'
      ? {
          effectPolicy: {
            isDestructive: destructive,
            isOpenWorld: openWorld,
            replay: 'never',
            requiresApproval: approval,
            approvalScopes: [],
          },
        }
      : {}),
  }
}

export const PIPELINE_SERVICES = [
  service('state', 'query', object({}), { maxResultBytes: 262_144 }),
  service('pipeline.get', 'query', object({ id: str(1, 128) })),
  service('pipeline.validate', 'query', object({ pipeline: looseObject() }), { maxResultBytes: 131_072 }),
  service(
    'pipeline.save',
    'effect',
    object({ pipeline: looseObject() }),
    { approval: 'always', destructive: false, openWorld: false, maxResultBytes: 131_072 },
  ),
  service('pipeline.delete', 'effect', object({ id: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: false,
  }),
  service(
    'pipeline.run',
    'effect',
    object({
      pipelineId: str(1, 128),
      variables: { type: 'object', additionalProperties: { type: 'string' } },
    }, ['pipelineId']),
    { approval: 'always', destructive: true, openWorld: true },
  ),
  service('run.status', 'query', object({ runId: str(1, 128) }), { maxResultBytes: 1_048_576 }),
  service('run.list', 'query', object({ limit: int(1, 100) }), { maxResultBytes: 262_144 }),
  service('run.cancel', 'effect', object({ runId: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: true,
  }),
  service(
    'run.approve',
    'effect',
    object({
      runId: str(1, 128),
      approvalId: str(1, 128),
      decision: { type: 'string', enum: ['approve', 'reject'] },
      note: optionalStr(500),
    }, ['runId', 'approvalId', 'decision']),
    { approval: 'always', destructive: false, openWorld: true },
  ),
  service('runner.save', 'effect', object({ runner: looseObject() }), {
    approval: 'always',
    destructive: true,
    openWorld: false,
  }),
  service('runner.delete', 'effect', object({ id: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: false,
  }),
  service(
    'runner.test',
    'effect',
    object({
      runner: looseObject(),
      expectedFingerprint: optionalStr(128),
      expectedJumpFingerprint: optionalStr(128),
    }, ['runner']),
    { approval: 'always', destructive: false, openWorld: true },
  ),
  service('environment.save', 'effect', object({ environment: looseObject() }), {
    approval: 'always',
    destructive: false,
    openWorld: false,
  }),
  service('environment.delete', 'effect', object({ id: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: true,
  }),
  service('deployment.list', 'query', object({ refresh: bool() }), { maxResultBytes: 131_072 }),
  service('deployment.stop', 'effect', object({ environmentId: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: true,
  }),
  service('deployment.start', 'effect', object({ environmentId: str(1, 128) }), {
    approval: 'always',
    destructive: false,
    openWorld: true,
  }),
  service(
    'deployment.logs',
    'query',
    object({ environmentId: str(1, 128), tail: int(1, 2000), since: optionalStr(64) }, ['environmentId']),
    { maxResultBytes: 131_072 },
  ),
  service('deployment.history', 'query', object({ environmentId: str(1, 128) }), { maxResultBytes: 131_072 }),
  service(
    'deployment.rollback',
    'effect',
    object({ environmentId: str(1, 128), deploymentId: str(1, 128) }),
    { approval: 'always', destructive: true, openWorld: true },
  ),
  service('deployment.health', 'query', object({ environmentId: str(1, 128) }), {
    maxResultBytes: 131_072,
  }),
  service('notificationChannel.save', 'effect', object({ channel: looseObject() }), {
    approval: 'always',
    destructive: false,
    openWorld: false,
  }),
  service('notificationChannel.delete', 'effect', object({ id: str(1, 128) }), {
    approval: 'always',
    destructive: true,
    openWorld: false,
  }),
]

export const PIPELINE_SERVICE_NAMES = PIPELINE_SERVICES.map((item) => item.name)

export const PIPELINE_RUNTIME_ID = 'cicdpipeline'

export const PIPELINE_TOOL_NAMES = [
  'cicd_pipeline_list',
  'cicd_pipeline_get',
  'cicd_pipeline_validate',
  'cicd_pipeline_save',
  'cicd_pipeline_delete',
  'cicd_pipeline_run',
  'cicd_run_status',
  'cicd_run_wait',
  'cicd_run_logs',
  'cicd_run_cancel',
  'cicd_run_approve',
  'cicd_runner_list',
  'cicd_environment_list',
  'cicd_deployment_list',
  'cicd_deployment_history',
  'cicd_deployment_health',
  'cicd_deployment_stop',
  'cicd_deployment_start',
  'cicd_deployment_rollback',
]
