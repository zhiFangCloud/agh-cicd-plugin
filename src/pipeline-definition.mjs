import { randomUUID } from 'node:crypto'
import { validateExpression } from './expression.mjs'
import { DEFAULT_APPROVAL_TIMEOUT_SECONDS, NODE_DEFINITIONS, NODE_TYPES } from './node-catalog.mjs'
import { normalizeNotifications, validateNotifications } from './pipeline-notifications.mjs'

export { DEFAULT_APPROVAL_TIMEOUT_SECONDS, NODE_DEFINITIONS, NODE_TYPES }

export const DEFAULT_NODE_TIMEOUT_SECONDS = 1200
export const MAX_NODE_TIMEOUT_SECONDS = 7200
export const MAX_PIPELINE_BYTES = 256 * 1024
export const MAX_NODES = 100
export const MAX_STAGES = 50
export const MAX_PARALLEL_NODES = 16
export const MAX_RUN_HISTORY = 30

export const TERMINAL_RUN_STATES = new Set(['succeeded', 'failed', 'cancelled', 'unknown'])

const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/u
const absolutePathPattern = /^(?:[a-z]:[\\/]|[\\/])/iu
const relativeSafePath = (value) =>
  !value.startsWith('/') &&
  !value.startsWith('\\') &&
  !/^[a-z]:/iu.test(value) &&
  !value.split(/[\\/]/u).includes('..')
const relativeSafeFilePath = (value) =>
  Boolean(value) &&
  value !== '.' &&
  !/[\\/]$/u.test(value) &&
  relativeSafePath(value)
const cosSlugPattern = /^[a-z0-9][a-z0-9-]{1,126}$/u
const imageNamePattern = /^[a-z0-9][a-z0-9._/-]*$/u
const tagPattern = /^[\w][\w.-]{0,127}$/u
const imageRefPattern =
  /^(?:[a-z0-9][a-z0-9.-]*(?::[1-9]\d{0,4})?\/)?(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*\/)*[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/u
const text = (value, maxLength) => (typeof value === 'string' ? value.trim().slice(0, maxLength) : '')
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const headerNamePattern = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u

function validHttpUrl(value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
}

function nodeDefaults(type) {
  return clone(NODE_DEFINITIONS[type]?.defaults ?? {})
}

function normalizeNode(node, index) {
  const type = typeof node?.type === 'string' ? node.type.trim() : ''
  const params = { ...nodeDefaults(type), ...(isObject(node?.params) ? node.params : {}) }
  return {
    id:
      typeof node?.id === 'string' && node.id.trim()
        ? node.id.trim()
        : `node_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    name: text(node?.name, 100) || `节点 ${index + 1}`,
    type,
    params,
    dependsOn: Array.isArray(node?.dependsOn)
      ? [...new Set(node.dependsOn.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean))]
      : [],
    when: text(node?.when, 1024),
    timeoutSeconds:
      node?.timeoutSeconds === undefined || node?.timeoutSeconds === null || node?.timeoutSeconds === ''
        ? DEFAULT_NODE_TIMEOUT_SECONDS
        : Number(node.timeoutSeconds),
    retry: {
      maxAttempts:
        node?.retry?.maxAttempts === undefined || node?.retry?.maxAttempts === ''
          ? 1
          : Number(node.retry.maxAttempts),
      intervalSeconds:
        node?.retry?.intervalSeconds === undefined || node?.retry?.intervalSeconds === ''
          ? 0
          : Number(node.retry.intervalSeconds),
    },
    continueOnError: Boolean(node?.continueOnError),
  }
}

function normalizeSource(source) {
  const kind = typeof source?.kind === 'string' ? source.kind.trim() : 'none'
  return {
    kind,
    directory: text(source?.directory, 1024),
    repository: text(source?.repository, 512),
    ref: text(source?.ref, 128) || 'main',
  }
}

export function normalizePipeline(input) {
  const source = isObject(input) ? input : {}
  return {
    ...(typeof source.id === 'string' && source.id ? { id: source.id } : {}),
    ...(typeof source.revision === 'number' ? { revision: source.revision } : {}),
    name: text(source.name, 100),
    description: text(source.description, 500),
    source: normalizeSource(source.source),
    maxParallelNodes:
      source.maxParallelNodes === undefined || source.maxParallelNodes === null || source.maxParallelNodes === ''
        ? 4
        : Number(source.maxParallelNodes),
    variables: Array.isArray(source.variables)
      ? source.variables.map((variable) => ({
          name: text(variable?.name, 64),
          value: variable?.value === undefined || variable?.value === null ? '' : String(variable.value),
          secret: Boolean(variable?.secret),
        }))
      : [],
    stages: Array.isArray(source.stages)
      ? source.stages.map((stage) => ({
          name: text(stage?.name, 100),
          nodes: Array.isArray(stage?.nodes) ? stage.nodes.map(normalizeNode) : [],
        }))
      : [],
    notifications: normalizeNotifications(source.notifications),
  }
}

function expressionFieldValid(value) {
  if (typeof value !== 'string') return true
  for (const match of value.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)) {
    const checked = validateExpression(match[1])
    if (!checked.ok) return false
  }
  return true
}

function validateNodeParams(node, addError) {
  const { type, params } = node
  if (!NODE_DEFINITIONS[type]) {
    addError('params', `不支持的节点类型「${type}」`)
    return
  }
  const stringField = (key, max, required = false) => {
    const value = params[key]
    const label = NODE_DEFINITIONS[type].fields.find((field) => field.key === key)?.label ?? key
    if (value === undefined || value === null || String(value).trim() === '') {
      if (required) addError(`params.${key}`, `请填写${label}`)
      return ''
    }
    const result = String(value)
    if (result.length > max) addError(`params.${key}`, `${label}不能超过 ${max} 个字符`)
    return result.trim()
  }
  const checkExpr = (key) => {
    if (!expressionFieldValid(params[key])) addError(`params.${key}`, '包含无效的 ${{ }} 表达式')
  }

  if (type === 'script') {
    const shell = stringField('shell', 16) || 'auto'
    if (!['auto', 'cmd', 'powershell', 'bash'].includes(shell)) addError('params.shell', '不支持的 Shell 类型')
    stringField('script', 16384, true)
    const cwd = stringField('cwd', 1024)
    if (/[\r\n\0]/u.test(cwd)) addError('params.cwd', '工作目录不能包含换行符')
  } else if (type === 'docker') {
    const mode = stringField('mode', 16) || 'commands'
    if (!['commands', 'build', 'push'].includes(mode)) addError('params.mode', '执行方式必须是 commands、build 或 push')
    const projectDir = stringField('projectDir', 1024, true)
    if (/[\r\n\0]/u.test(projectDir)) addError('params.projectDir', '项目目录不能包含换行符')
    if (mode === 'commands') {
      stringField('commands', 16384, true)
    } else if (mode === 'build') {
      const context = stringField('context', 512) || '.'
      if (!relativeSafePath(context)) addError('params.context', '构建上下文必须是项目目录内的相对路径')
      const dockerfile = stringField('dockerfile', 512) || 'Dockerfile'
      if (!relativeSafePath(dockerfile)) addError('params.dockerfile', 'Dockerfile 路径必须是项目目录内的相对路径')
      const imageName = stringField('imageName', 200) || 'app'
      if (!imageNamePattern.test(imageName)) addError('params.imageName', '请输入有效的镜像名称，例如 app 或 localhost:5000/app')
      const tag = stringField('tag', 128) || 'latest'
      if (!tag.includes('${{') && !tagPattern.test(tag)) addError('params.tag', '请输入有效的镜像标签')
      checkExpr('tag')
    } else {
      stringField('sourceImage', 512)
      checkExpr('sourceImage')
      const target = stringField('targetImage', 512, true)
      if (target && !target.includes('${{') && !imageRefPattern.test(target))
        addError('params.targetImage', '请输入有效的目标镜像地址，例如 registry/app:latest')
      checkExpr('targetImage')
    }
  } else if (type === 'runner') {
    stringField('runnerId', 128, true)
    stringField('script', 16384, true)
    const workdir = stringField('workdir', 256)
    if (workdir && (/[\r\n\0]/u.test(workdir) || workdir.split('/').includes('..')))
      addError('params.workdir', '工作目录不能包含换行或 ..')
    else if (workdir && !workdir.startsWith('/') && !relativeSafePath(workdir))
      addError('params.workdir', '工作目录必须是相对路径或 Linux 绝对路径')
  } else if (type === 'deploy') {
    stringField('host', 255, true)
    const name = stringField('name', 100)
    if (/[\r\n\0]/u.test(name)) addError('params.name', '服务名称不能包含换行符')
    stringField('image', 512)
    checkExpr('image')
    const bind = stringField('bind', 16) || '127.0.0.1'
    if (!['127.0.0.1', '0.0.0.0'].includes(bind)) addError('params.bind', '绑定地址只能是 127.0.0.1 或 0.0.0.0')
    const port = Number(params.port ?? 18080)
    if (!Number.isInteger(port) || port < 1 || port > 65535) addError('params.port', '对外端口必须是 1–65535 的整数')
    const containerPort = Number(params.containerPort ?? 8080)
    if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535)
      addError('params.containerPort', '容器端口必须是 1–65535 的整数')
    const url = stringField('url', 512)
    if (url && !url.includes('${{')) {
      let parsed
      try {
        parsed = new URL(url)
      } catch {
        parsed = null
      }
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
        addError('params.url', '访问地址必须是有效的 HTTP 或 HTTPS 地址')
    }
    checkExpr('url')
    const healthPath = stringField('healthPath', 256)
    if (healthPath && !healthPath.includes('${{') && !/^\/(?!\/)[\w./~%?&=+-]*$/u.test(healthPath))
      addError('params.healthPath', '健康检查路径必须以 / 开头，例如 /health')
    checkExpr('healthPath')
  } else if (type === 'http') {
    const method = stringField('method', 10).toUpperCase() || 'GET'
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method))
      addError('params.method', '不支持的请求方法')
    const url = stringField('url', 2048, true)
    if (/[\r\n\0]/u.test(url)) addError('params.url', '请求地址不能包含换行符')
    if (url && !url.includes('${{') && !validHttpUrl(url))
      addError('params.url', '请求地址必须是有效的 HTTP 或 HTTPS 地址')
    checkExpr('url')
    const headers = stringField('headers', 16384)
    if (headers) {
      for (const [index, line] of headers
        .split(/\r?\n/u)
        .map((item) => item.trim())
        .filter(Boolean)
        .entries()) {
        const separator = line.indexOf(':')
        if (separator <= 0) {
          addError('params.headers', `请求头第 ${index + 1} 行格式应为 Key: Value`)
          break
        }
        const name = line.slice(0, separator).trim()
        if (!headerNamePattern.test(name)) {
          addError('params.headers', `请求头名称无效：${name.slice(0, 60)}`)
          break
        }
      }
    }
    checkExpr('headers')
    stringField('body', 32768)
    checkExpr('body')
  } else if (type === 'feishu') {
    const webhook = stringField('webhook', 2048, true)
    if (/[\r\n\0]/u.test(webhook)) addError('params.webhook', 'Webhook 地址不能包含换行符')
    if (webhook && !webhook.includes('${{') && !validHttpUrl(webhook))
      addError('params.webhook', 'Webhook 地址必须是有效的 HTTP 或 HTTPS 地址')
    checkExpr('webhook')
    const msgType = stringField('msgType', 16) || 'text'
    if (!['text', 'post'].includes(msgType)) addError('params.msgType', '消息类型必须是 text 或 post')
    stringField('title', 200)
    checkExpr('title')
    stringField('message', 16384, true)
    checkExpr('message')
    const signSecret = stringField('signSecret', 1024)
    if (/[\r\n\0]/u.test(signSecret)) addError('params.signSecret', '签名密钥不能包含换行符')
    checkExpr('signSecret')
  } else if (type === 'file_write') {
    const filePath = stringField('filePath', 512, true)
    if (/[\r\n\0]/u.test(filePath)) addError('params.filePath', '文件名称不能包含换行符')
    else if (filePath && !filePath.includes('${{') && !relativeSafeFilePath(filePath))
      addError('params.filePath', '文件名称必须是项目目录内的相对文件路径，不能包含 ..')
    checkExpr('filePath')
    stringField('content', 131072)
    checkExpr('content')
    const projectDir = stringField('projectDir', 1024)
    if (/[\r\n\0]/u.test(projectDir)) addError('params.projectDir', '项目目录不能包含换行符')
    checkExpr('projectDir')
  } else if (type === 'file_read') {
    const filePath = stringField('filePath', 512, true)
    if (/[\r\n\0]/u.test(filePath)) addError('params.filePath', '文件名称不能包含换行符')
    else if (filePath && !filePath.includes('${{') && !relativeSafeFilePath(filePath))
      addError('params.filePath', '文件名称必须是项目目录内的相对文件路径，不能包含 ..')
    checkExpr('filePath')
    const sourceType = stringField('sourceType', 16) || 'local'
    if (!['local', 'url'].includes(sourceType)) addError('params.sourceType', '读取来源必须是 local 或 url')
    if (sourceType === 'local') {
      const sourcePath = stringField('sourcePath', 1024, true)
      if (/[\r\n\0]/u.test(sourcePath)) addError('params.sourcePath', '宿主机文件路径不能包含换行符')
      checkExpr('sourcePath')
    } else if (sourceType === 'url') {
      const sourceUrl = stringField('sourceUrl', 2048, true)
      if (/[\r\n\0]/u.test(sourceUrl)) addError('params.sourceUrl', '网络文件地址不能包含换行符')
      if (sourceUrl && !sourceUrl.includes('${{') && !validHttpUrl(sourceUrl))
        addError('params.sourceUrl', '网络文件地址必须是有效的 HTTP 或 HTTPS 地址')
      checkExpr('sourceUrl')
    }
    const projectDir = stringField('projectDir', 1024)
    if (/[\r\n\0]/u.test(projectDir)) addError('params.projectDir', '项目目录不能包含换行符')
    checkExpr('projectDir')
  } else if (type === 'cos') {
    const action = stringField('action', 16) || 'upload'
    if (!['upload', 'download'].includes(action)) addError('params.action', '操作类型必须是 upload 或 download')
    const region = stringField('region', 64, true)
    if (/[\r\n\0]/u.test(region)) addError('params.region', '所属地域不能包含换行符')
    else if (region && !region.includes('${{') && !cosSlugPattern.test(region))
      addError('params.region', '请输入有效的 COS 地域标识，例如 ap-guangzhou')
    checkExpr('region')
    const bucket = stringField('bucket', 128, true)
    if (/[\r\n\0]/u.test(bucket)) addError('params.bucket', '存储桶不能包含换行符')
    else if (bucket && !bucket.includes('${{') && !cosSlugPattern.test(bucket))
      addError('params.bucket', '请输入有效的 COS 存储桶名称，例如 examplebucket-1250000000')
    checkExpr('bucket')
    const secretId = stringField('secretId', 256, true)
    if (/[\r\n\0]/u.test(secretId)) addError('params.secretId', 'SecretId 不能包含换行符')
    checkExpr('secretId')
    const secretKey = stringField('secretKey', 256, true)
    if (/[\r\n\0]/u.test(secretKey)) addError('params.secretKey', 'SecretKey 不能包含换行符')
    checkExpr('secretKey')
    const objectKey = stringField('objectKey', 1024, true)
    if (/[\r\n\0]/u.test(objectKey)) addError('params.objectKey', 'COS 对象路径不能包含换行符')
    else if (objectKey && !objectKey.includes('${{') && objectKey.split('/').includes('..'))
      addError('params.objectKey', 'COS 对象路径不能包含 ..')
    checkExpr('objectKey')
    const localPath = stringField('localPath', 512, true)
    if (/[\r\n\0]/u.test(localPath)) addError('params.localPath', '项目内文件路径不能包含换行符')
    else if (localPath && !localPath.includes('${{') && !relativeSafeFilePath(localPath))
      addError('params.localPath', '项目内文件路径必须是项目目录内的相对文件路径，不能包含 ..')
    checkExpr('localPath')
    const projectDir = stringField('projectDir', 1024)
    if (/[\r\n\0]/u.test(projectDir)) addError('params.projectDir', '项目目录不能包含换行符')
    checkExpr('projectDir')
  } else if (type === 'wecom') {
    const webhook = stringField('webhook', 2048, true)
    if (/[\r\n\0]/u.test(webhook)) addError('params.webhook', 'Webhook 地址不能包含换行符')
    if (webhook && !webhook.includes('${{') && !validHttpUrl(webhook))
      addError('params.webhook', 'Webhook 地址必须是有效的 HTTP 或 HTTPS 地址')
    checkExpr('webhook')
    const msgType = stringField('msgType', 16) || 'text'
    if (!['text', 'markdown'].includes(msgType)) addError('params.msgType', '消息类型必须是 text 或 markdown')
    stringField('message', 16384, true)
    checkExpr('message')
  } else if (type === 'dingtalk') {
    const webhook = stringField('webhook', 2048, true)
    if (/[\r\n\0]/u.test(webhook)) addError('params.webhook', 'Webhook 地址不能包含换行符')
    if (webhook && !webhook.includes('${{') && !validHttpUrl(webhook))
      addError('params.webhook', 'Webhook 地址必须是有效的 HTTP 或 HTTPS 地址')
    checkExpr('webhook')
    const msgType = stringField('msgType', 16) || 'text'
    if (!['text', 'markdown'].includes(msgType)) addError('params.msgType', '消息类型必须是 text 或 markdown')
    stringField('title', 200)
    checkExpr('title')
    stringField('message', 16384, true)
    checkExpr('message')
    const signSecret = stringField('signSecret', 1024)
    if (/[\r\n\0]/u.test(signSecret)) addError('params.signSecret', '加签密钥不能包含换行符')
    checkExpr('signSecret')
  } else if (type === 'approval') {
    stringField('message', 1000)
    const timeout = Number(params.timeoutSeconds ?? DEFAULT_APPROVAL_TIMEOUT_SECONDS)
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > 86400)
      addError('params.timeoutSeconds', '超时时间必须是 0–86400 之间的整数')
    if (!['reject', 'cancel'].includes(params.timeoutAction ?? 'reject'))
      addError('params.timeoutAction', '超时处理必须是 reject 或 cancel')
  }
}

// 校验并编译流水线：返回规范化定义、错误列表与带有效依赖关系的节点列表。
// 默认依赖：阶段内节点按列表顺序串行（后一节点依赖前一节点）；
// 某阶段首个节点依赖上一阶段的全部节点；显式 dependsOn 覆盖默认规则。
function effectiveDependsOn(node, pipeline) {
  if (node.dependsOn.length) return node.dependsOn
  const stage = pipeline.stages[node.stageIndex]
  const index = stage.nodes.findIndex((item) => item.id === node.id)
  if (index > 0) return [stage.nodes[index - 1].id]
  if (node.stageIndex === 0) return []
  return pipeline.stages[node.stageIndex - 1].nodes.map((item) => item.id)
}

export function compilePipeline(input, resources = {}) {
  const pipeline = normalizePipeline(input)
  const errors = []
  const add = (path, message) => errors.push({ path, message })
  const runners = Array.isArray(resources.runners) ? resources.runners : null
  const runnerIds = new Set((runners ?? []).map((runner) => runner.id))

  if (!pipeline.name) add('name', '请填写流水线名称')
  if (pipeline.description.length > 500) add('description', '描述不能超过 500 个字符')
  if (
    !Number.isInteger(pipeline.maxParallelNodes) ||
    pipeline.maxParallelNodes < 1 ||
    pipeline.maxParallelNodes > MAX_PARALLEL_NODES
  )
    add('maxParallelNodes', `最大并行节点数必须是 1–${MAX_PARALLEL_NODES} 之间的整数`)

  const source = pipeline.source
  if (!['none', 'local', 'github'].includes(source.kind)) add('source.kind', '代码来源类型无效')
  if (source.kind === 'local') {
    if (!source.directory) add('source.directory', '请填写本地项目目录')
    else if (!absolutePathPattern.test(source.directory)) add('source.directory', '本地项目目录必须是绝对路径')
  } else if (source.kind === 'github') {
    if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u.test(source.repository))
      add('source.repository', '请输入 GitHub 仓库的 HTTPS 地址')
    if (!/^[\w][\w./-]{0,127}$/u.test(source.ref)) add('source.ref', '请输入有效的分支或标签')
  }

  if (pipeline.variables.length > 32) add('variables', '变量不能超过 32 个')
  const variableNames = new Set()
  pipeline.variables.forEach((variable, index) => {
    if (!identifier.test(variable.name))
      add(`variables[${index}].name`, '变量名只能包含字母、数字和下划线，且不能以数字开头')
    else if (variableNames.has(variable.name)) add(`variables[${index}].name`, `变量「${variable.name}」重复`)
    variableNames.add(variable.name)
    if (variable.value.length > 4000) add(`variables[${index}].value`, '变量值不能超过 4000 个字符')
  })

  if (!pipeline.stages.length) add('stages', '至少需要定义一个阶段')
  if (pipeline.stages.length > MAX_STAGES) add('stages', `阶段不能超过 ${MAX_STAGES} 个`)

  const stageNames = new Set()
  const nodeNames = new Set()
  const nodeIds = new Set()
  let nodeCount = 0

  pipeline.stages.forEach((stage, stageIndex) => {
    const stagePath = `stages[${stageIndex}]`
    if (!stage.name) add(`${stagePath}.name`, '请填写阶段名称')
    else if (stageNames.has(stage.name)) add(`${stagePath}.name`, `阶段名称「${stage.name}」重复`)
    stageNames.add(stage.name)
    if (!stage.nodes.length) add(`${stagePath}.nodes`, '阶段内至少需要一个节点')

    stage.nodes.forEach((node, nodeIndex) => {
      nodeCount += 1
      const nodePath = `${stagePath}.nodes[${nodeIndex}]`
      if (!node.name) add(`${nodePath}.name`, '请填写节点名称')
      else if (nodeNames.has(node.name)) add(`${nodePath}.name`, `节点名称「${node.name}」重复`)
      nodeNames.add(node.name)
      if (nodeIds.has(node.id)) add(`${nodePath}.id`, '节点标识重复')
      nodeIds.add(node.id)
      if (!NODE_DEFINITIONS[node.type] && node.type) add(`${nodePath}.type`, `不支持的节点类型「${node.type}」`)
      if (!Number.isInteger(node.timeoutSeconds) || node.timeoutSeconds < 1 || node.timeoutSeconds > MAX_NODE_TIMEOUT_SECONDS)
        add(`${nodePath}.timeoutSeconds`, `节点超时必须是 1–${MAX_NODE_TIMEOUT_SECONDS} 秒的整数`)
      if (!Number.isInteger(node.retry.maxAttempts) || node.retry.maxAttempts < 1 || node.retry.maxAttempts > 5)
        add(`${nodePath}.retry.maxAttempts`, '重试次数必须是 1–5 的整数')
      if (!Number.isInteger(node.retry.intervalSeconds) || node.retry.intervalSeconds < 0 || node.retry.intervalSeconds > 300)
        add(`${nodePath}.retry.intervalSeconds`, '重试间隔必须是 0–300 秒的整数')
      if (node.when) {
        const checked = validateExpression(node.when)
        if (!checked.ok) add(`${nodePath}.when`, `条件表达式无效：${checked.error}`)
      }
      validateNodeParams(node, (suffix, message) => add(`${nodePath}.${suffix}`, message))
      if (node.type === 'runner' && runners && node.params.runnerId && !runnerIds.has(String(node.params.runnerId)))
        add(`${nodePath}.params.runnerId`, `Runner「${node.params.runnerId}」不存在或已删除`)
      if (
        node.type === 'deploy' &&
        runners &&
        node.params.host &&
        node.params.host !== 'local' &&
        !String(node.params.host).includes('${{') &&
        !runnerIds.has(String(node.params.host))
      )
        add(`${nodePath}.params.host`, `Runner「${node.params.host}」不存在或已删除`)
    })
  })
  if (nodeCount > MAX_NODES) add('stages', `节点总数不能超过 ${MAX_NODES} 个`)

  const notificationChannels = Array.isArray(resources.notificationChannels) ? resources.notificationChannels : null
  validateNotifications(input?.notifications, add, notificationChannels)

  const flatNodes = pipeline.stages.flatMap((stage, stageIndex) =>
    stage.nodes.map((node) => ({ ...node, stageIndex, stageName: stage.name })),
  )
  const byId = new Map(flatNodes.map((node) => [node.id, node]))
  if (byId.size === flatNodes.length) {
    flatNodes.forEach((node) => {
      const stage = pipeline.stages[node.stageIndex]
      const nodeIndex = stage.nodes.findIndex((item) => item.id === node.id)
      const nodePath = `stages[${node.stageIndex}].nodes[${nodeIndex}]`
      for (const dep of node.dependsOn) {
        if (dep === node.id) add(`${nodePath}.dependsOn`, '节点不能依赖自己')
        else if (!byId.has(dep)) add(`${nodePath}.dependsOn`, '依赖的节点不存在')
      }
    })
    if (!errors.some((error) => error.path.endsWith('.dependsOn'))) {
      const effective = new Map(flatNodes.map((node) => [node.id, effectiveDependsOn(node, pipeline)]))
      const state = new Map()
      const stack = []
      let cycleReported = false
      const visit = (id) => {
        if (cycleReported) return
        if (state.get(id) === 2) return
        if (state.get(id) === 1) {
          const names = [...stack.slice(stack.indexOf(id)), id].map((item) => byId.get(item)?.name ?? item)
          add('stages', `节点依赖存在环：${names.join(' → ')}`)
          cycleReported = true
          return
        }
        state.set(id, 1)
        stack.push(id)
        for (const dep of effective.get(id) ?? []) visit(dep)
        stack.pop()
        state.set(id, 2)
      }
      for (const node of flatNodes) visit(node.id)
    }
  }

  if (Buffer.byteLength(JSON.stringify(pipeline), 'utf8') > MAX_PIPELINE_BYTES)
    add('stages', `流水线定义超过 ${MAX_PIPELINE_BYTES / 1024} KiB 上限`)

  if (errors.length) return { pipeline, errors, nodes: [], graph: null }

  const effective = new Map(flatNodes.map((node) => [node.id, effectiveDependsOn(node, pipeline)]))
  const nodes = flatNodes.map((node) => ({ ...node, dependsOn: effective.get(node.id) ?? [] }))
  return {
    pipeline,
    errors,
    nodes,
    graph: { nodes: nodes.map((node) => ({ id: node.id, dependsOn: node.dependsOn })) },
  }
}

export function validatePipeline(input, resources = {}) {
  return compilePipeline(input, resources).errors
}
