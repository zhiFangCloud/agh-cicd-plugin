// 流水线通知提醒定义、全局通知渠道类型与可编辑消息模板渲染（纯 JS 模块，前后端共用；请勿引入 node:* 模块）。

export const MAX_GLOBAL_NOTIFICATION_CHANNELS = 32
export const MAX_NOTIFICATION_TITLE_LENGTH = 200
export const MAX_NOTIFICATION_TEMPLATE_LENGTH = 8000
export const NOTIFICATION_SECRET_MASK = '••••••••'

export const NOTIFICATION_CHANNEL_DEFINITIONS = {
  wecom: {
    label: '企微机器人',
    icon: 'message-square',
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxx',
    hint: '企业微信群自定义机器人 Webhook 地址（HTTPS）',
    hosts: ['qyapi.weixin.qq.com'],
    hostsLabel: 'qyapi.weixin.qq.com',
    requireHttps: true,
    hasSignSecret: false,
    hasSecretToken: false,
  },
  dingtalk: {
    label: '钉钉机器人',
    icon: 'bot',
    placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=xxxx',
    hint: '钉钉群自定义机器人 Webhook 地址（HTTPS）',
    hosts: ['oapi.dingtalk.com', 'api.dingtalk.com'],
    hostsLabel: 'oapi.dingtalk.com / api.dingtalk.com',
    requireHttps: true,
    hasSignSecret: true,
    signLabel: '加签密钥（可选）',
    signPlaceholder: 'SEC...',
    signHint: '机器人开启加签安全设置时填写（SEC 开头）',
    hasSecretToken: false,
  },
  feishu: {
    label: '飞书机器人',
    icon: 'message-square',
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/xxxx',
    hint: '飞书或 Lark 群自定义机器人 Webhook 地址（HTTPS）',
    hosts: ['open.feishu.cn', 'open.larksuite.com'],
    hostsLabel: 'open.feishu.cn / open.larksuite.com',
    requireHttps: true,
    hasSignSecret: true,
    signLabel: '签名密钥（可选）',
    signPlaceholder: '选填签名校验密钥',
    signHint: '飞书机器人开启签名校验时填写',
    hasSecretToken: false,
  },
  webhook: {
    label: '自定义 Webhook',
    icon: 'globe',
    placeholder: 'https://ops.example.com/hooks/cicd',
    hint: '接收 POST JSON 通知载荷的 HTTP / HTTPS 地址',
    hosts: null,
    hostsLabel: '',
    requireHttps: false,
    hasSignSecret: false,
    hasSecretToken: true,
    tokenLabel: '校验令牌（可选）',
    tokenPlaceholder: '选填 X-Cicd-Token 校验令牌',
    tokenHint: '填写后将以 X-Cicd-Token 请求头随通知请求发送',
  },
}

export const NOTIFICATION_CHANNEL_TYPES = Object.keys(NOTIFICATION_CHANNEL_DEFINITIONS)

export const NOTIFICATION_EVENTS = [
  {
    key: 'started',
    label: '流水线开始',
    shortLabel: '开始',
    icon: 'play',
    tone: 'info',
    description: '触发流水线运行后立即发送启动提醒',
  },
  {
    key: 'running',
    label: '流水线运行',
    shortLabel: '运行',
    icon: 'activity',
    tone: 'info',
    description: '阶段开始推进或进入人工审批等待时发送运行进度提醒',
  },
  {
    key: 'succeeded',
    label: '流水线成功',
    shortLabel: '成功',
    icon: 'circle-check',
    tone: 'ok',
    description: '全部关键节点执行成功时发送完成耗时与统计汇总',
  },
  {
    key: 'failed',
    label: '流水线失败',
    shortLabel: '失败',
    icon: 'circle-alert',
    tone: 'bad',
    description: '代码准备或关键节点执行失败时发送故障节点与原因摘要',
  },
]

export const NOTIFICATION_EVENT_KEYS = NOTIFICATION_EVENTS.map((item) => item.key)

export const DEFAULT_NOTIFICATION_TEMPLATES = {
  started: {
    title: '【CI/CD 通知】{{pipelineName}} 开始执行',
    template: [
      '> **流水线**：{{pipelineName}}',
      '> **运行编号**：#{{shortRunId}}',
      '> **当前状态**：{{status}}',
      '> **编排规模**：{{stageCount}} 个阶段 / {{totalNodes}} 个节点',
      '> **触发时间**：{{time}}',
    ].join('\n'),
  },
  running: {
    title: '【CI/CD 通知】{{pipelineName}} 运行进展',
    template: [
      '> **流水线**：{{pipelineName}}',
      '> **运行编号**：#{{shortRunId}}',
      '> **当前状态**：{{status}}',
      '> **当前进展**：{{detail}}',
      '> **节点进度**：已完成 {{completedNodes}} / {{totalNodes}} 个节点',
      '> **更新时间**：{{time}}',
    ].join('\n'),
  },
  succeeded: {
    title: '【CI/CD 通知】{{pipelineName}} 执行成功',
    template: [
      '> **流水线**：{{pipelineName}}',
      '> **运行编号**：#{{shortRunId}}',
      '> **当前状态**：{{status}}',
      '> **节点统计**：成功 {{succeededNodes}} / 共 {{totalNodes}} 个节点',
      '> **总计耗时**：{{duration}}',
      '> **完成时间**：{{time}}',
    ].join('\n'),
  },
  failed: {
    title: '【CI/CD 通知】{{pipelineName}} 执行失败',
    template: [
      '> **流水线**：{{pipelineName}}',
      '> **运行编号**：#{{shortRunId}}',
      '> **当前状态**：{{status}}',
      '> **节点统计**：成功 {{succeededNodes}} · 失败 {{failedNodes}} / 共 {{totalNodes}} 个节点',
      '> **总计耗时**：{{duration}}',
      '> **失败原因**：{{error}}',
      '> **结束时间**：{{time}}',
    ].join('\n'),
  },
}

export const NOTIFICATION_TEMPLATE_VARIABLES = [
  { token: '{{pipelineName}}', label: '流水线名' },
  { token: '{{shortRunId}}', label: '短运行号' },
  { token: '{{runId}}', label: '完整运行 ID' },
  { token: '{{status}}', label: '当前状态' },
  { token: '{{detail}}', label: '运行进展' },
  { token: '{{stageCount}}', label: '阶段数' },
  { token: '{{totalNodes}}', label: '总节点数' },
  { token: '{{completedNodes}}', label: '已完成数' },
  { token: '{{succeededNodes}}', label: '成功节点数' },
  { token: '{{failedNodes}}', label: '失败节点数' },
  { token: '{{duration}}', label: '耗时' },
  { token: '{{error}}', label: '失败原因' },
  { token: '{{time}}', label: '时间' },
]

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function defaultNotificationEventConfig(eventKey) {
  const defaults = DEFAULT_NOTIFICATION_TEMPLATES[eventKey] ?? DEFAULT_NOTIFICATION_TEMPLATES.started
  return {
    enabled: false,
    channelIds: [],
    title: defaults.title,
    template: defaults.template,
  }
}

export function blankNotificationEvents() {
  return {
    started: defaultNotificationEventConfig('started'),
    running: defaultNotificationEventConfig('running'),
    succeeded: defaultNotificationEventConfig('succeeded'),
    failed: defaultNotificationEventConfig('failed'),
  }
}

export function blankNotifications() {
  return {
    events: blankNotificationEvents(),
  }
}

export function isEventTemplateCustomized(eventKey, eventCfg) {
  const defaults = DEFAULT_NOTIFICATION_TEMPLATES[eventKey]
  if (!defaults || !isObject(eventCfg)) return false
  const title = typeof eventCfg.title === 'string' && eventCfg.title.trim() ? eventCfg.title.trim() : defaults.title
  const template =
    typeof eventCfg.template === 'string' && eventCfg.template.trim() ? eventCfg.template.trim() : defaults.template
  return title !== defaults.title || template !== defaults.template
}

export function normalizeNotifications(input) {
  const source = isObject(input) ? input : {}
  const rawEvents = isObject(source.events) ? source.events : {}
  const events = blankNotificationEvents()
  for (const key of NOTIFICATION_EVENT_KEYS) {
    const defaults = DEFAULT_NOTIFICATION_TEMPLATES[key]
    const entry = isObject(rawEvents[key]) ? rawEvents[key] : {}
    const channelIds = Array.isArray(entry.channelIds)
      ? [...new Set(entry.channelIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))]
      : []
    const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : ''
    const rawTemplate = typeof entry.template === 'string' ? entry.template.replace(/\r\n/gu, '\n').trim() : ''
    events[key] = {
      enabled: Boolean(entry.enabled),
      channelIds,
      title: rawTitle || defaults.title,
      template: rawTemplate || defaults.template,
    }
  }
  return { events }
}

// 校验全局通知渠道配置（用于保存全局通知渠道时校验）。
export function validateGlobalNotificationChannel(channel) {
  const errors = []
  const name = typeof channel?.name === 'string' ? channel.name.trim() : ''
  if (!name) errors.push('请填写通知渠道名称')
  else if (name.length > 60) errors.push('通知渠道名称不能超过 60 个字符')

  const type = typeof channel?.type === 'string' ? channel.type.trim() : ''
  const def = NOTIFICATION_CHANNEL_DEFINITIONS[type]
  if (!def) {
    errors.push(`不支持的通知渠道类型「${type}」`)
    return errors
  }

  const webhook = typeof channel?.webhook === 'string' ? channel.webhook.trim() : ''
  if (!webhook) {
    errors.push('请填写 Webhook 地址')
  } else if (webhook.length > 2048) {
    errors.push('Webhook 地址不能超过 2048 个字符')
  } else if (/[\r\n\0]/u.test(webhook)) {
    errors.push('Webhook 地址不能包含换行符')
  } else if (webhook !== NOTIFICATION_SECRET_MASK) {
    let parsed = null
    try {
      parsed = new URL(webhook)
    } catch {
      parsed = null
    }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      errors.push('Webhook 地址必须是有效的 HTTP 或 HTTPS 地址')
    } else {
      if (def.requireHttps && parsed.protocol !== 'https:') {
        errors.push(`${def.label} Webhook 地址必须使用 HTTPS`)
      }
      if (def.hosts && !def.hosts.includes(parsed.hostname.toLowerCase())) {
        errors.push(`${def.label}必须是官方 Webhook 域名（${def.hostsLabel}）`)
      }
    }
  }

  const signSecret = typeof channel?.signSecret === 'string' ? channel.signSecret.trim() : ''
  if (signSecret.length > 1024) errors.push('加签/签名密钥不能超过 1024 个字符')
  if (/[\r\n\0]/u.test(signSecret)) errors.push('加签/签名密钥不能包含换行符')

  const secretToken = typeof channel?.secretToken === 'string' ? channel.secretToken.trim() : ''
  if (secretToken.length > 1024) errors.push('校验令牌不能超过 1024 个字符')
  if (/[\r\n\0]/u.test(secretToken)) errors.push('校验令牌不能包含换行符')

  return errors
}

// 校验流水线内的通知提醒规则与模板（knownChannels 为全局渠道列表；为 null 时仅做结构与非空引用校验）。
export function validateNotifications(notifications, addError, knownChannels = null) {
  const normalized = normalizeNotifications(notifications)
  const rawEvents = isObject(notifications?.events) ? notifications.events : {}
  const knownIds = Array.isArray(knownChannels) ? new Set(knownChannels.map((item) => item.id)) : null

  for (const event of NOTIFICATION_EVENTS) {
    const cfg = normalized.events[event.key]
    const rawEntry = isObject(rawEvents[event.key]) ? rawEvents[event.key] : {}
    const base = `notifications.events.${event.key}`

    if (typeof rawEntry.title === 'string' && rawEntry.title.trim().length > MAX_NOTIFICATION_TITLE_LENGTH) {
      addError(`${base}.title`, `「${event.label}」通知标题不能超过 ${MAX_NOTIFICATION_TITLE_LENGTH} 个字符`)
    }
    if (/[\r\n\0]/u.test(cfg.title)) {
      addError(`${base}.title`, `「${event.label}」通知标题不能包含换行符`)
    }
    if (typeof rawEntry.template === 'string' && rawEntry.template.trim().length > MAX_NOTIFICATION_TEMPLATE_LENGTH) {
      addError(`${base}.template`, `「${event.label}」通知模板不能超过 ${MAX_NOTIFICATION_TEMPLATE_LENGTH} 个字符`)
    }

    if (knownIds) {
      for (const id of cfg.channelIds) {
        if (!knownIds.has(id)) {
          addError(`${base}.channelIds`, `「${event.label}」引用的全局通知渠道「${id}」不存在或已删除`)
          break
        }
      }
    }
    if (cfg.enabled && cfg.channelIds.length === 0) {
      addError(`${base}.channelIds`, `已开启「${event.label}」通知提醒，请至少选择一个全局通知渠道`)
    }
  }
}

export function countEnabledNotificationEvents(notifications) {
  const events = notifications?.events
  if (!isObject(events)) return 0
  return NOTIFICATION_EVENT_KEYS.filter(
    (key) => Boolean(events[key]?.enabled) && Array.isArray(events[key]?.channelIds) && events[key].channelIds.length > 0,
  ).length
}

function formatDurationBrief(ms) {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) return '-'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`
}

function formatTimestamp(iso) {
  if (!iso) return '-'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime()) ? true : false) return String(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function interpolateNotificationTemplate(rawText, tokens, safeVars) {
  return String(rawText ?? '').replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/gu, (full, key) => {
    if (key.startsWith('vars.')) {
      const varName = key.slice(5)
      return Object.hasOwn(safeVars, varName) ? String(safeVars[varName]) : ''
    }
    return Object.hasOwn(tokens, key) ? String(tokens[key]) : full
  })
}

// 按事件配置（自定义或默认标题/模板）渲染最终推送消息，供运行时发送与前端实时预览共用。
export function buildNotificationMessage(eventKey, context = {}, eventConfig = null) {
  const defaults = DEFAULT_NOTIFICATION_TEMPLATES[eventKey] ?? DEFAULT_NOTIFICATION_TEMPLATES.started
  const pipelineName = context.pipelineName || '未命名流水线'
  const runId = context.runId || 'a1b2c3d4-e5f6'
  const shortRunId = String(runId).slice(0, 8)
  const stageCount = Number.isFinite(context.stageCount) ? context.stageCount : 2
  const totalNodes = Number.isFinite(context.totalNodes) ? context.totalNodes : 3
  const succeededNodes = Number.isFinite(context.succeededNodes) ? context.succeededNodes : totalNodes
  const failedNodes = Number.isFinite(context.failedNodes) ? context.failedNodes : 1
  const skippedNodes = Number.isFinite(context.skippedNodes) ? context.skippedNodes : 0
  const completedNodes = Number.isFinite(context.completedNodes) ? context.completedNodes : 1
  const timeText = formatTimestamp(context.timestamp || new Date().toISOString())
  const durationText = context.durationText || formatDurationBrief(context.durationMs ?? 12_400)
  const waitingApproval = Boolean(context.waitingApproval)

  let statusText = '运行中'
  if (eventKey === 'started') statusText = '已开始执行'
  else if (eventKey === 'running') statusText = waitingApproval ? '等待人工审批' : '运行中'
  else if (eventKey === 'succeeded') statusText = '执行成功'
  else if (eventKey === 'failed') statusText = '执行失败'

  const detail =
    context.detail ||
    (eventKey === 'running'
      ? waitingApproval
        ? '节点「人工审批」等待确认'
        : `进入阶段 1/${Math.max(1, stageCount)}`
      : statusText)
  const errorSummary =
    eventKey === 'failed'
      ? String(context.error || '节点执行返回非零退出码').trim().slice(0, 300)
      : String(context.error || '-').trim().slice(0, 300)

  const tokens = {
    event: eventKey,
    pipelineName,
    runId: String(runId),
    shortRunId,
    status: statusText,
    detail,
    stageCount: String(stageCount),
    totalNodes: String(totalNodes),
    completedNodes: String(completedNodes),
    succeededNodes: String(succeededNodes),
    failedNodes: String(failedNodes),
    skippedNodes: String(skippedNodes),
    duration: durationText,
    error: errorSummary,
    time: timeText,
  }
  const safeVars = isObject(context.vars) ? context.vars : {}

  const rawTitle =
    typeof eventConfig?.title === 'string' && eventConfig.title.trim() ? eventConfig.title.trim() : defaults.title
  const rawTemplate =
    typeof eventConfig?.template === 'string' && eventConfig.template.trim()
      ? eventConfig.template.replace(/\r\n/gu, '\n').trim()
      : defaults.template

  const title = interpolateNotificationTemplate(rawTitle, tokens, safeVars).replace(/[\r\n]+/gu, ' ').trim()
  const body = interpolateNotificationTemplate(rawTemplate, tokens, safeVars).trim()
  const bodyLines = body.split('\n')
  const plainBody = bodyLines.map((line) => line.replace(/^>\s*/u, '').replace(/\*\*(.*?)\*\*/gu, '$1')).join('\n')
  const markdown = body.startsWith('#') ? body : `### ${title}\n${body}`

  return {
    event: eventKey,
    title,
    statusText,
    body,
    lines: plainBody.split('\n').filter((line) => line.trim() !== ''),
    text: `${title}\n${plainBody}`,
    markdown,
  }
}
