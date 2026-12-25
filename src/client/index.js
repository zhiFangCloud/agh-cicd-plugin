import {
  Button,
  ConfirmDialog,
  Dialog,
  Disclosure,
  Field,
  Icon,
  Select,
  SettingsInput,
  SettingsTextArea,
  Switch,
  Tag,
} from '@agnes/web-ui'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { NODE_DEFINITIONS, NODE_GROUPS, NODE_TYPES } from '../node-catalog.mjs'
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  MAX_GLOBAL_NOTIFICATION_CHANNELS,
  NOTIFICATION_CHANNEL_DEFINITIONS,
  NOTIFICATION_CHANNEL_TYPES,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_KEYS,
  NOTIFICATION_TEMPLATE_VARIABLES,
  blankNotifications,
  buildNotificationMessage,
  countEnabledNotificationEvents,
  isEventTemplateCustomized,
  normalizeNotifications,
} from '../pipeline-notifications.mjs'
import { layoutRunGraph, runGraphEdgeAnimated } from '../run-graph-layout.mjs'

const h = React.createElement
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clone = (value) => JSON.parse(JSON.stringify(value))
const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? `id_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`
const errorText = (error) => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string') return error.message
    if (typeof error.error === 'string') return error.error
    if (error.error && typeof error.error.message === 'string') return error.error.message
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error)
}

const STATE_LABEL = {
  pending: '等待',
  running: '运行中',
  waiting_approval: '等待审批',
  succeeded: '成功',
  failed: '失败',
  skipped: '跳过',
  cancelled: '已取消',
  unknown: '待核对',
}
const STATE_TONE = {
  pending: 'warn',
  running: 'info',
  waiting_approval: 'warn',
  succeeded: 'info',
  failed: 'bad',
  skipped: 'warn',
  cancelled: 'warn',
  unknown: 'warn',
}
const APPROVAL_LABEL = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已拒绝',
  timeout: '已超时',
  cancelled: '已取消',
}
const NOTIFICATION_EVENT_LABEL = Object.fromEntries(NOTIFICATION_EVENTS.map((item) => [item.key, item.label]))
const NODE_TYPE_LABEL = Object.fromEntries(NODE_TYPES.map((type) => [type, NODE_DEFINITIONS[type].label]))
const NODE_TYPE_ACCENT = {
  script: 'var(--pl-type-script)',
  runner: 'var(--pl-type-runner)',
  docker: 'var(--pl-type-docker)',
  file_write: 'var(--pl-type-file-write)',
  file_read: 'var(--pl-type-file-read)',
  cos: 'var(--pl-type-cos)',
  deploy: 'var(--pl-type-deploy)',
  approval: 'var(--pl-type-approval)',
  http: 'var(--pl-type-http)',
  feishu: 'var(--pl-type-feishu)',
  wecom: 'var(--pl-type-wecom)',
  dingtalk: 'var(--pl-type-dingtalk)',
}
const RUN_TERMINAL_STATES = new Set(['succeeded', 'failed', 'cancelled', 'unknown'])
const isRunActive = (state) => !state || !RUN_TERMINAL_STATES.has(state)

function StudioBrandMark() {
  return h(
    'svg',
    { width: 30, height: 30, viewBox: '0 0 32 32', fill: 'none', 'aria-hidden': 'true', className: 'pl-brand-mark' },
    h(
      'defs',
      null,
      h(
        'linearGradient',
        { id: 'pl-studio-logo-grad', x1: '0', y1: '0', x2: '1', y2: '1' },
        h('stop', { offset: '0%', stopColor: '#52f3ff' }),
        h('stop', { offset: '100%', stopColor: '#7573ff' }),
      ),
    ),
    h('path', {
      d: 'M2 22l14 7.5L30 22M2 15l14 7.5L30 15',
      stroke: 'url(#pl-studio-logo-grad)',
      strokeWidth: '3.2',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
    h('path', { d: 'm1 9 15-8 15 8-15 8Z', fill: 'url(#pl-studio-logo-grad)' }),
  )
}

function StateTag({ state }) {
  return h(Tag, { tone: STATE_TONE[state] ?? 'warn' }, STATE_LABEL[state] ?? state ?? '未知')
}

function Banner({ tone, children, action }) {
  return h(
    'div',
    { className: 'pl-banner', role: tone === 'error' ? 'alert' : 'status', 'data-tone': tone },
    h('span', null, children),
    action,
  )
}

function Btn({ children, onClick, disabled, appearance = 'secondary', icon, title, type = 'button' }) {
  return h(
    Button,
    {
      type,
      appearance,
      onClick,
      disabled,
      title,
      ...(icon && { icon: h(Icon, { name: icon, size: 14 }) }),
    },
    children,
  )
}

function Input({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  disabled,
  ariaLabel,
  hint,
  fieldClassName = 'pl-field-wide',
}) {
  return h(Field, { label, hint, className: fieldClassName }, h(SettingsInput, {
    'aria-label': ariaLabel ?? label,
    surface: 'surface',
    type,
    value: value ?? '',
    placeholder: placeholder ?? '',
    disabled,
    onChange: (event) => onChange(event.target.value),
  }))
}

function Area({ label, value, onChange, rows = 4, placeholder, hint }) {
  return h(
    Field,
    { label, hint },
    h(SettingsTextArea, {
      'aria-label': label,
      className: 'pl-textarea',
      rows,
      value: value ?? '',
      placeholder: placeholder ?? '',
      onChange: (event) => onChange(event.target.value),
    }),
  )
}

function SelectBox({ label, value, options, onChange, disabled, ariaLabel, hint, fieldClassName = 'pl-field-wide' }) {
  return h(Field, { label, hint, className: fieldClassName }, h(Select, {
    'aria-label': ariaLabel ?? label,
    value: value === '' || value === undefined ? undefined : value,
    placeholder: '请选择',
    size: 'middle',
    // 下拉面板挂在 body 级 portal，用独立 popup 类名限定插件样式，不劫持宿主其它下拉。
    classNames: { popup: { root: 'pl-select-popup' } },
    options,
    disabled,
    onChange: (next) => onChange(next),
  }))
}

function SwitchRow({ label, checked, onChange, hint }) {
  return h(
    'div',
    { className: 'pl-field pl-switch-field' },
    h(
      'span',
      { className: 'pl-field-label' },
      label,
      hint && h('span', { className: 'pl-muted' }, ` · ${hint}`),
    ),
    h(Switch, { checked: Boolean(checked), 'aria-label': label, onChange: (next) => onChange(Boolean(next)) }),
  )
}

// 手写 tab 列表补齐键盘导航：方向键循环切换、Home/End 到首尾，并跳过禁用页签。
function handleTabListKeyDown(event, activeKey, onSelect) {
  const target = event.target
  if (!target || target.getAttribute?.('role') !== 'tab') return
  const isPrev = event.key === 'ArrowLeft' || event.key === 'ArrowUp'
  const isNext = event.key === 'ArrowRight' || event.key === 'ArrowDown'
  const isBound = event.key === 'Home' || event.key === 'End'
  if (!isPrev && !isNext && !isBound) return
  const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'))
  const enabled = tabs.filter((tab) => !tab.disabled)
  if (enabled.length === 0) return
  event.preventDefault()
  let next
  if (event.key === 'Home') next = enabled[0]
  else if (event.key === 'End') next = enabled[enabled.length - 1]
  else {
    const from = Math.max(0, enabled.indexOf(target))
    next = enabled[(from + (isPrev ? -1 : 1) + enabled.length) % enabled.length]
  }
  next.focus()
  const nextKey = next.dataset.tabKey
  if (nextKey && nextKey !== activeKey) onSelect(nextKey)
}

function Panel({ title, actions, children }) {
  return h(
    'section',
    { className: 'pl-panel', 'aria-label': title },
    (title || actions) &&
      h(
        'div',
        { className: 'pl-row pl-row-between' },
        title && h('h2', { style: { fontSize: 15, fontWeight: 500 } }, title),
        actions && h('div', { className: 'pl-row' }, actions),
      ),
    children,
  )
}

function Empty({ title, message, action }) {
  return h(
    'div',
    { className: 'pl-empty' },
    h('strong', null, title),
    message && h('p', { className: 'pl-muted' }, message),
    action,
  )
}

async function queryService(services, name, input = {}) {
  const out = await services.query(`cicd.${name}`, input)
  if (out && out.ok === false) throw new Error(errorText(out.error) || '操作失败')
  if (out && typeof out === 'object' && out.error && out.ok !== true) throw new Error(errorText(out.error))
  return out
}

// 宿主对 requiresApproval=always 的服务会返回 approval-required / running 回执，按同一 operationId 轮询到完成。
async function mutateService(services, name, input = {}, { timeoutMs = 120_000 } = {}) {
  const operationId = uid()
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const receipt = await services.effect(`cicd.${name}`, input, { operationId })
    if (receipt && (receipt.state === 'approval-required' || receipt.state === 'running')) {
      if (Date.now() > deadline) throw new Error('等待宿主审批超时，请到审批页面确认后重试')
      await sleep(1200)
      continue
    }
    if (receipt?.state !== 'completed') {
      throw new Error(receipt?.error?.message ?? `操作未完成（${receipt?.state ?? '未知'}）`)
    }
    const output = receipt.output
    if (!output || output.ok === false) throw new Error(output?.error ?? '操作失败')
    return output
  }
}

function formatTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}

function formatDuration(ms) {
  if (ms === undefined || ms === null) return ''
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`
}

function runDurationText(run) {
  const start = Date.parse(run?.startedAt)
  if (!Number.isFinite(start)) return '-'
  const active = ['running', 'waiting_approval'].includes(run.state)
  if (!run.finishedAt && !active) return '-'
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now()
  if (!Number.isFinite(end)) return '-'
  return formatDuration(Math.max(0, end - start))
}

// ---- 流水线编排 --------------------------------------------------------------

function blankNode(type) {
  const definition = NODE_DEFINITIONS[type]
  return {
    id: uid(),
    name: definition.label,
    type,
    params: clone(definition.defaults),
    dependsOn: [],
    when: '',
    timeoutSeconds: 1200,
    retry: { maxAttempts: 1, intervalSeconds: 0 },
    continueOnError: false,
  }
}

function blankPipeline() {
  return {
    name: '',
    description: '',
    source: { kind: 'none', directory: '', repository: '', ref: 'main' },
    maxParallelNodes: 4,
    variables: [],
    stages: [],
    notifications: blankNotifications(),
  }
}

function uniqueNotificationChannelName(channels, type) {
  const base = NOTIFICATION_CHANNEL_DEFINITIONS[type]?.label ?? '通知渠道'
  const names = new Set((channels ?? []).map((item) => String(item.name ?? '').trim()))
  if (!names.has(base)) return base
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`
    if (!names.has(candidate)) return candidate
  }
}

function NotificationChannelForm({ services, channel, existingChannels = [], onClose, onSaved, askConfirm }) {
  const editing = Boolean(channel?.id)
  const [form, setForm] = useState(() => {
    const initialType = channel?.type ?? 'wecom'
    return {
      type: initialType,
      name: channel?.name ?? uniqueNotificationChannelName(existingChannels, initialType),
      webhook: channel?.webhook ?? '',
      signSecret: channel?.signSecret ?? '',
      secretToken: channel?.secretToken ?? '',
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const def = NOTIFICATION_CHANNEL_DEFINITIONS[form.type] ?? NOTIFICATION_CHANNEL_DEFINITIONS.wecom
  const patch = (partial) => setForm((prev) => ({ ...prev, ...partial }))

  const changeType = (nextType) => {
    setForm((prev) => {
      const prevDef = NOTIFICATION_CHANNEL_DEFINITIONS[prev.type]
      const autoName =
        !editing && (!prev.name || prev.name.startsWith(prevDef?.label ?? ''))
          ? uniqueNotificationChannelName(existingChannels, nextType)
          : prev.name
      const sameAsOriginal = editing && channel?.type === nextType
      return {
        type: nextType,
        name: autoName,
        webhook: sameAsOriginal ? (channel?.webhook ?? '') : prev.webhook === '••••••••' ? '' : prev.webhook,
        signSecret: sameAsOriginal ? (channel?.signSecret ?? '') : '',
        secretToken: sameAsOriginal ? (channel?.secretToken ?? '') : '',
      }
    })
  }

  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const payload = {
        ...(editing && { id: channel.id }),
        name: form.name.trim(),
        type: form.type,
        webhook: form.webhook.trim(),
        ...(def.hasSignSecret && { signSecret: form.signSecret.trim() }),
        ...(def.hasSecretToken && { secretToken: form.secretToken.trim() }),
      }
      const out = await mutateService(services, 'notificationChannel.save', { channel: payload })
      await onSaved(out.channel)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return h(
    'div',
    { className: 'pl-list' },
    error && h(Banner, { tone: 'error' }, error),
    h(
      'div',
      { className: 'pl-grid' },
      h(SelectBox, {
        label: '渠道类型',
        fieldClassName: '',
        value: form.type,
        options: NOTIFICATION_CHANNEL_TYPES.map((type) => ({
          value: type,
          label: NOTIFICATION_CHANNEL_DEFINITIONS[type].label,
        })),
        onChange: changeType,
      }),
      h(Input, {
        label: '渠道名称',
        fieldClassName: '',
        value: form.name,
        placeholder: `例如：研发${def.label}`,
        onChange: (value) => patch({ name: value }),
      }),
      h(Input, {
        label: 'Webhook 地址',
        fieldClassName: 'pl-field-wide',
        value: form.webhook,
        placeholder: def.placeholder,
        hint: editing
          ? `${def.hint}；已保存的地址脱敏显示为 ••••••••，未改动时自动沿用`
          : def.hint,
        onChange: (value) => patch({ webhook: value }),
      }),
      def.hasSignSecret &&
        h(Input, {
          label: def.signLabel,
          fieldClassName: 'pl-field-wide',
          type: 'password',
          value: form.signSecret,
          placeholder: def.signPlaceholder,
          hint: editing ? `${def.signHint}；留空或保持不变沿用已保存密钥` : def.signHint,
          onChange: (value) => patch({ signSecret: value }),
        }),
      def.hasSecretToken &&
        h(Input, {
          label: def.tokenLabel,
          fieldClassName: 'pl-field-wide',
          type: 'password',
          value: form.secretToken,
          placeholder: def.tokenPlaceholder,
          hint: editing ? `${def.tokenHint}；留空或保持不变沿用已保存令牌` : def.tokenHint,
          onChange: (value) => patch({ secretToken: value }),
        }),
    ),
    h(
      'div',
      { className: 'pl-row pl-modal-actions pl-modal-actions-split' },
      h('span', { className: 'pl-muted' }, '保存在 CI/CD 插件全局配置中，插件内所有流水线均可直接勾选引用。'),
      h(
        'div',
        { className: 'pl-row' },
        editing &&
          askConfirm &&
          h(
            Btn,
            {
              appearance: 'ghost',
              icon: 'trash-2',
              disabled: busy,
              onClick: () =>
                askConfirm({
                  title: '删除通知渠道',
                  destructive: true,
                  confirmLabel: '删除',
                  message: `确定删除通知渠道「${channel.name}」吗？若已被流水线引用将拒绝删除。`,
                  action: () => mutateService(services, 'notificationChannel.delete', { id: channel.id }),
                  after: onClose,
                }),
            },
            '删除',
          ),
        h(Btn, { appearance: 'ghost', onClick: onClose, disabled: busy }, '取消'),
        h(Btn, { appearance: 'primary', icon: 'check', onClick: save, disabled: busy }, '保存渠道'),
      ),
    ),
  )
}

function PipelineNotificationsPane({ draft, snapshot, services, refreshState, onEdit, onOpenGlobalConfig }) {
  const [activeEvent, setActiveEvent] = useState('started')
  const [quickModal, setQuickModal] = useState(null)
  const notifications = useMemo(() => normalizeNotifications(draft.notifications), [draft.notifications])
  const globalChannels = snapshot?.notificationChannels ?? []
  const events = notifications.events
  const activeCfg = events[activeEvent] ?? events.started
  const activeEventMeta = NOTIFICATION_EVENTS.find((item) => item.key === activeEvent) ?? NOTIFICATION_EVENTS[0]
  const enabledCount = countEnabledNotificationEvents(notifications)
  const customized = isEventTemplateCustomized(activeEvent, activeCfg)
  const stageCount = Math.max(1, (draft.stages ?? []).length)
  const nodeCount = Math.max(
    1,
    (draft.stages ?? []).reduce((sum, stage) => sum + (stage.nodes?.length ?? 0), 0),
  )

  const sampleVars = useMemo(() => {
    const out = {}
    for (const item of draft.variables ?? []) {
      if (!item?.name) continue
      out[item.name] = item.secret ? '***' : (item.value || `<${item.name}>`)
    }
    return out
  }, [draft.variables])

  const previewMessage = useMemo(
    () =>
      buildNotificationMessage(
        activeEvent,
        {
          pipelineName: draft.name?.trim() || '示例服务构建与发布',
          runId: '9f8e7d6c-5b4a',
          stageCount,
          totalNodes: nodeCount,
          succeededNodes: activeEvent === 'failed' ? Math.max(0, nodeCount - 1) : nodeCount,
          failedNodes: 1,
          completedNodes: Math.min(nodeCount, Math.max(1, Math.floor(nodeCount / 2))),
          durationMs: 18_600,
          detail: `进入阶段 1/${stageCount}「${draft.stages?.[0]?.name || '构建'}」`,
          error: '节点「构建镜像」失败：命令退出码 1',
          vars: sampleVars,
        },
        activeCfg,
      ),
    [activeEvent, activeCfg, draft.name, draft.stages, stageCount, nodeCount, sampleVars],
  )

  const updateNotifications = (updater) => {
    onEdit((current) => {
      const base = normalizeNotifications(current.notifications)
      return { ...current, notifications: updater(base) }
    })
  }

  const updateEventConfig = (eventKey, patch) => {
    updateNotifications((base) => ({
      ...base,
      events: {
        ...base.events,
        [eventKey]: { ...base.events[eventKey], ...patch },
      },
    }))
  }

  const toggleEventEnabled = (eventKey, checked) => {
    setActiveEvent(eventKey)
    if (checked && globalChannels.length === 0) {
      updateEventConfig(eventKey, { enabled: true })
      setQuickModal({ bindEventKey: eventKey })
      return
    }
    updateNotifications((base) => {
      const cur = base.events[eventKey]
      const validIds = cur.channelIds.filter((id) => globalChannels.some((ch) => ch.id === id))
      const defaultIds =
        checked && validIds.length === 0 && globalChannels.length > 0 ? [globalChannels[0].id] : validIds
      return {
        ...base,
        events: {
          ...base.events,
          [eventKey]: { ...cur, enabled: Boolean(checked), channelIds: defaultIds },
        },
      }
    })
  }

  const toggleEventChannel = (eventKey, channelId) => {
    updateNotifications((base) => {
      const cur = base.events[eventKey]
      const exists = cur.channelIds.includes(channelId)
      const nextIds = exists ? cur.channelIds.filter((id) => id !== channelId) : [...cur.channelIds, channelId]
      return {
        ...base,
        events: {
          ...base.events,
          [eventKey]: { ...cur, channelIds: nextIds },
        },
      }
    })
  }

  const resetTemplateToDefault = (eventKey) => {
    const defaults = DEFAULT_NOTIFICATION_TEMPLATES[eventKey] ?? DEFAULT_NOTIFICATION_TEMPLATES.started
    updateEventConfig(eventKey, { title: defaults.title, template: defaults.template })
  }

  const insertVariableToken = (token) => {
    const current = activeCfg.template ?? ''
    const sep = current && !current.endsWith('\n') && !current.endsWith(' ') ? ' ' : ''
    updateEventConfig(activeEvent, { template: `${current}${sep}${token}` })
  }

  const pipelineVarTokens = (draft.variables ?? [])
    .map((item) => item?.name?.trim())
    .filter(Boolean)
    .map((name) => ({ token: `{{vars.${name}}}`, label: `变量 ${name}` }))

  return h(
    'div',
    { className: 'pl-tab-pane pl-notify-layout', 'data-testid': 'cicd-notifications-pane' },
    h(
      'div',
      { className: 'pl-notify-main' },
      h(
        'section',
        { className: 'pl-card pl-notify-section', 'aria-label': '触发事件与通知渠道引用' },
        h(
          'div',
          { className: 'pl-row pl-row-between pl-notify-head' },
          h(
            'div',
            null,
            h('h3', { className: 'pl-section-title' }, '触发时机与渠道引用'),
            h(
              'p',
              { className: 'pl-muted' },
              '选择流水线开始、运行、成功、失败是否发送通知，并引用插件「配置」页中的通知渠道。',
            ),
          ),
          h(
            'div',
            { className: 'pl-row pl-notify-head-actions' },
            h(
              Tag,
              { tone: enabledCount > 0 ? 'info' : 'warn' },
              enabledCount > 0 ? `已启用 ${enabledCount} / 4 项` : '全部关闭',
            ),
            h(
              Btn,
              {
                appearance: 'secondary',
                icon: 'plus',
                disabled: globalChannels.length >= MAX_GLOBAL_NOTIFICATION_CHANNELS,
                onClick: () => setQuickModal({ bindEventKey: null }),
              },
              '新建通知渠道',
            ),
            onOpenGlobalConfig &&
              h(
                Btn,
                {
                  appearance: 'ghost',
                  icon: 'settings',
                  onClick: onOpenGlobalConfig,
                },
                `前往配置管理（${globalChannels.length}）`,
              ),
          ),
        ),
        globalChannels.length === 0 &&
          h(
            'div',
            { className: 'pl-notify-empty' },
            h(
              'p',
              { className: 'pl-muted' },
              '插件尚未配置通知渠道。可点击右上角「新建通知渠道」直接创建，或在插件顶部「配置」页统一维护。',
            ),
          ),
        h(
          'div',
          { className: 'pl-notify-events' },
          NOTIFICATION_EVENTS.map((eventItem) => {
            const cfg = events[eventItem.key]
            const validSelectedIds = cfg.channelIds.filter((id) => globalChannels.some((ch) => ch.id === id))
            const missingChannel = cfg.enabled && validSelectedIds.length === 0
            const eventCustomized = isEventTemplateCustomized(eventItem.key, cfg)
            return h(
              'div',
              {
                key: eventItem.key,
                className: 'pl-notify-event-card',
                'data-enabled': cfg.enabled ? 'true' : undefined,
                'data-tone': eventItem.tone,
                'data-testid': `cicd-notify-event-${eventItem.key}`,
              },
              h(
                'div',
                { className: 'pl-notify-event-top' },
                h(
                  'div',
                  { className: 'pl-notify-event-info' },
                  h(
                    'span',
                    { className: 'pl-notify-event-icon', 'data-tone': eventItem.tone, 'aria-hidden': 'true' },
                    h(Icon, { name: eventItem.icon, size: 16 }),
                  ),
                  h(
                    'div',
                    { className: 'pl-notify-event-copy' },
                    h(
                      'div',
                      { className: 'pl-row pl-notify-event-title-row' },
                      h('strong', null, eventItem.label),
                      eventCustomized && h(Tag, { tone: 'info' }, '自定义模板'),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'pl-notify-preview-link',
                          'data-active': activeEvent === eventItem.key ? 'true' : undefined,
                          onClick: () => setActiveEvent(eventItem.key),
                        },
                        '编辑模板',
                      ),
                    ),
                    h('span', { className: 'pl-muted' }, eventItem.description),
                  ),
                ),
                h(
                  'div',
                  { className: 'pl-notify-event-toggle' },
                  h('span', { className: 'pl-notify-switch-state' }, cfg.enabled ? '发送通知' : '不发送'),
                  h(Switch, {
                    checked: cfg.enabled,
                    'aria-label': `开启${eventItem.label}通知`,
                    onChange: (next) => toggleEventEnabled(eventItem.key, next),
                  }),
                ),
              ),
              cfg.enabled &&
                h(
                  'div',
                  {
                    className: 'pl-notify-event-channels',
                    role: 'group',
                    'aria-label': `${eventItem.label}发送渠道`,
                  },
                  h('span', { className: 'pl-notify-channel-label' }, '引用渠道：'),
                  globalChannels.length === 0
                    ? h(
                        Btn,
                        {
                          appearance: 'secondary',
                          icon: 'plus',
                          onClick: () => setQuickModal({ bindEventKey: eventItem.key }),
                        },
                        '新建并绑定通知渠道',
                      )
                    : h(
                        'div',
                        { className: 'pl-notify-channel-pills' },
                        globalChannels.map((channel) => {
                          const selected = cfg.channelIds.includes(channel.id)
                          const def = NOTIFICATION_CHANNEL_DEFINITIONS[channel.type]
                          return h(
                            'button',
                            {
                              key: channel.id,
                              type: 'button',
                              className: 'pl-notify-channel-pill',
                              'data-selected': selected ? 'true' : undefined,
                              'aria-pressed': selected ? 'true' : 'false',
                              onClick: () => toggleEventChannel(eventItem.key, channel.id),
                            },
                            h(Icon, { name: selected ? 'check' : (def?.icon ?? 'message-square'), size: 13 }),
                            h('span', null, channel.name || def?.label || '未命名渠道'),
                            h('small', null, def?.label ?? channel.type),
                          )
                        }),
                      ),
                  missingChannel &&
                    globalChannels.length > 0 &&
                    h('span', { className: 'pl-notify-warn-text' }, '请至少勾选一个通知渠道'),
                ),
            )
          }),
        ),
      ),
    ),
    h(
      'aside',
      { className: 'pl-notify-aside', 'aria-label': '通知模板编辑与实时预览' },
      h(
        'div',
        { className: 'pl-card pl-notify-preview-card' },
        h(
          'div',
          { className: 'pl-row pl-row-between pl-notify-template-head' },
          h(
            'div',
            { className: 'pl-notify-preview-head' },
            h('strong', null, `通知模板配置 · ${activeEventMeta.label}`),
            h('p', { className: 'pl-muted' }, '可按各触发阶段独立修改通知标题与正文内容，支持 {{变量}} 占位符与 Markdown。'),
          ),
          customized &&
            h(
              Btn,
              {
                appearance: 'ghost',
                icon: 'refresh-cw',
                onClick: () => resetTemplateToDefault(activeEvent),
              },
              '恢复默认',
            ),
        ),
        h(
          'div',
          {
            className: 'pl-editor-seg pl-notify-preview-tabs',
            role: 'tablist',
            'aria-label': '模板事件切换',
            onKeyDown: (event) => handleTabListKeyDown(event, activeEvent, setActiveEvent),
          },
          NOTIFICATION_EVENTS.map((item) => {
            const itemCustomized = isEventTemplateCustomized(item.key, events[item.key])
            return h(
              'button',
              {
                key: item.key,
                type: 'button',
                role: 'tab',
                'aria-selected': activeEvent === item.key ? 'true' : 'false',
                tabIndex: activeEvent === item.key ? 0 : -1,
                'data-tab-key': item.key,
                className: 'pl-editor-seg-btn',
                'data-active': activeEvent === item.key ? 'true' : undefined,
                onClick: () => setActiveEvent(item.key),
              },
              item.shortLabel,
              itemCustomized && h('span', { className: 'pl-notify-custom-dot', title: '已修改模板' }),
            )
          }),
        ),
        h(Input, {
          label: '通知标题',
          value: activeCfg.title,
          placeholder: DEFAULT_NOTIFICATION_TEMPLATES[activeEvent]?.title ?? '',
          onChange: (value) => updateEventConfig(activeEvent, { title: value }),
        }),
        h(Area, {
          label: '通知内容模板',
          rows: 6,
          value: activeCfg.template,
          placeholder: DEFAULT_NOTIFICATION_TEMPLATES[activeEvent]?.template ?? '',
          onChange: (value) => updateEventConfig(activeEvent, { template: value }),
        }),
        h(
          'div',
          { className: 'pl-notify-tokens', role: 'group', 'aria-label': '点击插入模板变量' },
          h('span', { className: 'pl-muted pl-notify-tokens-label' }, '点击插入变量：'),
          [...NOTIFICATION_TEMPLATE_VARIABLES, ...pipelineVarTokens].map((item) =>
            h(
              'button',
              {
                key: item.token,
                type: 'button',
                className: 'pl-notify-token-chip pl-code',
                title: `插入 ${item.label} (${item.token})`,
                onClick: () => insertVariableToken(item.token),
              },
              item.token,
            ),
          ),
        ),
        h(
          'div',
          { className: 'pl-notify-mock', 'data-event': activeEvent },
          h('span', { className: 'pl-notify-mock-badge' }, '实时渲染预览'),
          h('div', { className: 'pl-notify-mock-title' }, previewMessage.title),
          h('pre', { className: 'pl-notify-mock-body' }, previewMessage.body),
        ),
      ),
    ),
    quickModal &&
      h(
        Dialog,
        {
          open: true,
          className: 'pl-studio-modal',
          rootClassName: 'pl-studio-modal-root',
          title: '新建插件全局通知渠道',
          width: 620,
          size: 'md',
          footer: null,
          onCancel: () => setQuickModal(null),
          destroyOnHidden: true,
        },
        h(NotificationChannelForm, {
          services,
          channel: null,
          existingChannels: globalChannels,
          onClose: () => setQuickModal(null),
          onSaved: async (savedChannel) => {
            const bindKey = quickModal.bindEventKey
            setQuickModal(null)
            await refreshState?.()
            if (savedChannel?.id) {
              updateNotifications((base) => {
                const nextEvents = { ...base.events }
                if (bindKey && nextEvents[bindKey]) {
                  nextEvents[bindKey] = {
                    ...nextEvents[bindKey],
                    enabled: true,
                    channelIds: [...new Set([...nextEvents[bindKey].channelIds, savedChannel.id])],
                  }
                } else {
                  for (const ev of NOTIFICATION_EVENTS) {
                    if (nextEvents[ev.key]?.enabled && nextEvents[ev.key].channelIds.length === 0) {
                      nextEvents[ev.key] = { ...nextEvents[ev.key], channelIds: [savedChannel.id] }
                    }
                  }
                }
                return { ...base, events: nextEvents }
              })
            }
          },
        }),
      ),
  )
}

function uniqueNodeName(pipeline, base) {
  const names = new Set((pipeline.stages ?? []).flatMap((stage) => (stage.nodes ?? []).map((node) => node.name)))
  if (!names.has(base)) return base
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`
    if (!names.has(candidate)) return candidate
  }
}

function uniqueVariableName(pipeline) {
  const names = new Set((pipeline.variables ?? []).map((item) => item.name))
  for (let index = 1; ; index += 1) {
    const candidate = `var_${index}`
    if (!names.has(candidate)) return candidate
  }
}

function uniqueStageName(pipeline) {
  const names = new Set((pipeline.stages ?? []).map((stage) => stage.name))
  for (let index = 1; ; index += 1) {
    const candidate = `阶段 ${index}`
    if (!names.has(candidate)) return candidate
  }
}

function fieldVisible(field, params) {
  if (!field.showWhen) return true
  return Object.entries(field.showWhen).every(([key, expected]) => String(params?.[key] ?? '') === String(expected))
}

function nodeParamControl(field, params, snapshot, onChange) {
  if (field.type === 'select')
    return h(SelectBox, {
      label: field.label,
      value: params[field.key] ?? '',
      options: field.options,
      hint: field.hint,
      onChange,
    })
  if (field.type === 'textarea')
    return h(Area, {
      label: field.label,
      value: params[field.key] ?? '',
      placeholder: field.placeholder,
      rows: 4,
      hint: field.hint,
      onChange,
    })
  if (field.type === 'number')
    return h(Input, {
      label: field.label,
      type: 'number',
      value: params[field.key] ?? 0,
      hint: field.hint,
      onChange: (value) => onChange(value === '' ? '' : Number(value)),
    })
  if (field.type === 'runner')
    return h(SelectBox, {
      label: field.label,
      value: params[field.key] ?? '',
      hint: field.hint,
      options: [
        { value: '', label: '请选择 Runner' },
        ...(snapshot?.runners ?? []).map((runner) => ({
          value: runner.id,
          label: `${runner.name}${runner.verified ? '' : '（待验证）'}`,
        })),
      ],
      onChange,
    })
  if (field.type === 'host')
    return h(SelectBox, {
      label: field.label,
      value: params[field.key] ?? '',
      hint: field.hint,
      options: [
        { value: 'local', label: '本机 Docker' },
        ...(snapshot?.runners ?? []).map((runner) => ({ value: runner.id, label: runner.name })),
      ],
      onChange,
    })
  return h(Input, {
    label: field.label,
    value: params[field.key] ?? '',
    placeholder: field.placeholder,
    hint: field.hint,
    onChange,
  })
}

function firstLine(value) {
  const line =
    String(value ?? '')
      .split(/\r?\n/u)
      .map((item) => item.trim())
      .find(Boolean) ?? ''
  return line.length > 42 ? `${line.slice(0, 42)}…` : line
}

function nodeSummary(node, snapshot) {
  const params = node.params ?? {}
  if (node.type === 'script') return firstLine(params.script)
  if (node.type === 'docker') {
    if (params.mode === 'build') return `构建 ${params.imageName || 'app'}:${params.tag || 'latest'}`
    if (params.mode === 'push') return params.targetImage ? `推送 ${params.targetImage}` : '未填写目标镜像'
    return firstLine(params.commands)
  }
  if (node.type === 'runner') {
    const runner = (snapshot?.runners ?? []).find((item) => item.id === params.runnerId)
    if (!runner) return '未选择 Runner'
    return `Runner：${runner.name}`
  }
  if (node.type === 'file_write') {
    return params.filePath ? `写入 ${firstLine(params.filePath)}` : '未填写文件名称'
  }
  if (node.type === 'file_read') {
    const target = params.filePath ? firstLine(params.filePath) : '未填写文件名称'
    if (params.sourceType === 'url') {
      return params.sourceUrl ? `网络 → ${target}` : `未填写网络地址 → ${target}`
    }
    return params.sourcePath ? `宿主机 → ${target}` : `未填写源路径 → ${target}`
  }
  if (node.type === 'cos') {
    const verb = params.action === 'download' ? '下载' : '上传'
    const key = params.objectKey || params.localPath
    return key ? `${verb} ${firstLine(key)}` : `${verb} · 未配置路径`
  }
  if (node.type === 'deploy') {
    if (!params.host) return '未选择部署目标机器'
    const target =
      params.host === 'local'
        ? '本机 Docker'
        : ((snapshot?.runners ?? []).find((item) => item.id === params.host)?.name ?? params.host)
    const port = params.port ? `:${params.port}` : ''
    return `部署到：${target}${port}`
  }
  if (node.type === 'http') {
    const method = String(params.method || 'GET').toUpperCase()
    if (!params.url) return `${method} · 未填写请求地址`
    const url = String(params.url)
    return `${method} ${url.length > 40 ? `${url.slice(0, 40)}…` : url}`
  }
  if (node.type === 'feishu' || node.type === 'wecom' || node.type === 'dingtalk') {
    if (!params.webhook) return '未填写 Webhook 地址'
    return firstLine(params.message) || '未填写消息内容'
  }
  if (node.type === 'approval') return params.message ? firstLine(params.message) : '等待人工审批'
  return ''
}

function missingRequiredFields(node) {
  const definition = NODE_DEFINITIONS[node.type]
  if (!definition) return ['节点类型']
  return (definition.fields ?? [])
    .filter(
      (field) =>
        field.required &&
        fieldVisible(field, node.params) &&
        !String(node.params?.[field.key] ?? '').trim(),
    )
    .map((field) => field.label)
}

function latestRunMap(runs) {
  const map = new Map()
  for (const run of runs ?? []) {
    if (run?.pipelineId && !map.has(run.pipelineId)) map.set(run.pipelineId, run)
  }
  return map
}

function FlowPill({ icon, label, tone = 'neutral' }) {
  return h(
    'div',
    { className: 'pl-flow-pill', 'data-tone': tone },
    tone === 'end' && h('span', { className: 'pl-flow-pill-port pl-port-in', 'aria-hidden': 'true' }),
    h(Icon, { name: icon, size: 13 }),
    h('span', null, label),
    tone === 'start' && h('span', { className: 'pl-flow-pill-port pl-port-out', 'aria-hidden': 'true' }),
  )
}

function FlowConnector({ onAdd }) {
  return h(
    'div',
    { className: 'pl-connector' },
    h('span', { className: 'pl-connector-line' }),
    onAdd &&
      h(
        'button',
        {
          type: 'button',
          className: 'pl-connector-add',
          onClick: onAdd,
          title: '在此处添加阶段',
          'aria-label': '在此处添加阶段',
        },
        h(Icon, { name: 'plus', size: 12 }),
      ),
    h('span', { className: 'pl-connector-line' }),
  )
}

function FlowNodeTile({ node, selected, snapshot, onClick }) {
  const definition = NODE_DEFINITIONS[node.type] ?? { label: node.type || '节点', icon: 'file', fields: [] }
  const accent = NODE_TYPE_ACCENT[node.type] ?? 'var(--pl-accent)'
  const missing = missingRequiredFields(node).length > 0
  const summary = nodeSummary(node, snapshot)
  const flags = []
  if ((node.dependsOn ?? []).length) flags.push(`依赖 ${node.dependsOn.length}`)
  if (node.when) flags.push('条件')
  if ((node.retry?.maxAttempts ?? 1) > 1) flags.push(`重试 ${node.retry.maxAttempts}`)
  if (node.continueOnError) flags.push('失败继续')
  return h(
    'button',
    {
      type: 'button',
      className: 'pl-node-tile',
      'data-type': node.type,
      'data-selected': selected ? 'true' : undefined,
      style: { '--tile-accent': accent },
      onClick,
      title: `配置节点「${node.name}」`,
    },
    h('span', { className: 'pl-tile-port pl-tile-port-in', 'aria-hidden': 'true' }),
    h(
      'span',
      { className: 'pl-node-tile-head' },
      h('span', { className: 'pl-node-icon' }, h(Icon, { name: definition.icon ?? 'file', size: 16 })),
      h(
        'span',
        { className: 'pl-node-tile-title' },
        h('strong', null, node.name || '未命名节点'),
        h('small', { className: 'pl-muted' }, definition.label),
      ),
      h('span', { className: 'pl-node-tile-tail', 'aria-hidden': 'true' }, h(Icon, { name: 'chevron-right', size: 14 })),
    ),
    summary && h('span', { className: 'pl-node-summary' }, summary),
    (missing || flags.length > 0) &&
      h(
        'span',
        { className: 'pl-node-flags' },
        missing && h(Tag, { tone: 'warn' }, '待配置'),
        flags.map((flag) => h('span', { key: flag, className: 'pl-mini-chip' }, flag)),
      ),
    h('span', { className: 'pl-tile-port pl-tile-port-out', 'aria-hidden': 'true' }),
  )
}

function CapabilityPicker({ onPick }) {
  const [activeGroupKey, setActiveGroupKey] = useState(NODE_GROUPS[0]?.key ?? '')
  const group = NODE_GROUPS.find((item) => item.key === activeGroupKey) ?? NODE_GROUPS[0]
  const types = group?.types ?? []
  return h(
    'div',
    { className: 'pl-picker', role: 'menu', 'aria-label': '选择节点能力' },
    h(
      'div',
      { className: 'pl-picker-body' },
      h(
        'div',
        { className: 'pl-picker-groups', role: 'group', 'aria-label': '节点分组' },
        NODE_GROUPS.map((item) =>
          h(
            'button',
            {
              key: item.key,
              type: 'button',
              role: 'menuitem',
              'aria-haspopup': 'true',
              'aria-expanded': item.key === group?.key ? 'true' : 'false',
              className: 'pl-picker-group',
              'data-active': item.key === group?.key ? 'true' : undefined,
              onClick: () => setActiveGroupKey(item.key),
              onMouseEnter: () => setActiveGroupKey(item.key),
            },
            h(Icon, { name: item.icon ?? 'file', size: 16 }),
            h('span', { className: 'pl-picker-group-label' }, item.label),
            h(Icon, { name: 'chevron-right', size: 14 }),
          ),
        ),
      ),
      h(
        'div',
        { className: 'pl-picker-panel', role: 'group', 'aria-label': group?.label ?? '节点能力' },
        types.map((type) => {
          const definition = NODE_DEFINITIONS[type]
          return h(
            'button',
            {
              key: type,
              type: 'button',
              role: 'menuitem',
              className: 'pl-picker-option',
              onClick: () => onPick(type),
            },
            h('span', { className: 'pl-picker-option-icon' }, h(Icon, { name: definition.icon ?? 'file', size: 15 })),
            h('strong', null, definition.label),
            h(
              'span',
              {
                className: 'pl-picker-help',
                title: definition.description,
                'aria-label': `${definition.label}说明：${definition.description}`,
              },
              '?',
            ),
          )
        }),
      ),
    ),
  )
}

function PipelineFlow({ draft, snapshot, activeNodeId, onEdit, onAddNode, onOpenNode, onRemoveStage, onAddStageAt }) {
  const [pickerStage, setPickerStage] = useState(null)
  const stages = draft.stages ?? []
  const activePicker = pickerStage !== null && pickerStage >= 0 && pickerStage < stages.length ? pickerStage : null

  useEffect(() => {
    if (activePicker === null) return undefined
    const handlePointerDown = (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.pl-add-wrap')) return
      setPickerStage(null)
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setPickerStage(null)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [activePicker])

  const renameStage = (stageIndex, name) =>
    onEdit((current) => ({
      ...current,
      stages: current.stages.map((stage, index) => (index === stageIndex ? { ...stage, name } : stage)),
    }))

  const totalNodes = stages.reduce((sum, stage) => sum + (stage.nodes?.length ?? 0), 0)

  return h(
    'div',
    { className: 'pl-graph-wrap' },
    h(
      'div',
      { className: 'pl-graph-head' },
      h(
        'div',
        { className: 'pl-graph-stats' },
        h('span', { className: 'pl-studio-badge is-cyan' }, `${stages.length} 个阶段 · ${totalNodes} 个节点`),
        h('span', { className: 'pl-muted' }, '按阶段从左到右编排主流程，点击任意节点在右侧工作面板配置参数。'),
      ),
      stages.length > 0 &&
        h(
          'button',
          {
            type: 'button',
            className: 'pl-canvas-quick-add',
            onClick: () => onAddStageAt(stages.length),
          },
          h(Icon, { name: 'plus', size: 13 }),
          '追加阶段',
        ),
    ),
    h(
      'div',
      { className: 'pl-flow-scroll' },
      h(
        'div',
        { className: 'pl-graph', 'data-picker-open': activePicker !== null ? 'true' : undefined },
        h(FlowPill, { icon: 'play', label: '开始', tone: 'start' }),
        stages.length === 0
          ? h(
              'div',
              { className: 'pl-graph-empty' },
              h(FlowConnector, null),
              h(
                'button',
                { type: 'button', className: 'pl-add-stage', onClick: () => onAddStageAt(0) },
                h(Icon, { name: 'plus', size: 14 }),
                '添加阶段',
              ),
              h(FlowConnector, null),
            )
          : h(
              React.Fragment,
              null,
              h(FlowConnector, { onAdd: () => onAddStageAt(0) }),
              stages.map((stage, stageIndex) =>
                h(
                  React.Fragment,
                  { key: stageIndex },
                  h(
                    'section',
                    { className: 'pl-stage-box', 'aria-label': `阶段 ${stageIndex + 1}` },
                    h(
                      'div',
                      { className: 'pl-stage-head' },
                      h('span', { className: 'pl-stage-index' }, String(stageIndex + 1).padStart(2, '0')),
                      h('input', {
                        className: 'pl-stage-name-input',
                        'aria-label': `阶段 ${stageIndex + 1} 名称`,
                        value: stage.name,
                        placeholder: '阶段名称',
                        onChange: (event) => renameStage(stageIndex, event.target.value),
                      }),
                      h('span', { className: 'pl-stage-node-count' }, `${stage.nodes?.length ?? 0} 节点`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'pl-stage-remove-btn',
                          onClick: () => {
                            setPickerStage(null)
                            onRemoveStage(stageIndex)
                          },
                          title: '删除阶段',
                          'aria-label': '删除阶段',
                        },
                        h(Icon, { name: 'trash-2', size: 13 }),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'pl-stage-nodes' },
                      (stage.nodes ?? []).map((node) =>
                        h(FlowNodeTile, {
                          key: node.id,
                          node,
                          selected: node.id === activeNodeId,
                          snapshot,
                          onClick: () => onOpenNode(node.id === activeNodeId ? null : node.id),
                        }),
                      ),
                      h(
                        'div',
                        { className: 'pl-add-wrap' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'pl-add-tile',
                            'data-active': activePicker === stageIndex ? 'true' : undefined,
                            'aria-haspopup': 'menu',
                            'aria-expanded': activePicker === stageIndex ? 'true' : 'false',
                            onClick: () => setPickerStage((current) => (current === stageIndex ? null : stageIndex)),
                          },
                          h(Icon, { name: 'plus', size: 15 }),
                          '添加节点',
                        ),
                        activePicker === stageIndex &&
                          h(CapabilityPicker, {
                            onPick: (type) => {
                              setPickerStage(null)
                              onAddNode(stageIndex, type)
                            },
                          }),
                      ),
                    ),
                  ),
                  h(FlowConnector, { onAdd: () => onAddStageAt(stageIndex + 1) }),
                ),
              ),
            ),
        h(FlowPill, { icon: 'circle-check', label: '结束', tone: 'end' }),
      ),
    ),
  )
}

function NodeConfigDrawer({ node, pipeline, snapshot, onChange, onDelete, onClose }) {
  const definition = NODE_DEFINITIONS[node.type] ?? { label: node.type, icon: 'file', fields: [], description: '' }
  const accent = NODE_TYPE_ACCENT[node.type] ?? 'var(--pl-accent)'
  const allNodes = pipeline.stages.flatMap((stage, stageIndex) =>
    (stage.nodes ?? []).map((item) => ({ stageIndex, node: item })),
  )
  const currentStageIndex = allNodes.find((item) => item.node.id === node.id)?.stageIndex
  const patchParam = (key, value) => onChange((item) => ({ ...item, params: { ...item.params, [key]: value } }))
  const toggleDependency = (targetId) =>
    onChange((item) => ({
      ...item,
      dependsOn: (item.dependsOn ?? []).includes(targetId)
        ? item.dependsOn.filter((id) => id !== targetId)
        : [...(item.dependsOn ?? []), targetId],
    }))

  return h(
    'aside',
    {
      className: 'pl-inspector-sheet',
      'aria-label': '节点配置',
      style: { '--sheet-accent': accent },
    },
    h(
      'div',
      { className: 'pl-sheet-head' },
      h(
        'div',
        { className: 'pl-sheet-title-wrap' },
        h('span', { className: 'pl-sheet-mark' }, h(Icon, { name: definition.icon ?? 'file', size: 19 })),
        h(
          'div',
          { className: 'pl-sheet-headings' },
          h('h2', null, '节点配置'),
          h('small', null, `${definition.label} · ${node.name || '未命名节点'}`),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'pl-sheet-close',
          title: '收起配置面板',
          'aria-label': '收起配置面板',
          onClick: onClose,
        },
        h(Icon, { name: 'x', size: 16 }),
      ),
    ),
    h(
      'div',
      { className: 'pl-sheet-body' },
      h(
        'div',
        { className: 'pl-drawer-form' },
        h(
          'div',
          { className: 'pl-drawer-card' },
          h('span', { className: 'pl-node-icon' }, h(Icon, { name: definition.icon ?? 'file', size: 16 })),
          h(
            'div',
            { className: 'pl-grow' },
            h('strong', null, definition.label),
            h('p', { className: 'pl-muted' }, definition.description),
          ),
        ),
        h(Input, {
          label: '节点名称',
          value: node.name,
          onChange: (value) => onChange((item) => ({ ...item, name: value })),
        }),
        h(
          'section',
          { className: 'pl-drawer-section' },
          h('h3', null, '能力配置'),
          (definition.fields ?? [])
            .filter((field) => fieldVisible(field, node.params))
            .map((field) => {
              const control = nodeParamControl(field, node.params, snapshot, (value) =>
                patchParam(field.key, value),
              )
              return h(
                'div',
                { key: field.key, className: field.type === 'textarea' ? 'pl-drawer-wide' : undefined },
                control,
              )
            }),
        ),
        h(
          'section',
          { className: 'pl-drawer-section' },
          h(
            'h3',
            null,
            '上游依赖',
            h('span', { className: 'pl-muted' }, '（留空默认依赖上一阶段全部节点）'),
          ),
          h(
            'div',
            { className: 'pl-chip-row' },
            allNodes.filter((item) => item.node.id !== node.id).length === 0
              ? h('span', { className: 'pl-muted' }, '当前画布暂无其它前置节点可选。')
              : allNodes
                  .filter((item) => item.node.id !== node.id)
                  .map((item) =>
                    h(
                      'label',
                      { key: item.node.id, className: 'pl-chip' },
                      h('input', {
                        type: 'checkbox',
                        checked: (node.dependsOn ?? []).includes(item.node.id),
                        onChange: () => toggleDependency(item.node.id),
                      }),
                      `${item.node.name}${item.stageIndex === currentStageIndex ? '' : `（${pipeline.stages[item.stageIndex].name}）`}`,
                    ),
                  ),
            (node.dependsOn ?? []).length > 0 &&
              h(
                'button',
                {
                  type: 'button',
                  className: 'pl-chip pl-chip-reset',
                  onClick: () => onChange((item) => ({ ...item, dependsOn: [] })),
                },
                '恢复默认依赖',
              ),
          ),
        ),
        h(
          'section',
          { className: 'pl-drawer-section' },
          h('h3', null, '执行选项'),
          h(
            'div',
            { className: 'pl-drawer-grid' },
            h(
              'div',
              { className: 'pl-drawer-wide' },
              h(Input, {
                label: '条件执行 when（可选）',
                value: node.when ?? '',
                placeholder: "例如 vars.env == 'prod'",
                onChange: (value) => onChange((item) => ({ ...item, when: value })),
              }),
            ),
            h(Input, {
              label: '超时（秒）',
              type: 'number',
              value: node.timeoutSeconds ?? 1200,
              onChange: (value) =>
                onChange((item) => ({ ...item, timeoutSeconds: value === '' ? '' : Number(value) })),
            }),
            h(Input, {
              label: '重试次数（1–5）',
              type: 'number',
              value: node.retry?.maxAttempts ?? 1,
              onChange: (value) =>
                onChange((item) => ({
                  ...item,
                  retry: { ...(item.retry ?? {}), maxAttempts: value === '' ? '' : Number(value) },
                })),
            }),
            h(Input, {
              label: '重试间隔（秒）',
              type: 'number',
              value: node.retry?.intervalSeconds ?? 0,
              onChange: (value) =>
                onChange((item) => ({
                  ...item,
                  retry: { ...(item.retry ?? {}), intervalSeconds: value === '' ? '' : Number(value) },
                })),
            }),
            h(
              'div',
              { className: 'pl-drawer-wide' },
              h(SwitchRow, {
                label: '失败继续',
                hint: 'continueOnError：失败不阻断下游',
                checked: node.continueOnError,
                onChange: (checked) => onChange((item) => ({ ...item, continueOnError: checked })),
              }),
            ),
          ),
        ),
      ),
    ),
    h(
      'div',
      { className: 'pl-sheet-footer' },
      h(Btn, { appearance: 'ghost', icon: 'trash-2', onClick: onDelete }, '删除节点'),
      h(Btn, { appearance: 'primary', icon: 'check', onClick: onClose }, '完成'),
    ),
  )
}

function PipelinesTab({ services, snapshot, refreshState, onOpenRun, onOpenConfig }) {
  const [draft, setDraft] = useState(null)
  const [detailTab, setDetailTab] = useState('basic')
  const [activeNodeId, setActiveNodeId] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [validation, setValidation] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmBack, setConfirmBack] = useState(false)
  const [confirmGoConfig, setConfirmGoConfig] = useState(false)
  const [runTarget, setRunTarget] = useState(null)
  const pipelines = snapshot?.pipelines ?? []
  const latestRuns = latestRunMap(snapshot?.runHistory)

  const clearMessages = () => {
    setError('')
    setNotice('')
  }

  const selectPipeline = async (pipeline) => {
    clearMessages()
    try {
      const out = await queryService(services, 'pipeline.get', { id: pipeline.id })
      setDraft(clone(out.pipeline))
      setDetailTab('basic')
      setActiveNodeId(null)
      setDirty(false)
      setValidation(null)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  const startNew = () => {
    setDraft(blankPipeline())
    setDetailTab('basic')
    setActiveNodeId(null)
    setDirty(false)
    setValidation(null)
    clearMessages()
  }

  const edit = (updater) => {
    setDraft((current) => (current ? updater(current) : current))
    setDirty(true)
    setValidation(null)
    clearMessages()
  }

  async function work(task, success) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await task()
      if (success) setNotice(success)
      return result
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const validate = () =>
    work(async () => {
      const out = await queryService(services, 'pipeline.validate', { pipeline: draft })
      setValidation(out)
      setNotice(
        out.errors?.length ? `校验发现 ${out.errors.length} 个问题` : `校验通过：${out.nodes?.length ?? 0} 个节点`,
      )
    })

  const save = () =>
    work(async () => {
      const out = await mutateService(services, 'pipeline.save', { pipeline: draft })
      setDraft(clone(out.pipeline))
      setDirty(false)
      setValidation(null)
      void refreshState()
    }, '流水线已保存')

  const remove = () =>
    work(async () => {
      await mutateService(services, 'pipeline.delete', { id: draft.id })
      setDraft(null)
      setDirty(false)
      setConfirmDelete(false)
      await refreshState()
    }, '流水线已删除')

  const requestBack = () => {
    if (dirty) setConfirmBack(true)
    else setDraft(null)
  }

  const openRun = (pipeline) => {
    clearMessages()
    if ((pipeline.variables ?? []).length === 0) {
      void work(async () => {
        const out = await mutateService(services, 'pipeline.run', { pipelineId: pipeline.id, variables: {} })
        if (out.runId) onOpenRun?.(out.runId)
        void refreshState()
      }, `已触发运行：${pipeline.name}`)
      return
    }
    setRunTarget({
      pipeline,
      values: Object.fromEntries((pipeline.variables ?? []).map((variable) => [variable.name, variable.value ?? ''])),
    })
  }

  const confirmRun = () =>
    work(async () => {
      if (!runTarget) return
      const out = await mutateService(services, 'pipeline.run', {
        pipelineId: runTarget.pipeline.id,
        variables: runTarget.values,
      })
      setRunTarget(null)
      if (out.runId) onOpenRun?.(out.runId)
      void refreshState()
    }, `已触发运行`)

  const runFromEditor = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const out = await mutateService(services, 'pipeline.save', { pipeline: draft })
      const saved = out.pipeline
      setDraft(clone(saved))
      setDirty(false)
      setValidation(null)
      void refreshState()
      const variables = saved.variables ?? []
      if (!variables.length) {
        const started = await mutateService(services, 'pipeline.run', { pipelineId: saved.id, variables: {} })
        if (started.runId) onOpenRun?.(started.runId)
        else setNotice(`已保存并运行：${saved.name}`)
        void refreshState()
      } else {
        setRunTarget({
          pipeline: saved,
          values: Object.fromEntries(variables.map((variable) => [variable.name, variable.value ?? ''])),
        })
        setNotice('流水线已保存，请填写本次运行变量')
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const addStageAt = (index) =>
    edit((current) => {
      const stages = [...(current.stages ?? [])]
      stages.splice(index, 0, { name: uniqueStageName(current), nodes: [] })
      return { ...current, stages }
    })

  const removeStage = (stageIndex) => {
    const removedIds = new Set((draft.stages[stageIndex]?.nodes ?? []).map((node) => node.id))
    edit((current) => ({
      ...current,
      stages: current.stages
        .filter((_, index) => index !== stageIndex)
        .map((stage) => ({
          ...stage,
          nodes: (stage.nodes ?? []).map((node) => ({
            ...node,
            dependsOn: (node.dependsOn ?? []).filter((id) => !removedIds.has(id)),
          })),
        })),
    }))
    if (activeNodeId && removedIds.has(activeNodeId)) setActiveNodeId(null)
  }

  const addNode = (stageIndex, type) => {
    const node = blankNode(type)
    node.name = uniqueNodeName(draft, node.name)
    edit((current) => ({
      ...current,
      stages: current.stages.map((stage, index) =>
        index === stageIndex ? { ...stage, nodes: [...(stage.nodes ?? []), node] } : stage,
      ),
    }))
    setActiveNodeId(node.id)
  }

  const updateNode = (nodeId, updater) =>
    edit((current) => ({
      ...current,
      stages: current.stages.map((stage) => ({
        ...stage,
        nodes: (stage.nodes ?? []).map((node) => (node.id === nodeId ? updater(node) : node)),
      })),
    }))

  const removeNode = (nodeId) => {
    edit((current) => ({
      ...current,
      stages: current.stages.map((stage) => ({
        ...stage,
        nodes: (stage.nodes ?? [])
          .filter((node) => node.id !== nodeId)
          .map((node) => ({
            ...node,
            dependsOn: (node.dependsOn ?? []).filter((id) => id !== nodeId),
          })),
      })),
    }))
    setActiveNodeId(null)
  }

  const renderRunDialog = () =>
    runTarget &&
    h(
      Dialog,
      {
        open: true,
        className: 'pl-studio-modal',
        rootClassName: 'pl-studio-modal-root',
        title: `立即运行 · ${runTarget.pipeline.name}`,
        width: 520,
        size: 'md',
        footer: null,
        onCancel: () => {
          if (!busy) setRunTarget(null)
        },
        destroyOnHidden: true,
      },
      h(
        'div',
        { className: 'pl-list' },
        error && h(Banner, { tone: 'error' }, error),
        h('p', { className: 'pl-muted' }, '填写本次运行使用的变量值，默认使用流水线中保存的默认值。'),
        (runTarget.pipeline.variables ?? []).map((variable) =>
          h(Input, {
            key: variable.name,
            label: `${variable.name}${variable.secret ? '（密钥）' : ''}`,
            type: variable.secret ? 'password' : 'text',
            value: runTarget.values[variable.name] ?? '',
            onChange: (value) =>
              setRunTarget((current) =>
                current ? { ...current, values: { ...current.values, [variable.name]: value } } : current,
              ),
          }),
        ),
        h(
          'div',
          { className: 'pl-row pl-modal-actions' },
          h(Btn, { appearance: 'ghost', onClick: () => setRunTarget(null), disabled: busy }, '取消'),
          h(Btn, { appearance: 'primary', icon: 'play', onClick: confirmRun, disabled: busy }, '立即运行'),
        ),
      ),
    )

  // ---- 列表视图 ----
  if (!draft) {
    const runHistory = snapshot?.runHistory ?? []
    const runners = snapshot?.runners ?? []
    const totalStages = pipelines.reduce((sum, p) => sum + (p.stages?.length ?? 0), 0)
    const totalNodes = pipelines.reduce(
      (sum, p) => sum + (p.stages ?? []).reduce((acc, s) => acc + (s.nodes?.length ?? 0), 0),
      0,
    )
    const activeRuns = runHistory.filter((item) => isRunActive(item.state)).length
    const succeededRuns = runHistory.filter((item) => item.state === 'succeeded').length
    const failedRuns = runHistory.filter((item) => item.state === 'failed').length
    const verifiedRunners = runners.filter((item) => item.verified).length
    const successRate = runHistory.length > 0 ? `${Math.round((succeededRuns / runHistory.length) * 100)}%` : '—'

    const listBanner = h(
      React.Fragment,
      null,
      error && h(Banner, { tone: 'error' }, error),
      notice && h(Banner, { tone: 'success' }, notice),
    )
    return h(
      'div',
      { className: 'pl-list-page pl-studio-section' },
      listBanner,
      h(
        'div',
        { className: 'pl-row pl-row-between pl-list-head' },
        h(
          'div',
          { className: 'pl-list-head-copy' },
          h('h2', { className: 'pl-section-title' }, `流水线（${pipelines.length}）`),
          h('p', { className: 'pl-muted' }, '可视化编排阶段与节点，随时触发运行并在状态图中实时追踪执行流向与日志。'),
        ),
        h(Btn, { appearance: 'primary', icon: 'plus', onClick: startNew, disabled: busy }, '新建流水线'),
      ),
      h(
        'div',
        { className: 'pl-kpi-grid', 'aria-label': '工作台概览' },
        h(
          'div',
          { className: 'pl-kpi-card', style: { '--kpi-accent': 'var(--pl-kpi-cyan)' } },
          h('span', { className: 'pl-kpi-label' }, '流水线资产'),
          h('strong', { className: 'pl-kpi-value' }, String(pipelines.length)),
          h('small', { className: 'pl-kpi-sub' }, `${totalStages} 个阶段 · ${totalNodes} 个节点`),
        ),
        h(
          'div',
          { className: 'pl-kpi-card', style: { '--kpi-accent': 'var(--pl-kpi-blue)' } },
          h('span', { className: 'pl-kpi-label' }, '累计运行'),
          h('strong', { className: 'pl-kpi-value' }, String(runHistory.length)),
          h('small', { className: 'pl-kpi-sub' }, activeRuns > 0 ? `${activeRuns} 条正在活跃执行` : '当前无活跃运行'),
        ),
        h(
          'div',
          { className: 'pl-kpi-card', style: { '--kpi-accent': 'var(--pl-kpi-emerald)' } },
          h('span', { className: 'pl-kpi-label' }, '执行成功率'),
          h('strong', { className: 'pl-kpi-value' }, successRate),
          h('small', { className: 'pl-kpi-sub' }, `成功 ${succeededRuns} · 失败 ${failedRuns}`),
        ),
        h(
          'div',
          { className: 'pl-kpi-card', style: { '--kpi-accent': 'var(--pl-kpi-violet)' } },
          h('span', { className: 'pl-kpi-label' }, 'Runner 机器'),
          h('strong', { className: 'pl-kpi-value' }, String(runners.length)),
          h('small', { className: 'pl-kpi-sub' }, `已验证指纹 ${verifiedRunners} 台`),
        ),
      ),
      !pipelines.length
        ? h(
            'div',
            { className: 'pl-card pl-empty-card' },
            h(Empty, {
              title: '还没有保存的流水线',
              message: '点击「新建流水线」，在可视化画布中自由编排阶段与节点能力。',
              action: h(Btn, { appearance: 'primary', icon: 'plus', onClick: startNew }, '新建流水线'),
            }),
          )
        : h(
            'div',
            { className: 'pl-pipeline-table', role: 'table', 'aria-label': '流水线列表' },
            h(
              'div',
              { className: 'pl-pipeline-table-head', role: 'row' },
              h('span', { role: 'columnheader' }, '流水线与阶段拓扑'),
              h('span', { role: 'columnheader' }, '最近运行'),
              h('span', { role: 'columnheader' }, '触发时间'),
              h('span', { role: 'columnheader', className: 'pl-align-end' }, '操作'),
            ),
            pipelines.map((pipeline) => {
              const latest = latestRuns.get(pipeline.id)
              const stages = pipeline.stages ?? []
              const nodeCount = stages.reduce((sum, stage) => sum + (stage.nodes?.length ?? 0), 0)
              const varCount = (pipeline.variables ?? []).length
              const notifyCount = countEnabledNotificationEvents(pipeline.notifications)
              return h(
                'div',
                { key: pipeline.id, className: 'pl-pipeline-row', role: 'row', 'data-testid': `cicd-pipeline-row-${pipeline.id}` },
                h(
                  'div',
                  { className: 'pl-pipeline-cell-lead', role: 'cell' },
                  h('span', { className: 'pl-row-mark', 'aria-hidden': 'true' }, h(Icon, { name: 'git-branch', size: 17 })),
                  h(
                    'div',
                    { className: 'pl-pipeline-main' },
                    h('strong', { className: 'pl-pipeline-name' }, pipeline.name),
                    pipeline.description && h('span', { className: 'pl-muted pl-pipeline-desc' }, pipeline.description),
                    h(
                      'span',
                      { className: 'pl-muted pl-pipeline-meta' },
                      `${stages.length} 个阶段 · ${nodeCount} 个节点${varCount ? ` · ${varCount} 个变量` : ''}${notifyCount ? ` · ${notifyCount} 项通知` : ''} · 更新于 ${formatTime(pipeline.updatedAt)}`,
                    ),
                    stages.length > 0 &&
                      h(
                        'div',
                        { className: 'pl-stage-topo', 'aria-hidden': 'true' },
                        stages.slice(0, 4).map((stage, idx) =>
                          h(
                            React.Fragment,
                            { key: idx },
                            idx > 0 && h('span', { className: 'pl-stage-topo-arrow' }, '→'),
                            h(
                              'span',
                              { className: 'pl-stage-topo-chip' },
                              h('b', null, String(idx + 1).padStart(2, '0')),
                              stage.name || `阶段 ${idx + 1}`,
                            ),
                          ),
                        ),
                        stages.length > 4 && h('span', { className: 'pl-stage-topo-more' }, `+${stages.length - 4}`),
                      ),
                  ),
                ),
                h(
                  'div',
                  { className: 'pl-pipeline-status', role: 'cell' },
                  latest
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'pl-run-link',
                          title: '查看运行状态图',
                          onClick: () => onOpenRun?.(latest.id),
                        },
                        h(StateTag, { state: latest.state }),
                        latest.pendingApprovals > 0 && h(Tag, { tone: 'warn' }, `待审批 ${latest.pendingApprovals}`),
                      )
                    : h('span', { className: 'pl-muted' }, '尚未运行'),
                ),
                h(
                  'div',
                  { className: 'pl-pipeline-time', role: 'cell' },
                  latest
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'pl-run-link pl-muted',
                          title: '查看运行状态图',
                          onClick: () => onOpenRun?.(latest.id),
                        },
                        formatTime(latest.startedAt),
                      )
                    : h('span', { className: 'pl-muted' }, '-'),
                ),
                h(
                  'div',
                  { className: 'pl-pipeline-actions', role: 'cell' },
                  h(
                    Btn,
                    {
                      appearance: 'primary',
                      icon: 'play',
                      onClick: () => openRun(pipeline),
                      disabled: busy,
                    },
                    '立即运行',
                  ),
                  h(Btn, { icon: 'settings', onClick: () => selectPipeline(pipeline) }, '设置'),
                ),
              )
            }),
          ),
      renderRunDialog(),
    )
  }

  // ---- 详情编排工作台视图 ----
  const activeNode = activeNodeId
    ? draft.stages.flatMap((stage) => stage.nodes ?? []).find((node) => node.id === activeNodeId) ?? null
    : null
  const draftStageCount = (draft.stages ?? []).length
  const draftNodeCount = (draft.stages ?? []).reduce((sum, stage) => sum + (stage.nodes?.length ?? 0), 0)
  const draftVarCount = (draft.variables ?? []).length
  const draftNotifyCount = countEnabledNotificationEvents(draft.notifications)
  const draftReferencedChannels = new Set(
    NOTIFICATION_EVENT_KEYS.flatMap((key) =>
      draft.notifications?.events?.[key]?.enabled ? (draft.notifications?.events?.[key]?.channelIds ?? []) : [],
    ),
  )
  const draftChannelCount = draftReferencedChannels.size
  const sourceKindLabel = {
    none: '空运行工作区',
    local: '本地目录快照',
    github: 'GitHub 仓库克隆',
  }[draft.source?.kind ?? 'none'] ?? '空运行工作区'

  const basicPane = h(
    'div',
    { className: 'pl-tab-pane pl-basic-layout' },
    h(
      'div',
      { className: 'pl-basic-main' },
      h(
        'section',
        { className: 'pl-card' },
        h('h3', { className: 'pl-section-title' }, '基本信息'),
        h(
          'div',
          { className: 'pl-grid' },
          h(Input, {
            label: '流水线名称',
            value: draft.name,
            placeholder: '例如：生产服务构建与门禁发布',
            onChange: (value) => edit((current) => ({ ...current, name: value })),
          }),
          h(Input, {
            label: '最大并行节点数（1–16）',
            type: 'number',
            value: draft.maxParallelNodes,
            onChange: (value) => edit((current) => ({ ...current, maxParallelNodes: value === '' ? '' : Number(value) })),
          }),
          h(
            'div',
            { className: 'pl-field-wide' },
            h(Area, {
              label: '描述（可选）',
              value: draft.description,
              placeholder: '说明该流水线的目标环境、触发时机或交付产物',
              rows: 2,
              onChange: (value) => edit((current) => ({ ...current, description: value })),
            }),
          ),
        ),
      ),
      h(
        'section',
        { className: 'pl-card' },
        h('h3', { className: 'pl-section-title' }, '代码来源'),
        h(
          'div',
          { className: 'pl-grid' },
          h(SelectBox, {
            label: '代码来源',
            value: draft.source?.kind ?? 'none',
            options: [
              { value: 'none', label: '不使用代码来源' },
              { value: 'local', label: '本地目录快照' },
              { value: 'github', label: 'GitHub 仓库' },
            ],
            onChange: (value) => edit((current) => ({ ...current, source: { ...current.source, kind: value } })),
          }),
          draft.source?.kind === 'local' &&
            h(Input, {
              label: '本地项目目录（绝对路径）',
              value: draft.source.directory,
              placeholder: 'D:/projects/app',
              onChange: (value) => edit((current) => ({ ...current, source: { ...current.source, directory: value } })),
            }),
          draft.source?.kind === 'github' &&
            h(Input, {
              label: 'GitHub 仓库地址',
              value: draft.source.repository,
              placeholder: 'https://github.com/org/repo',
              onChange: (value) => edit((current) => ({ ...current, source: { ...current.source, repository: value } })),
            }),
          draft.source?.kind === 'github' &&
            h(Input, {
              label: '分支或标签',
              value: draft.source.ref,
              placeholder: 'main',
              onChange: (value) => edit((current) => ({ ...current, source: { ...current.source, ref: value } })),
            }),
        ),
        h(
          'p',
          { className: 'pl-muted' },
          '启用代码来源时，运行前会把源码准备到本次运行的共享工作区；节点在工作区内执行。',
        ),
      ),
    ),
    h(
      'aside',
      { className: 'pl-blueprint-card', 'aria-label': '流水线配置摘要' },
      h(
        'div',
        { className: 'pl-blueprint-head' },
        h('span', { className: 'pl-sheet-mark' }, h(Icon, { name: 'git-branch', size: 18 })),
        h(
          'div',
          null,
          h('strong', null, '流水线蓝图概览'),
          h('small', { className: 'pl-muted' }, draft.id ? `已保存 · ${draft.id}` : '草稿尚未保存'),
        ),
      ),
      h(
        'div',
        { className: 'pl-blueprint-parts' },
        h('div', null, h('span', null, '编排阶段'), h('b', null, `${draftStageCount} 阶段`)),
        h('div', null, h('span', null, '执行节点'), h('b', null, `${draftNodeCount} 节点`)),
        h('div', null, h('span', null, '运行变量'), h('b', null, `${draftVarCount} 项`)),
      ),
      h(
        'div',
        { className: 'pl-blueprint-rows' },
        h('div', { className: 'pl-blueprint-row' }, h('span', null, '代码工作区'), h('b', null, sourceKindLabel)),
        h('div', { className: 'pl-blueprint-row' }, h('span', null, '并行度上限'), h('b', null, `${draft.maxParallelNodes ?? 4} 并发`)),
        h(
          'div',
          { className: 'pl-blueprint-row' },
          h('span', null, '通知提醒'),
          h(
            'b',
            null,
            draftNotifyCount > 0 ? `已开启 ${draftNotifyCount} 项 · ${draftChannelCount} 渠道` : '未开启',
          ),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'pl-blueprint-jump',
          onClick: () => setDetailTab('flow'),
        },
        h('span', null, '前往可视化流程画布编排节点'),
        h(Icon, { name: 'arrow-right', size: 15 }),
      ),
    ),
  )

  const variablesPane = h(
    'div',
    { className: 'pl-tab-pane pl-vars-layout' },
    h(
      'div',
      { className: 'pl-row pl-row-between' },
      h(
        'div',
        null,
        h('h3', { className: 'pl-section-title' }, `流水线变量（${(draft.variables ?? []).length}）`),
        h(
          'p',
          { className: 'pl-muted' },
          '脚本/参数中用 ${{ vars.变量名 }} 引用；密钥变量会作为环境变量注入并在日志中脱敏。',
        ),
      ),
      h(
        Btn,
        {
          appearance: 'primary',
          icon: 'plus',
          onClick: () =>
            edit((current) => ({
              ...current,
              variables: [
                ...(current.variables ?? []),
                { name: uniqueVariableName(current), value: '', secret: false },
              ],
            })),
        },
        '添加变量',
      ),
    ),
    !(draft.variables ?? []).length
      ? h('div', { className: 'pl-card pl-empty-card' }, h('p', { className: 'pl-muted' }, '暂无变量。添加后可在运行流水线时填写本次使用的值。'))
      : (draft.variables ?? []).map((variable, index) =>
          h(
            'div',
            { key: index, className: 'pl-card pl-var-card' },
            h(
              'div',
              { className: 'pl-var-card-head' },
              h(
                'span',
                { className: 'pl-var-expr pl-code' },
                h(Icon, { name: variable.secret ? 'lock-keyhole' : 'key-round', size: 13 }),
                `\${{ vars.${variable.name || 'name'} }}`,
              ),
              variable.secret && h(Tag, { tone: 'warn' }, '密钥自动脱敏'),
            ),
            h(
              'div',
              { className: 'pl-var-row' },
              h(
                'div',
                { className: 'pl-grow' },
                h(Input, {
                  label: '变量名',
                  value: variable.name,
                  onChange: (value) =>
                    edit((current) => ({
                      ...current,
                      variables: current.variables.map((item, i) => (i === index ? { ...item, name: value } : item)),
                    })),
                }),
              ),
              h(
                'div',
                { className: 'pl-grow' },
                h(Input, {
                  label: '默认值',
                  type: variable.secret ? 'password' : 'text',
                  value: variable.value,
                  onChange: (value) =>
                    edit((current) => ({
                      ...current,
                      variables: current.variables.map((item, i) => (i === index ? { ...item, value } : item)),
                    })),
                }),
              ),
              h(
                'div',
                { className: 'pl-var-switch' },
                h(SwitchRow, {
                  label: '密钥',
                  checked: variable.secret,
                  onChange: (checked) =>
                    edit((current) => ({
                      ...current,
                      variables: current.variables.map((item, i) => (i === index ? { ...item, secret: checked } : item)),
                    })),
                }),
              ),
              h(
                'div',
                { className: 'pl-var-actions' },
                h(
                  Btn,
                  {
                    appearance: 'ghost',
                    icon: 'trash-2',
                    onClick: () =>
                      edit((current) => ({
                        ...current,
                        variables: current.variables.filter((_, i) => i !== index),
                      })),
                  },
                  '删除',
                ),
              ),
            ),
          ),
        ),
  )

  const flowPane = h(
    'div',
    { className: 'pl-flow-workbench' },
    h(
      'div',
      { className: 'pl-flow-canvas-pane' },
      h(PipelineFlow, {
        draft,
        snapshot,
        activeNodeId,
        onEdit: edit,
        onAddNode: addNode,
        onOpenNode: setActiveNodeId,
        onRemoveStage: removeStage,
        onAddStageAt: addStageAt,
      }),
    ),
    activeNode &&
      h(NodeConfigDrawer, {
        node: activeNode,
        pipeline: draft,
        snapshot,
        onChange: (updater) => updateNode(activeNode.id, updater),
        onDelete: () => removeNode(activeNode.id),
        onClose: () => setActiveNodeId(null),
      }),
  )

  const requestOpenGlobalConfig = () => {
    if (!onOpenConfig) return
    if (dirty) setConfirmGoConfig(true)
    else onOpenConfig()
  }

  const notificationsPane = h(PipelineNotificationsPane, {
    draft,
    snapshot,
    services,
    refreshState,
    onEdit: edit,
    onOpenGlobalConfig: onOpenConfig ? requestOpenGlobalConfig : null,
  })

  const detailTabItems = [
    ['basic', '基础信息'],
    ['variables', '变量设置'],
    ['flow', '流程配置'],
    ['notifications', draftNotifyCount > 0 ? `通知提醒 (${draftNotifyCount})` : '通知提醒'],
  ]
  const selectDetailTab = (key) => {
    setDetailTab(key)
    if (key !== 'flow') setActiveNodeId(null)
  }

  return h(
    'div',
    { className: 'pl-detail pl-editor-studio' },
    h(
      'div',
      { className: 'pl-editor-bar' },
      h(
        'div',
        { className: 'pl-editor-bar-left' },
        h(Btn, { appearance: 'ghost', icon: 'arrow-left', onClick: requestBack, disabled: busy }, '返回列表'),
        h(
          'div',
          { className: 'pl-detail-title' },
          h('h2', null, draft.id ? draft.name || '未命名流水线' : '新建流水线'),
          h(
            'span',
            { className: 'pl-studio-badge' },
            draft.id ? '已保存' : '草稿',
          ),
          dirty && h(Tag, { tone: 'warn' }, '有未保存修改'),
        ),
      ),
      h(
        'div',
        {
          className: 'pl-editor-seg',
          role: 'tablist',
          'aria-label': '流水线编辑页签',
          onKeyDown: (event) => handleTabListKeyDown(event, detailTab, selectDetailTab),
        },
        detailTabItems.map(([key, label]) =>
          h(
            'button',
            {
              key,
              type: 'button',
              role: 'tab',
              'aria-selected': detailTab === key ? 'true' : 'false',
              tabIndex: detailTab === key ? 0 : -1,
              'data-tab-key': key,
              className: 'pl-editor-seg-btn',
              'data-active': detailTab === key ? 'true' : undefined,
              onClick: () => selectDetailTab(key),
            },
            label,
          ),
        ),
      ),
      h(
        'div',
        { className: 'pl-row pl-editor-ops' },
        h(Btn, { icon: 'check', onClick: validate, disabled: busy }, '校验'),
        h(Btn, { appearance: 'secondary', onClick: save, disabled: busy }, '保存'),
        h(Btn, { appearance: 'primary', icon: 'play', onClick: runFromEditor, disabled: busy }, '运行'),
        draft.id &&
          h(
            Btn,
            { appearance: 'ghost', icon: 'trash-2', onClick: () => setConfirmDelete(true), disabled: busy },
            '删除',
          ),
      ),
    ),
    (error || notice || validation?.errors?.length > 0) &&
      h(
        'div',
        { className: 'pl-editor-notices' },
        error && h(Banner, { tone: 'error' }, error),
        notice && h(Banner, { tone: 'success' }, notice),
        validation?.errors?.length > 0 &&
          h(
            Banner,
            { tone: 'error' },
            h(
              'ul',
              { style: { margin: 0, paddingInlineStart: 18 } },
              validation.errors.map((item, index) =>
                h('li', { key: index }, `${item.path ? `${item.path}: ` : ''}${item.message}`),
              ),
            ),
          ),
      ),
    detailTab === 'basic'
      ? basicPane
      : detailTab === 'variables'
        ? variablesPane
        : detailTab === 'notifications'
          ? notificationsPane
          : flowPane,
    confirmDelete &&
      h(
        ConfirmDialog,
        {
          open: true,
          rootClassName: 'pl-studio-modal-root',
          title: '删除流水线',
          destructive: true,
          confirmOnEnter: false,
          busy,
          confirmLabel: '删除',
          cancelLabel: '取消',
          onCancel: () => setConfirmDelete(false),
          onConfirm: remove,
        },
        h('p', null, `确定删除流水线「${draft.name}」吗？运行记录会保留，但无法再通过该流水线触发运行。`),
      ),
    confirmBack &&
      h(
        ConfirmDialog,
        {
          open: true,
          rootClassName: 'pl-studio-modal-root',
          title: '放弃修改',
          destructive: true,
          confirmOnEnter: false,
          confirmLabel: '放弃修改',
          cancelLabel: '继续编辑',
          onCancel: () => setConfirmBack(false),
          onConfirm: () => {
            setConfirmBack(false)
            setDraft(null)
            setDirty(false)
            setValidation(null)
            clearMessages()
          },
        },
        h('p', null, '当前有未保存的修改，返回列表后将丢失这些修改。'),
      ),
    confirmGoConfig &&
      h(
        ConfirmDialog,
        {
          open: true,
          rootClassName: 'pl-studio-modal-root',
          title: '前往插件配置页',
          destructive: true,
          confirmOnEnter: false,
          confirmLabel: '放弃草稿并前往',
          cancelLabel: '留在当前页',
          onCancel: () => setConfirmGoConfig(false),
          onConfirm: () => {
            setConfirmGoConfig(false)
            onOpenConfig?.()
          },
        },
        h('p', null, '当前流水线有未保存的修改，切换至插件「配置」页将丢失草稿（也可直接点击当前页「新建通知渠道」在不离开编辑器的情况下创建渠道）。'),
      ),
    renderRunDialog(),
  )
}

// ---- 运行记录 ----------------------------------------------------------------

const RUN_GRAPH_LEGEND = ['running', 'waiting_approval', 'succeeded', 'failed', 'skipped', 'cancelled', 'pending']
const RUN_GRAPH_EDGE_TONES = ['flow', 'done', 'error', 'blocked', 'idle', 'muted']
const RUN_GRAPH_PARTICLES = [0, 1, 2, 3]
const RUN_GRAPH_EDGE_DURATION = { flow: 1.05, done: 2.6 }

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function runNodeDurationText(node, nowMs = Date.now()) {
  if (node.durationMs !== undefined && node.durationMs !== null) return formatDuration(node.durationMs)
  if ((node.state === 'running' || node.state === 'waiting_approval') && node.startedAt) {
    const started = Date.parse(node.startedAt)
    if (Number.isFinite(started)) return formatDuration(Math.max(0, nowMs - started))
  }
  return ''
}

function pillStyle(rect) {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
}

function stateGlyphName(state) {
  if (state === 'succeeded') return 'check'
  if (state === 'failed') return 'circle-alert'
  if (state === 'waiting_approval') return 'shield-alert'
  if (state === 'cancelled' || state === 'skipped') return 'minus'
  return null
}

function RunGraphNode({ node, position, selected, nowMs, onSelect }) {
  const definition = NODE_DEFINITIONS[node.type]
  const state = node.state ?? 'unknown'
  const stateLabel = STATE_LABEL[state] ?? state
  const duration = runNodeDurationText(node, nowMs)
  const meta = definition?.label ?? node.type
  const glyph = stateGlyphName(state)
  return h(
    'button',
    {
      type: 'button',
      className: 'pl-rg-node',
      'data-state': state,
      'data-type': node.type,
      'data-selected': selected ? 'true' : undefined,
      'aria-pressed': selected ? 'true' : 'false',
      'aria-label': `节点 ${node.name}，状态 ${stateLabel}`,
      'data-testid': `cicd-rg-node-${node.id}`,
      title: `${node.name} · ${stateLabel}${node.error ? `：${node.error}` : ''}`,
      style: { left: position.x, top: position.y, width: position.width, height: position.height },
      onClick: () => onSelect?.(node.id),
    },
    h(
      'span',
      { className: 'pl-rg-node-head' },
      h('span', { className: 'pl-rg-node-icon' }, h(Icon, { name: definition?.icon ?? 'file', size: 15 })),
      h(
        'span',
        { className: 'pl-rg-node-title' },
        h('span', { className: 'pl-rg-node-name' }, node.name),
        h('span', { className: 'pl-rg-node-meta' }, meta),
      ),
    ),
    h(
      'span',
      { className: 'pl-rg-node-foot' },
      h(
        'span',
        { className: 'pl-rg-state', 'data-state': state },
        glyph && h('span', { className: 'pl-rg-state-icon', 'aria-hidden': 'true' }, h(Icon, { name: glyph, size: 11 })),
        stateLabel,
      ),
      h(
        'span',
        { className: 'pl-rg-node-badges' },
        node.attempts > 1 && h('span', { className: 'pl-rg-node-attempt' }, `×${node.attempts}`),
        duration && h('span', { className: 'pl-rg-node-duration' }, duration),
      ),
    ),
  )
}

function RunGraphView({ run, selectedNodeId, onSelectNode, zoom, nowMs, onScaleChange }) {
  const wrapRef = useRef(null)
  const rawId = useId()
  const svgPrefix = useMemo(() => `pl-rg-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`, [rawId])
  const [availableWidth, setAvailableWidth] = useState(0)
  useEffect(() => {
    const element = wrapRef.current
    if (!element) return undefined
    const measure = () => setAvailableWidth(element.clientWidth || 0)
    measure()
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  const nodes = run?.nodes ?? []
  const layout = useMemo(() => layoutRunGraph(nodes), [nodes])
  const positions = useMemo(() => new Map(layout.nodes.map((item) => [item.id, item])), [layout])
  const edges = useMemo(
    () => layout.edges.map((edge, index) => ({ ...edge, gradId: `${svgPrefix}-grad-${index}` })),
    [layout, svgPrefix],
  )
  const reducedMotion = prefersReducedMotion()

  const fitScale = useMemo(() => {
    const rawScale = availableWidth > 0 ? (availableWidth - 20) / layout.width : 1
    return Math.min(1, Math.max(0.58, rawScale))
  }, [availableWidth, layout.width])
  const scale = zoom === null || zoom === undefined ? fitScale : Math.min(1.5, Math.max(0.5, zoom))

  useEffect(() => {
    onScaleChange?.(scale, fitScale)
  }, [scale, fitScale, onScaleChange])

  if (!nodes.length) return h('p', { className: 'pl-muted' }, '本次运行没有节点。')

  const startIcon = layout.start.tone === 'error' ? 'circle-alert' : 'play'
  const endIcon =
    layout.end.tone === 'error' ? 'circle-alert' : layout.end.tone === 'flow' ? 'activity' : 'circle-check'

  return h(
    'div',
    {
      ref: wrapRef,
      className: 'pl-rg-view',
      'data-run-state': run?.state ?? 'pending',
      role: 'group',
      'aria-label': '节点运行状态图',
    },
    h(
      'div',
      { className: 'pl-rg-scroll' },
      h(
        'div',
        {
          className: 'pl-rg-canvas',
          style: { width: Math.round(layout.width * scale), height: Math.round(layout.height * scale) },
        },
        h(
          'div',
          {
            className: 'pl-rg-stage',
            style: { width: layout.width, height: layout.height, transform: `scale(${scale})` },
          },
          layout.stages.map((stage) =>
            h('div', {
              key: `box-${stage.key}`,
              className: 'pl-rg-stagebox',
              'data-state': stage.state,
              'aria-hidden': 'true',
              style: { left: stage.x, top: stage.y, width: stage.width, height: stage.height },
            }),
          ),
          layout.stages.map((stage) =>
            h(
              'div',
              {
                key: `head-${stage.key}`,
                className: 'pl-rg-stagehead',
                'data-state': stage.state,
                style: {
                  left: stage.header.x,
                  top: stage.header.y,
                  width: stage.header.width,
                  height: stage.header.height,
                },
                title: `${stage.name}：已完成 ${stage.counts.completed} / 共 ${stage.counts.total} 个节点`,
              },
              h('span', { className: 'pl-rg-stage-index' }, stage.label),
              h('span', { className: 'pl-rg-stage-sep' }, '/'),
              h('span', { className: 'pl-rg-stage-name' }, stage.name),
              h('span', { className: 'pl-rg-stage-count' }, `${stage.counts.completed}/${stage.counts.total}`),
            ),
          ),
          h(
            'svg',
            {
              className: 'pl-rg-edges',
              width: layout.width,
              height: layout.height,
              viewBox: `0 0 ${layout.width} ${layout.height}`,
              'aria-hidden': 'true',
            },
            h(
              'defs',
              null,
              RUN_GRAPH_EDGE_TONES.map((tone) =>
                h(
                  'marker',
                  {
                    key: tone,
                    id: `${svgPrefix}-arrow-${tone}`,
                    className: 'pl-rg-arrow',
                    'data-tone': tone,
                    viewBox: '0 0 10 10',
                    refX: '8.4',
                    refY: '5',
                    markerWidth: '7.5',
                    markerHeight: '7.5',
                    markerUnits: 'userSpaceOnUse',
                    orient: 'auto',
                  },
                  h('path', {
                    d: 'M 2.2 1.8 L 8.4 5 L 2.2 8.2',
                    fill: 'none',
                    strokeWidth: '1.75',
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }),
                ),
              ),
              edges.map((edge) =>
                h(
                  'linearGradient',
                  {
                    key: edge.id,
                    id: edge.gradId,
                    className: 'pl-rg-edge-grad',
                    'data-tone': edge.tone,
                    gradientUnits: 'userSpaceOnUse',
                    x1: edge.gradient.x1,
                    y1: edge.gradient.y1,
                    x2: edge.gradient.x2,
                    y2: edge.gradient.y2,
                  },
                  h('stop', { offset: '0%', className: 'pl-rg-stop-1' }),
                  h('stop', { offset: '50%', className: 'pl-rg-stop-2' }),
                  h('stop', { offset: '100%', className: 'pl-rg-stop-3' }),
                ),
              ),
            ),
            edges.map((edge) => {
              const animated = runGraphEdgeAnimated(edge.tone) && !reducedMotion
              const duration = RUN_GRAPH_EDGE_DURATION[edge.tone] ?? 1.5
              const stroke = { stroke: `url(#${edge.gradId})` }
              const arrow = `url(#${svgPrefix}-arrow-${edge.tone})`
              const fromPt = edge.fromPoint ?? { x: edge.gradient.x1, y: edge.gradient.y1 }
              return h(
                'g',
                { key: edge.id, className: 'pl-rg-edge', 'data-tone': edge.tone, 'data-route': edge.route },
                h('path', { className: 'pl-rg-edge-halo', d: edge.path, style: stroke }),
                h('path', {
                  className: 'pl-rg-edge-line',
                  d: edge.path,
                  style: stroke,
                  markerEnd: arrow,
                }),
                animated && h('path', { className: 'pl-rg-edge-dash', d: edge.path, style: stroke }),
                h('circle', {
                  className: 'pl-rg-socket pl-rg-socket-source',
                  cx: fromPt.x,
                  cy: fromPt.y,
                  r: 3.1,
                }),
                animated &&
                  RUN_GRAPH_PARTICLES.map((index) =>
                    h(
                      'circle',
                      {
                        key: index,
                        className: index === 0 ? 'pl-rg-particle pl-rg-particle-lead' : 'pl-rg-particle',
                        r: edge.tone === 'flow' ? (index === 0 ? 4 : 2.5) : index === 0 ? 3.3 : 2.1,
                      },
                      h('animateMotion', {
                        dur: `${duration}s`,
                        begin: `${(-index * duration / RUN_GRAPH_PARTICLES.length).toFixed(2)}s`,
                        repeatCount: 'indefinite',
                        path: edge.path,
                      }),
                    ),
                  ),
              )
            }),
          ),
          h(
            'div',
            {
              className: 'pl-rg-pill',
              'data-tone': 'start',
              'data-state': layout.start.tone ?? 'idle',
              style: pillStyle(layout.start),
            },
            h(Icon, { name: startIcon, size: 12 }),
            h('span', null, '开始'),
          ),
          h(
            'div',
            {
              className: 'pl-rg-pill',
              'data-tone': 'end',
              'data-state': layout.end.tone ?? 'idle',
              style: pillStyle(layout.end),
            },
            h(Icon, { name: endIcon, size: 12 }),
            h('span', null, '结束'),
          ),
          nodes.map((node) => {
            const position = positions.get(node.id)
            if (!position) return null
            return h(RunGraphNode, {
              key: node.id,
              node,
              position,
              selected: node.id === selectedNodeId,
              nowMs,
              onSelect: onSelectNode,
            })
          }),
        ),
      ),
    ),
  )
}

function RunNodeCard({ node, names, selected, nowMs }) {
  const definition = NODE_DEFINITIONS[node.type]
  const deps = (node.dependsOn ?? []).map((id) => names.get(id) ?? id)
  const outputs = node.outputs ?? {}
  const duration = runNodeDurationText(node, nowMs)
  const [logOpen, setLogOpen] = useState(Boolean(selected))
  useEffect(() => {
    if (selected) setLogOpen(true)
  }, [selected])
  const outputTags = [
    outputs.image && ['镜像', outputs.image],
    outputs.path && ['文件', outputs.path],
    outputs.objectKey && ['COS 对象', outputs.objectKey],
    outputs.bytes !== undefined && ['大小', `${outputs.bytes} B`],
    outputs.url && ['地址', outputs.url],
    outputs.container && ['容器', outputs.container],
    outputs.status !== undefined && ['状态码', String(outputs.status)],
  ].filter(Boolean)
  return h(
    'div',
    {
      id: `cicd-run-node-${node.id}`,
      className: 'pl-node-card',
      'data-state': node.state ?? 'unknown',
      'data-selected': selected ? 'true' : undefined,
    },
    h(
      'div',
      { className: 'pl-node-head' },
      h('span', { className: 'pl-node-card-icon' }, h(Icon, { name: definition?.icon ?? 'file', size: 15 })),
      h('strong', { className: 'pl-node-card-title' }, node.name),
      h(Tag, { tone: 'info' }, definition?.label ?? node.type),
      h(StateTag, { state: node.state }),
      node.attempts > 1 && h('span', { className: 'pl-node-badge' }, `尝试 ${node.attempts} 次`),
      duration && h('span', { className: 'pl-node-duration' }, duration),
    ),
    deps.length > 0 && h('span', { className: 'pl-muted pl-node-deps' }, `上游依赖：${deps.join('、')}`),
    node.error && h(Banner, { tone: 'error' }, node.error),
    outputTags.length > 0 &&
      h(
        'div',
        { className: 'pl-node-outputs' },
        outputTags.map(([label, value]) =>
          h(
            'span',
            { key: label, className: 'pl-node-output-chip' },
            h('span', { className: 'pl-muted' }, `${label} `),
            h('code', { className: 'pl-code' }, value),
          ),
        ),
      ),
    outputs.body && h('pre', { className: 'pl-log' }, String(outputs.body).slice(-1500)),
    outputs.stdout && h('pre', { className: 'pl-log' }, String(outputs.stdout).slice(-1500)),
    h(
      'details',
      {
        className: 'pl-log-details',
        open: logOpen,
        onToggle: (event) => setLogOpen(event.currentTarget.open),
      },
      h('summary', { className: 'pl-log-summary' }, '查看节点日志'),
      h('pre', { className: 'pl-log' }, node.log || '暂无日志'),
    ),
  )
}

function RunDetail({ services, runId, onCancel, showNotice }) {
  const [run, setRun] = useState(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState(null)
  const [zoom, setZoom] = useState(null)
  const [scaleInfo, setScaleInfo] = useState({ scale: 1, fit: 1 })
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!runId) return undefined
    let alive = true
    let timer
    setRun(null)
    setError('')
    setSelectedNodeId(null)
    setZoom(null)
    const schedule = (delay) => {
      if (alive) timer = setTimeout(tick, delay)
    }
    const tick = async () => {
      try {
        const out = await queryService(services, 'run.status', { runId })
        if (!alive) return
        setRun(out.run)
        setNowMs(Date.now())
        setError('')
        // 上一个请求完成后再安排下一次，避免请求慢时叠加排队；运行结束后停止轮询。
        if (isRunActive(out.run?.state)) schedule(1200)
      } catch (failure) {
        if (!alive) return
        setError(errorText(failure))
        schedule(3000)
      }
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [services, runId])

  const active = Boolean(run && ['running', 'waiting_approval'].includes(run.state))
  useEffect(() => {
    if (!active) return undefined
    const interval = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [active])

  useEffect(() => {
    if (!selectedNodeId) return
    const element = document.getElementById(`cicd-run-node-${selectedNodeId}`)
    element?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }, [selectedNodeId])

  const handleScaleChange = useCallback((scale, fit) => {
    setScaleInfo((prev) => (prev.scale === scale && prev.fit === fit ? prev : { scale, fit }))
  }, [])

  if (!runId) return h(Empty, { title: '选择一次运行', message: '从左侧选择运行记录查看各节点状态与日志。' })
  if (error && !run) return h(Banner, { tone: 'error' }, error)
  if (!run) return h('p', { className: 'pl-muted', role: 'status' }, '正在读取运行详情…')

  const runNodes = run.nodes ?? []
  const names = new Map(runNodes.map((node) => [node.id, node.name]))
  const pending = (run.approvals ?? []).filter((item) => item.status === 'pending')
  const stateCounts = new Map()
  let completedCount = 0
  let activeCount = 0
  for (const node of runNodes) {
    stateCounts.set(node.state, (stateCounts.get(node.state) ?? 0) + 1)
    if (node.state === 'succeeded' || node.state === 'skipped') completedCount += 1
    else if (node.state === 'running' || node.state === 'waiting_approval') activeCount += 1
  }
  const totalCount = runNodes.length
  const rawProgress = totalCount > 0 ? ((completedCount + activeCount * 0.45) / totalCount) * 100 : 0
  const progressPercent =
    run.state === 'succeeded' ? 100 : Math.min(100, Math.max(active && totalCount > 0 ? 6 : 0, Math.round(rawProgress)))
  const elapsedText =
    run.durationMs !== undefined && run.durationMs !== null
      ? formatDuration(run.durationMs)
      : (() => {
          const started = Date.parse(run.startedAt)
          if (!Number.isFinite(started)) return '-'
          const end = run.finishedAt ? Date.parse(run.finishedAt) : nowMs
          return Number.isFinite(end) ? formatDuration(Math.max(0, end - started)) : '-'
        })()

  async function approve(approval, decision) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await mutateService(services, 'run.approve', {
        runId: run.id,
        approvalId: approval.id,
        decision,
        ...(note.trim() && { note: note.trim() }),
      })
      setNote('')
      showNotice(decision === 'approve' ? '已批准' : '已拒绝')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onCancel(run.id)
      showNotice('已请求停止运行')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const stages = []
  for (const node of runNodes) {
    let group = stages.find((item) => item.name === node.stageName)
    if (!group) {
      group = { name: node.stageName, nodes: [] }
      stages.push(group)
    }
    group.nodes.push(node)
  }

  const stepZoom = (delta) => {
    const base = zoom ?? scaleInfo.scale
    const next = Math.round(Math.min(1.5, Math.max(0.5, base + delta)) * 20) / 20
    setZoom(next)
  }

  return h(
    'div',
    { className: 'pl-panel pl-run-detail', 'data-run-state': run.state ?? 'unknown' },
    h(
      'div',
      { className: 'pl-run-summary' },
      h(
        'div',
        { className: 'pl-row pl-row-between pl-run-summary-top' },
        h(
          'div',
          { className: 'pl-run-summary-title' },
          h('h2', null, `运行详情 · ${run.pipelineName}`),
          h(
            'div',
            { className: 'pl-run-meta-strip' },
            h('span', { className: 'pl-run-meta-chip pl-code', title: `运行 ID：${run.id}` }, `ID ${run.id}`),
            h('span', { className: 'pl-run-meta-item' }, `开始 ${formatTime(run.startedAt)}`),
            run.finishedAt && h('span', { className: 'pl-run-meta-item' }, `结束 ${formatTime(run.finishedAt)}`),
            elapsedText !== '-' && h('span', { className: 'pl-run-meta-item pl-run-meta-elapsed' }, `耗时 ${elapsedText}`),
          ),
        ),
        h(
          'div',
          { className: 'pl-row' },
          h(StateTag, { state: run.state }),
          active && h(Btn, { appearance: 'secondary', icon: 'square', onClick: cancel, disabled: busy }, '停止运行'),
        ),
      ),
      totalCount > 0 &&
        h(
          'div',
          { className: 'pl-rg-progress-bar', 'data-state': run.state ?? 'pending' },
          h(
            'div',
            {
              className: 'pl-rg-progress-track',
              role: 'progressbar',
              'aria-label': '流水线节点执行进度',
              'aria-valuemin': 0,
              'aria-valuemax': totalCount,
              'aria-valuenow': completedCount,
            },
            h(
              'span',
              {
                className: 'pl-rg-progress-fill',
                style: { width: `${progressPercent}%` },
              },
              active && h('span', { className: 'pl-rg-progress-ribbon', 'aria-hidden': 'true' }),
            ),
          ),
          h(
            'span',
            { className: 'pl-rg-progress-stat' },
            `已完成 ${completedCount} / ${totalCount} 节点`,
          ),
        ),
    ),
    error && h(Banner, { tone: 'error' }, error),
    run.error && h(Banner, { tone: 'error' }, run.error),
    h(
      'section',
      { className: 'pl-panel pl-rg-panel', 'aria-label': '节点运行状态图' },
      h(
        'div',
        { className: 'pl-rg-header' },
        h(
          'div',
          { className: 'pl-rg-header-copy' },
          h('h3', { className: 'pl-section-title' }, '节点运行状态图'),
          h(
            'p',
            { className: 'pl-muted' },
            '按阶段从左到右分列展示直接依赖与实时数据流向；点击任意节点可定位并展开下方日志。',
          ),
        ),
        h(
          'div',
          { className: 'pl-rg-header-controls' },
          h(
            'div',
            { className: 'pl-rg-legend', 'aria-label': '节点状态统计' },
            RUN_GRAPH_LEGEND.filter((state) => stateCounts.get(state)).map((state) =>
              h(
                'span',
                { key: state, className: 'pl-rg-legend-item', 'data-state': state },
                h('span', { className: 'pl-rg-dot' }),
                `${STATE_LABEL[state] ?? state} ${stateCounts.get(state)}`,
              ),
            ),
          ),
          totalCount > 0 &&
            h(
              'div',
              { className: 'pl-rg-toolbar', role: 'toolbar', 'aria-label': '状态图视图缩放' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'pl-rg-tool-btn',
                  title: '缩小状态图',
                  'aria-label': '缩小状态图',
                  disabled: scaleInfo.scale <= 0.51,
                  onClick: () => stepZoom(-0.15),
                },
                h(Icon, { name: 'minus', size: 13 }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'pl-rg-tool-zoom',
                  title: zoom === null ? '当前为自适应宽度，点击固定 100%' : '点击恢复自适应宽度',
                  'aria-label': '切换缩放比例',
                  onClick: () => setZoom((current) => (current === null ? 1 : null)),
                },
                `${Math.round(scaleInfo.scale * 100)}%`,
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'pl-rg-tool-btn',
                  title: '放大状态图',
                  'aria-label': '放大状态图',
                  disabled: scaleInfo.scale >= 1.49,
                  onClick: () => stepZoom(0.15),
                },
                h(Icon, { name: 'plus', size: 13 }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'pl-rg-tool-btn',
                  'data-active': zoom === null ? 'true' : undefined,
                  title: '适应容器宽度',
                  'aria-label': '适应容器宽度',
                  onClick: () => setZoom(null),
                },
                h(Icon, { name: 'maximize-2', size: 12 }),
              ),
            ),
        ),
      ),
      h(RunGraphView, {
        run,
        selectedNodeId,
        zoom,
        nowMs,
        onScaleChange: handleScaleChange,
        onSelectNode: (nodeId) => setSelectedNodeId((current) => (current === nodeId ? null : nodeId)),
      }),
    ),
    pending.length > 0 &&
      h(
        'div',
        { className: 'pl-card pl-approval-gate' },
        h(
          'div',
          { className: 'pl-approval-gate-head' },
          h('span', { className: 'pl-approval-gate-icon' }, h(Icon, { name: 'shield-alert', size: 16 })),
          h('strong', null, `等待人工审批（${pending.length}）`),
        ),
        pending.map((approval) =>
          h(
            'div',
            { key: approval.id, className: 'pl-list' },
            h('span', null, `${approval.nodeName}：${approval.message}`),
            h('span', { className: 'pl-muted' }, `请求时间 ${formatTime(approval.requestedAt)} · approvalId=${approval.id}`),
            h(Input, {
              label: '审批备注（可选）',
              value: note,
              onChange: setNote,
            }),
            h(
              'div',
              { className: 'pl-row' },
              h(Btn, { appearance: 'primary', icon: 'check', onClick: () => approve(approval, 'approve'), disabled: busy }, '批准继续'),
              h(Btn, { appearance: 'ghost', icon: 'x', onClick: () => approve(approval, 'reject'), disabled: busy }, '拒绝'),
            ),
          ),
        ),
      ),
    (run.approvals ?? []).length > 0 &&
      h(
        Disclosure,
        { summary: `审批记录（${run.approvals.length}）` },
        h(
          'ul',
          { className: 'pl-list', style: { margin: 0, paddingInlineStart: 18, fontSize: 12 } },
          run.approvals.map((approval) =>
            h(
              'li',
              { key: approval.id },
              `${approval.nodeName} · ${APPROVAL_LABEL[approval.status] ?? approval.status}${approval.decidedAt ? ` · ${formatTime(approval.decidedAt)}` : ''}${approval.note ? ` · 备注：${approval.note}` : ''}`,
            ),
          ),
        ),
      ),
    (run.notifications ?? []).length > 0 &&
      h(
        Disclosure,
        { summary: `通知投递记录（${run.notifications.length}）` },
        h(
          'ul',
          { className: 'pl-list pl-notify-delivery-list' },
          run.notifications.map((item) =>
            h(
              'li',
              { key: item.id, className: 'pl-notify-delivery-item' },
              h(Tag, { tone: item.ok ? 'info' : 'bad' }, item.ok ? '已送达' : '失败'),
              h('strong', null, NOTIFICATION_EVENT_LABEL[item.event] ?? item.event),
              item.detail && h('span', { className: 'pl-muted' }, `（${item.detail}）`),
              h('span', null, `→ ${item.channelName}（${item.channelLabel ?? item.channelType}）`),
              h('span', { className: 'pl-muted' }, formatTime(item.sentAt)),
              item.error && h('span', { className: 'pl-notify-warn-text' }, `原因：${item.error}`),
            ),
          ),
        ),
      ),
    h(
      'div',
      { className: 'pl-row pl-row-between pl-nodes-section-head' },
      h('h3', { className: 'pl-section-title' }, '节点详情'),
      h('span', { className: 'pl-muted' }, '点击状态图中的节点可定位并展开对应日志'),
    ),
    h(
      'div',
      { className: 'pl-list' },
      stages.map((stage, stageIdx) =>
        h(
          'div',
          { key: `${stage.name}-${stageIdx}`, className: 'pl-stage' },
          h(
            'h3',
            { className: 'pl-stage-detail-heading' },
            h('span', { className: 'pl-stage-detail-index' }, String(stageIdx + 1).padStart(2, '0')),
            stage.name,
          ),
          stage.nodes.map((node) =>
            h(RunNodeCard, { key: node.id, node, names, selected: node.id === selectedNodeId, nowMs }),
          ),
        ),
      ),
    ),
  )
}

const RUN_STATE_FILTERS = ['running', 'waiting_approval', 'succeeded', 'failed', 'cancelled', 'unknown']
const RUN_QUICK_PILLS = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '运行中' },
  { key: 'waiting_approval', label: '等待审批' },
  { key: 'succeeded', label: '成功' },
  { key: 'failed', label: '失败' },
  { key: 'cancelled', label: '已取消' },
]

function runRowIconName(state) {
  if (state === 'running') return 'activity'
  if (state === 'waiting_approval') return 'shield-alert'
  if (state === 'succeeded') return 'circle-check'
  if (state === 'failed') return 'circle-alert'
  return 'history'
}

function RunsTab({ services, snapshot, selectedRunId, setSelectedRunId, refreshState }) {
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [stateFilter, setStateFilter] = useState('all')
  const [pipelineFilter, setPipelineFilter] = useState('all')
  const [rangeFilter, setRangeFilter] = useState('all')
  const runs = snapshot?.runHistory ?? []

  const cancelRun = async (runId) => {
    setError('')
    try {
      await mutateService(services, 'run.cancel', { runId })
      void refreshState()
    } catch (failure) {
      setError(errorText(failure))
      throw failure
    }
  }

  const resetFilters = () => {
    setQuery('')
    setStateFilter('all')
    setPipelineFilter('all')
    setRangeFilter('all')
  }

  if (selectedRunId) {
    return h(
      'div',
      { className: 'pl-list-page pl-studio-section' },
      error && h(Banner, { tone: 'error' }, error),
      notice && h(Banner, { tone: 'success' }, notice),
      h(
        'div',
        { className: 'pl-editor-bar pl-run-detail-bar' },
        h(
          'div',
          { className: 'pl-editor-bar-left' },
          h(
            Btn,
            {
              appearance: 'ghost',
              icon: 'arrow-left',
              onClick: () => {
                setNotice('')
                setError('')
                setSelectedRunId(null)
                void refreshState()
              },
            },
            '返回列表',
          ),
          h(
            'div',
            { className: 'pl-detail-title' },
            h('h2', null, '运行状态图'),
            h('span', { className: 'pl-studio-badge is-cyan' }, '实时拓扑追踪'),
          ),
        ),
        h('span', { className: 'pl-muted' }, '以节点图展示全部节点的运行状态、数据流向与日志'),
      ),
      h(RunDetail, { services, runId: selectedRunId, onCancel: cancelRun, showNotice: setNotice }),
    )
  }

  const stateTotals = new Map()
  for (const run of runs) {
    const key = run.state ?? 'unknown'
    stateTotals.set(key, (stateTotals.get(key) ?? 0) + 1)
  }
  const pipelineNames = [...new Set(runs.map((run) => run.pipelineName).filter(Boolean))]
  const keyword = query.trim().toLowerCase()
  const rangeMs = { '1d': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 }[rangeFilter]
  const filtered = runs.filter((run) => {
    if (stateFilter !== 'all' && run.state !== stateFilter) return false
    if (pipelineFilter !== 'all' && run.pipelineName !== pipelineFilter) return false
    if (keyword && !`${run.pipelineName ?? ''} ${run.id}`.toLowerCase().includes(keyword)) return false
    if (rangeMs) {
      const started = Date.parse(run.startedAt)
      if (!Number.isFinite(started) || Date.now() - started > rangeMs) return false
    }
    return true
  })
  const hasFilters = Boolean(query.trim()) || stateFilter !== 'all' || pipelineFilter !== 'all' || rangeFilter !== 'all'

  return h(
    'div',
    { className: 'pl-list-page pl-studio-section' },
    error && h(Banner, { tone: 'error' }, error),
    notice && h(Banner, { tone: 'success' }, notice),
    h(
      'div',
      { className: 'pl-row pl-row-between pl-list-head' },
      h(
        'div',
        { className: 'pl-list-head-copy' },
        h('h2', { className: 'pl-section-title' }, `运行记录（${filtered.length}/${runs.length}）`),
        h('p', { className: 'pl-muted' }, '按流水线、状态或时间筛选，点击任意记录进入节点运行状态图。'),
      ),
      runs.length > 0 &&
        h(
          'div',
          { className: 'pl-quick-pills', role: 'group', 'aria-label': '快速状态筛选' },
          RUN_QUICK_PILLS.map((pill) => {
            const count = pill.key === 'all' ? runs.length : stateTotals.get(pill.key) ?? 0
            if (pill.key !== 'all' && count === 0 && stateFilter !== pill.key) return null
            return h(
              'button',
              {
                key: pill.key,
                type: 'button',
                className: 'pl-quick-pill',
                'data-state': pill.key,
                'data-active': stateFilter === pill.key ? 'true' : undefined,
                onClick: () => setStateFilter(pill.key),
              },
              pill.key !== 'all' && h('span', { className: 'pl-quick-pill-dot', 'aria-hidden': 'true' }),
              h('span', null, pill.label),
              h('b', null, String(count)),
            )
          }),
        ),
    ),
    h(
      'div',
      { className: 'pl-filters' },
      h(Input, {
        label: '搜索运行记录',
        value: query,
        placeholder: '流水线名称或运行 ID',
        fieldClassName: null,
        onChange: setQuery,
      }),
      h(SelectBox, {
        label: '按流水线筛选',
        value: pipelineFilter,
        fieldClassName: null,
        options: [
          { value: 'all', label: '全部流水线' },
          ...pipelineNames.map((name) => ({ value: name, label: name })),
        ],
        onChange: setPipelineFilter,
      }),
      h(SelectBox, {
        label: '按状态筛选',
        value: stateFilter,
        fieldClassName: null,
        options: [
          { value: 'all', label: '全部状态' },
          ...RUN_STATE_FILTERS.map((state) => ({ value: state, label: STATE_LABEL[state] ?? state })),
        ],
        onChange: setStateFilter,
      }),
      h(SelectBox, {
        label: '按时间筛选',
        value: rangeFilter,
        fieldClassName: null,
        options: [
          { value: 'all', label: '全部时间' },
          { value: '1d', label: '最近 24 小时' },
          { value: '7d', label: '最近 7 天' },
          { value: '30d', label: '最近 30 天' },
        ],
        onChange: setRangeFilter,
      }),
      hasFilters &&
        h(
          'div',
          { className: 'pl-filter-reset' },
          h(Btn, { appearance: 'ghost', icon: 'refresh-cw', onClick: resetFilters }, '重置筛选'),
        ),
    ),
    !runs.length
      ? h(
          'div',
          { className: 'pl-card pl-empty-card' },
          h(Empty, {
            title: '暂无运行记录',
            message: '从流水线列表点击「立即运行」后，这里会出现运行记录与日志。',
          }),
        )
      : !filtered.length
        ? h(
            'div',
            { className: 'pl-card pl-empty-card' },
            h(Empty, {
              title: '没有符合条件的运行记录',
              message: '调整筛选条件或重置后重试。',
              action: h(Btn, { icon: 'refresh-cw', onClick: resetFilters }, '重置筛选'),
            }),
          )
        : h(
            'div',
            { className: 'pl-run-table', role: 'table', 'aria-label': '运行记录列表' },
            h(
              'div',
              { className: 'pl-run-table-head', role: 'row' },
              h('span', { role: 'columnheader' }, '流水线与运行 ID'),
              h('span', { role: 'columnheader' }, '状态'),
              h('span', { role: 'columnheader' }, '开始时间'),
              h('span', { role: 'columnheader' }, '耗时'),
              h('span', { role: 'columnheader' }, '节点情况'),
              h('span', { role: 'columnheader', className: 'pl-align-end' }, '操作'),
            ),
            filtered.map((run) => {
              const counts = Object.entries(run.taskCounts ?? {})
                .filter(([, count]) => count > 0)
                .map(([state, count]) => `${STATE_LABEL[state] ?? state} ${count}`)
              return h(
                'button',
                {
                  key: run.id,
                  type: 'button',
                  className: 'pl-run-row',
                  role: 'row',
                  'data-state': run.state ?? 'unknown',
                  'data-testid': `cicd-run-row-${run.id}`,
                  onClick: () => {
                    setNotice('')
                    setSelectedRunId(run.id)
                  },
                },
                h(
                  'span',
                  { className: 'pl-run-cell-lead', role: 'cell' },
                  h(
                    'span',
                    { className: 'pl-row-mark', 'data-state': run.state ?? 'unknown', 'aria-hidden': 'true' },
                    h(Icon, { name: runRowIconName(run.state), size: 16 }),
                  ),
                  h(
                    'span',
                    { className: 'pl-run-main' },
                    h('strong', { className: 'pl-run-pipeline' }, run.pipelineName),
                    h('small', { className: 'pl-muted pl-code' }, `ID ${run.id}`),
                  ),
                ),
                h(
                  'span',
                  { className: 'pl-run-state', role: 'cell' },
                  h(StateTag, { state: run.state }),
                  run.pendingApprovals > 0 && h(Tag, { tone: 'warn' }, `待审批 ${run.pendingApprovals}`),
                ),
                h('span', { className: 'pl-muted pl-run-time', role: 'cell' }, formatTime(run.startedAt)),
                h('span', { className: 'pl-muted pl-code', role: 'cell' }, runDurationText(run)),
                h(
                  'span',
                  { className: 'pl-muted pl-run-counts', role: 'cell' },
                  counts.length ? counts.join(' · ') : '-',
                ),
                h('span', { className: 'pl-run-open', role: 'cell' }, '查看状态图 →'),
              )
            }),
          ),
  )
}

// ---- 配置：Runner 机器 --------------------------------------------------

function runnerToForm(runner) {
  return {
    name: runner?.name ?? '',
    host: runner?.host ?? '',
    port: runner?.port ?? 22,
    username: runner?.username ?? '',
    authType: runner?.authType ?? 'key',
    privateKey: '',
    password: '',
    workdir: runner?.workdir ?? '/tmp/agh-runner',
    fingerprint: runner?.hasFingerprint ? '__saved__' : '',
    jumpFingerprint: runner?.jump?.verified ? '__saved__' : '',
    useJump: Boolean(runner?.jump),
    jumpHost: runner?.jump?.host ?? '',
    jumpPort: runner?.jump?.port ?? 22,
    jumpUsername: runner?.jump?.username ?? '',
    jumpAuthType: runner?.jump?.authType ?? 'key',
    jumpPrivateKey: '',
    jumpPassword: '',
  }
}

function RunnerForm({ services, runner, onClose, onSaved, askConfirm }) {
  const editing = Boolean(runner?.id)
  const [form, setForm] = useState(() => runnerToForm(runner))
  const [test, setTest] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const patch = (partial) => setForm((previous) => ({ ...previous, ...partial }))

  const payload = () => {
    const result = {
      ...(editing && { id: runner.id }),
      name: form.name.trim(),
      host: form.host.trim(),
      port: Number(form.port) || 22,
      username: form.username.trim(),
      authType: form.authType,
      workdir: form.workdir.trim(),
      ...(form.privateKey.trim() && { privateKey: form.privateKey }),
      ...(form.password && { password: form.password }),
    }
    if (form.fingerprint && form.fingerprint !== '__saved__') result.fingerprint = form.fingerprint
    if (form.useJump) {
      const jump = {
        host: form.jumpHost.trim(),
        port: Number(form.jumpPort) || 22,
        username: form.jumpUsername.trim(),
        authType: form.jumpAuthType,
        ...(form.jumpPrivateKey.trim() && { privateKey: form.jumpPrivateKey }),
        ...(form.jumpPassword && { password: form.jumpPassword }),
      }
      if (form.jumpFingerprint && form.jumpFingerprint !== '__saved__') jump.fingerprint = form.jumpFingerprint
      result.jump = jump
    } else if (runner?.jump) {
      result.removeJump = true
    }
    return result
  }

  async function testConnection() {
    setBusy(true)
    setError('')
    setTest(null)
    try {
      const out = await mutateService(services, 'runner.test', { runner: payload() })
      const result = out.test ?? {}
      setTest(result)
      if (result.fingerprint && !form.fingerprint) patch({ fingerprint: result.fingerprint })
      if (result.jumpFingerprint && !form.jumpFingerprint) patch({ jumpFingerprint: result.jumpFingerprint })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      const out = await mutateService(services, 'runner.save', { runner: payload() })
      onSaved(out.runner)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return h(
    'div',
    { className: 'pl-list' },
    error && h(Banner, { tone: 'error' }, error),
    h(Input, { label: '机器名称', value: form.name, onChange: (value) => patch({ name: value }) }),
    h(
      'div',
      { className: 'pl-grid' },
      h(Input, { label: '主机地址', value: form.host, placeholder: '192.168.1.10', onChange: (value) => patch({ host: value }) }),
      h(Input, { label: 'SSH 端口', type: 'number', value: form.port, onChange: (value) => patch({ port: value }) }),
      h(Input, { label: '用户名', value: form.username, onChange: (value) => patch({ username: value }) }),
      h(SelectBox, {
        label: '认证方式',
        value: form.authType,
        options: [
          { value: 'key', label: '私钥' },
          { value: 'password', label: '密码' },
        ],
        onChange: (value) => patch({ authType: value }),
      }),
      h(Input, { label: '工作目录', value: form.workdir, onChange: (value) => patch({ workdir: value }) }),
    ),
    form.authType === 'key'
      ? h(Area, {
          label: `私钥${editing ? '（留空沿用已保存凭据）' : ''}`,
          value: form.privateKey,
          rows: 4,
          placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
          onChange: (value) => patch({ privateKey: value }),
        })
      : h(Input, {
          label: `密码${editing ? '（留空沿用已保存凭据）' : ''}`,
          type: 'password',
          value: form.password,
          onChange: (value) => patch({ password: value }),
        }),
    h(SwitchRow, {
      label: '经跳板机连接',
      checked: form.useJump,
      onChange: (checked) => patch({ useJump: checked }),
    }),
    form.useJump &&
      h(
        'div',
        { className: 'pl-card' },
        h('strong', null, '跳板机'),
        h(
          'div',
          { className: 'pl-grid' },
          h(Input, { label: '跳板机地址', value: form.jumpHost, onChange: (value) => patch({ jumpHost: value }) }),
          h(Input, { label: '跳板机端口', type: 'number', value: form.jumpPort, onChange: (value) => patch({ jumpPort: value }) }),
          h(Input, { label: '跳板机用户名', value: form.jumpUsername, onChange: (value) => patch({ jumpUsername: value }) }),
          h(SelectBox, {
            label: '跳板机认证',
            value: form.jumpAuthType,
            options: [
              { value: 'key', label: '私钥' },
              { value: 'password', label: '密码' },
            ],
            onChange: (value) => patch({ jumpAuthType: value }),
          }),
        ),
        form.jumpAuthType === 'key'
          ? h(Area, {
              label: `跳板机私钥${editing ? '（留空沿用已保存凭据）' : ''}`,
              value: form.jumpPrivateKey,
              rows: 3,
              onChange: (value) => patch({ jumpPrivateKey: value }),
            })
          : h(Input, {
              label: `跳板机密码${editing ? '（留空沿用已保存凭据）' : ''}`,
              type: 'password',
              value: form.jumpPassword,
              onChange: (value) => patch({ jumpPassword: value }),
            }),
      ),
    (form.fingerprint || form.jumpFingerprint) &&
      h(
        'p',
        { className: 'pl-muted pl-code' },
        [
          form.fingerprint && `主机指纹：${form.fingerprint === '__saved__' ? '已保存（已验证）' : form.fingerprint}`,
          form.jumpFingerprint && `跳板机指纹：${form.jumpFingerprint === '__saved__' ? '已保存（已验证）' : form.jumpFingerprint}`,
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    test &&
      h(
        Banner,
        { tone: test.ok && test.verified ? 'success' : test.ok ? 'info' : 'error' },
        test.ok
          ? `连接成功${test.dockerVersion ? ` · Docker ${test.dockerVersion}` : ''}${test.verified ? ' · 主机指纹已验证' : ' · 首次连接，请确认指纹后点击保存以信任该主机'}`
          : `连接失败：${test.error ?? '未知错误'}`,
      ),
    h(
      'div',
      { className: 'pl-row pl-modal-actions pl-modal-actions-split' },
      h(Btn, { icon: 'plug', onClick: testConnection, disabled: busy }, '测试连接'),
      h(
        'div',
        { className: 'pl-row' },
        editing &&
          h(Btn, {
            appearance: 'ghost',
            icon: 'trash-2',
            disabled: busy,
            onClick: () =>
              askConfirm({
                title: '删除机器',
                destructive: true,
                confirmLabel: '删除',
                message: `确定删除 Runner「${runner.name}」吗？如果被流水线引用会被阻止。`,
                action: () => mutateService(services, 'runner.delete', { id: runner.id }),
                after: onClose,
              }),
          }, '删除'),
        h(Btn, { appearance: 'ghost', onClick: onClose, disabled: busy }, '关闭'),
        h(Btn, { appearance: 'primary', icon: 'check', onClick: save, disabled: busy }, '保存'),
      ),
    ),
  )
}

function ConfigTab({ services, snapshot, refreshState }) {
  const [dialog, setDialog] = useState(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(null)

  const askConfirm = (options) => setConfirm({ ...options, busy: false })
  const runConfirm = async () => {
    if (!confirm || confirm.busy) return
    setConfirm({ ...confirm, busy: true })
    try {
      await confirm.action()
      setConfirm(null)
      if (confirm.after) confirm.after()
      await refreshState()
      setNotice('操作成功')
    } catch (failure) {
      setError(errorText(failure))
      setConfirm(null)
    }
  }

  const runners = snapshot?.runners ?? []
  const notificationChannels = snapshot?.notificationChannels ?? []
  const pipelines = snapshot?.pipelines ?? []

  const channelRefCounts = useMemo(() => {
    const counts = new Map()
    for (const pipeline of pipelines) {
      const events = pipeline.notifications?.events
      if (!events || typeof events !== 'object') continue
      const usedInPipeline = new Set()
      for (const key of NOTIFICATION_EVENT_KEYS) {
        for (const id of events[key]?.channelIds ?? []) usedInPipeline.add(id)
      }
      for (const id of usedInPipeline) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }, [pipelines])

  const channelAccentOf = (type) =>
    ({
      wecom: 'var(--pl-type-wecom)',
      dingtalk: 'var(--pl-type-dingtalk)',
      feishu: 'var(--pl-type-feishu)',
      webhook: 'var(--pl-type-http)',
    })[type] ?? 'var(--pl-accent)'

  return h(
    'div',
    { className: 'pl-list-page pl-studio-section' },
    error && h(Banner, { tone: 'error' }, error),
    notice && h(Banner, { tone: 'success' }, notice),
    h(
      'div',
      { className: 'pl-row pl-row-between pl-list-head' },
      h(
        'div',
        { className: 'pl-list-head-copy' },
        h('h2', { className: 'pl-section-title' }, `Runner 机器（${runners.length}）`),
        h('p', { className: 'pl-muted' }, '管理 SSH 远程执行主机与跳板机凭据，供流水线「Runner 命令」与容器部署节点调用。'),
      ),
      h(Btn, { appearance: 'primary', icon: 'plus', onClick: () => setDialog({ kind: 'runner', runner: null }) }, '添加机器'),
    ),
    !runners.length
      ? h(
          'div',
          { className: 'pl-card pl-empty-card' },
          h(Empty, {
            title: '还没有配置 Runner 机器',
            message: '添加后可在流水线中通过「Runner 命令」节点远程执行构建与部署指令。',
            action: h(
              Btn,
              { appearance: 'primary', icon: 'plus', onClick: () => setDialog({ kind: 'runner', runner: null }) },
              '添加机器',
            ),
          }),
        )
      : h(
          'div',
          { className: 'pl-runner-grid', 'aria-label': 'Runner 机器' },
          runners.map((runner) =>
            h(
              'article',
              {
                key: runner.id,
                className: 'pl-runner-card',
                style: { '--sheet-accent': runner.verified ? 'var(--pl-emerald)' : 'var(--pl-amber)' },
              },
              h(
                'div',
                { className: 'pl-runner-card-head' },
                h('span', { className: 'pl-sheet-mark' }, h(Icon, { name: 'monitor', size: 18 })),
                h(
                  'div',
                  { className: 'pl-runner-card-title' },
                  h('strong', null, runner.name),
                  h('small', { className: 'pl-muted pl-code' }, `${runner.username}@${runner.host}:${runner.port}`),
                ),
                h(
                  'div',
                  { className: 'pl-row' },
                  h(Tag, { tone: runner.verified ? 'info' : 'warn' }, runner.verified ? '指纹已验证' : '待验证'),
                  runner.jump && h(Tag, { tone: 'info' }, `跳板机 ${runner.jump.host}`),
                ),
              ),
              h(
                'div',
                { className: 'pl-runner-specs' },
                h(
                  'div',
                  { className: 'pl-runner-spec' },
                  h('span', null, '认证方式'),
                  h('b', null, `${runner.authType === 'key' ? '私钥' : '密码'}认证`),
                ),
                h(
                  'div',
                  { className: 'pl-runner-spec' },
                  h('span', null, '工作目录'),
                  h('b', { className: 'pl-code' }, runner.workdir || '/tmp/agh-runner'),
                ),
              ),
              h(
                'div',
                { className: 'pl-row pl-runner-actions' },
                h(Btn, { icon: 'sliders-horizontal', onClick: () => setDialog({ kind: 'runner', runner }) }, '编辑 / 测试'),
                h(Btn, {
                  appearance: 'ghost',
                  icon: 'trash-2',
                  onClick: () =>
                    askConfirm({
                      title: '删除机器',
                      destructive: true,
                      confirmLabel: '删除',
                      message: `确定删除 Runner「${runner.name}」吗？`,
                      action: () => mutateService(services, 'runner.delete', { id: runner.id }),
                    }),
                }, '删除'),
              ),
            ),
          ),
        ),
    h(
      'div',
      { className: 'pl-row pl-row-between pl-list-head pl-config-subhead' },
      h(
        'div',
        { className: 'pl-list-head-copy' },
        h(
          'h2',
          { className: 'pl-section-title' },
          `通知渠道（${notificationChannels.length}/${MAX_GLOBAL_NOTIFICATION_CHANNELS}）`,
        ),
        h(
          'p',
          { className: 'pl-muted' },
          '在 CI/CD 插件内统一配置企微机器人、钉钉机器人、飞书机器人与自定义 Webhook，供各流水线在「通知提醒」页签中勾选引用。',
        ),
      ),
      h(
        Btn,
        {
          appearance: 'primary',
          icon: 'plus',
          disabled: notificationChannels.length >= MAX_GLOBAL_NOTIFICATION_CHANNELS,
          onClick: () => setDialog({ kind: 'channel', channel: null }),
        },
        '添加通知渠道',
      ),
    ),
    !notificationChannels.length
      ? h(
          'div',
          { className: 'pl-card pl-empty-card' },
          h(Empty, {
            title: '还没有配置通知渠道',
            message: '添加后可在插件内任意流水线的「通知提醒」页签中直接勾选该渠道接收提醒。',
            action: h(
              Btn,
              {
                appearance: 'primary',
                icon: 'plus',
                onClick: () => setDialog({ kind: 'channel', channel: null }),
              },
              '添加通知渠道',
            ),
          }),
        )
      : h(
          'div',
          { className: 'pl-runner-grid', 'aria-label': '通知渠道' },
          notificationChannels.map((channel) => {
            const def = NOTIFICATION_CHANNEL_DEFINITIONS[channel.type] ?? NOTIFICATION_CHANNEL_DEFINITIONS.wecom
            const refCount = channelRefCounts.get(channel.id) ?? 0
            return h(
              'article',
              {
                key: channel.id,
                className: 'pl-runner-card',
                'data-testid': `cicd-global-channel-${channel.id}`,
                style: { '--sheet-accent': channelAccentOf(channel.type) },
              },
              h(
                'div',
                { className: 'pl-runner-card-head' },
                h('span', { className: 'pl-sheet-mark' }, h(Icon, { name: def.icon, size: 18 })),
                h(
                  'div',
                  { className: 'pl-runner-card-title' },
                  h('strong', null, channel.name),
                  h('small', { className: 'pl-muted' }, def.label),
                ),
                h(
                  'div',
                  { className: 'pl-row' },
                  h(Tag, { tone: 'info' }, 'Webhook 已脱敏'),
                  channel.hasSignSecret && h(Tag, { tone: 'info' }, '已开启加签'),
                  channel.hasSecretToken && h(Tag, { tone: 'info' }, '含校验令牌'),
                ),
              ),
              h(
                'div',
                { className: 'pl-runner-specs' },
                h(
                  'div',
                  { className: 'pl-runner-spec' },
                  h('span', null, '渠道类型'),
                  h('b', null, def.label),
                ),
                h(
                  'div',
                  { className: 'pl-runner-spec' },
                  h('span', null, '流水线引用'),
                  h('b', null, refCount > 0 ? `${refCount} 条流水线` : '暂未引用'),
                ),
              ),
              h(
                'div',
                { className: 'pl-row pl-runner-actions' },
                h(
                  Btn,
                  {
                    icon: 'sliders-horizontal',
                    onClick: () => setDialog({ kind: 'channel', channel }),
                  },
                  '编辑渠道',
                ),
                h(
                  Btn,
                  {
                    appearance: 'ghost',
                    icon: 'trash-2',
                    onClick: () =>
                      askConfirm({
                        title: '删除通知渠道',
                        destructive: true,
                        confirmLabel: '删除',
                        message: `确定删除通知渠道「${channel.name}」吗？${refCount > 0 ? `当前有 ${refCount} 条流水线引用，需先解除引用后才可删除。` : ''}`,
                        action: () => mutateService(services, 'notificationChannel.delete', { id: channel.id }),
                      }),
                  },
                  '删除',
                ),
              ),
            )
          }),
        ),
    dialog?.kind === 'channel' &&
      h(
        Dialog,
        {
          open: true,
          className: 'pl-studio-modal',
          rootClassName: 'pl-studio-modal-root',
          title: dialog.channel ? `编辑通知渠道 · ${dialog.channel.name}` : '添加通知渠道',
          width: 620,
          size: 'md',
          footer: null,
          onCancel: () => setDialog(null),
          destroyOnHidden: true,
        },
        h(NotificationChannelForm, {
          services,
          channel: dialog.channel,
          existingChannels: notificationChannels.filter((item) => item.id !== dialog.channel?.id),
          askConfirm,
          onClose: () => setDialog(null),
          onSaved: async () => {
            await refreshState()
            setDialog(null)
            setNotice('通知渠道已保存')
          },
        }),
      ),
    dialog?.kind === 'runner' &&
      h(
        Dialog,
        {
          open: true,
          className: 'pl-studio-modal',
          rootClassName: 'pl-studio-modal-root',
          title: dialog.runner ? `编辑机器 · ${dialog.runner.name}` : '添加 Runner 机器',
          width: 700,
          size: 'lg',
          footer: null,
          onCancel: () => setDialog(null),
          destroyOnHidden: true,
        },
        h(RunnerForm, {
          services,
          runner: dialog.runner,
          askConfirm,
          onClose: () => setDialog(null),
          onSaved: async () => {
            setDialog(null)
            setNotice('机器配置已保存')
            await refreshState()
          },
        }),
      ),
    confirm &&
      h(
        ConfirmDialog,
        {
          open: true,
          rootClassName: 'pl-studio-modal-root',
          title: confirm.title,
          destructive: confirm.destructive,
          confirmOnEnter: false,
          busy: confirm.busy,
          confirmLabel: confirm.confirmLabel,
          cancelLabel: '取消',
          onCancel: () => setConfirm(null),
          onConfirm: runConfirm,
        },
        h('p', null, confirm.message),
      ),
  )
}

// ---- 页面入口 ----------------------------------------------------------------

const STUDIO_NAV_ITEMS = [
  { key: 'pipelines', label: '流水线', navIcon: 'git-branch' },
  { key: 'runs', label: '运行记录', navIcon: 'activity' },
  { key: 'config', label: '配置', navIcon: 'monitor' },
]

function PipelineStudio({ services, binding }) {
  const [tab, setTab] = useState('pipelines')
  const [snapshot, setSnapshot] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [selectedRunId, setSelectedRunId] = useState(null)
  const live = useRef(true)

  const refreshState = useCallback(async () => {
    try {
      const out = await queryService(services, 'state', {})
      if (live.current) {
        setSnapshot(out)
        setLoadError('')
      }
      return out
    } catch (failure) {
      if (live.current) setLoadError(errorText(failure))
      return null
    }
  }, [services])

  useEffect(() => {
    live.current = true
    void refreshState()
    return () => {
      live.current = false
    }
  }, [refreshState])

  const hasActiveRun = (snapshot?.runHistory ?? []).some((item) => isRunActive(item.state))
  const pollingList = hasActiveRun && !(tab === 'runs' && selectedRunId)
  useEffect(() => {
    if (!pollingList) return undefined
    let alive = true
    let timer
    const tick = async () => {
      await refreshState()
      if (alive) timer = setTimeout(tick, 4000)
    }
    timer = setTimeout(tick, 4000)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [pollingList, refreshState])

  useEffect(() => {
    // 绑定变化时重置页面状态，避免不同 profile 混用草稿。
    setSnapshot(null)
    setSelectedRunId(null)
    setTab('pipelines')
  }, [binding])

  const switchStudioTab = (key) => {
    setTab(key)
    if (key !== 'runs') setSelectedRunId(null)
    if (key !== 'runs' || !selectedRunId) void refreshState()
  }

  const active = tab
  return h(
    'main',
    { className: 'cicd-workflow' },
    h(
      'header',
      { className: 'pl-studio-header' },
      h(
        'div',
        { className: 'pl-studio-brand' },
        h(StudioBrandMark, null),
        h('h1', { className: 'pl-studio-brand-title' }, 'CI/CD 流水线'),
      ),
      h(
        'nav',
        { className: 'pl-studio-nav-region', 'aria-label': 'CI/CD 工作台导航' },
        h(
          'div',
          {
            className: 'pl-studio-nav',
            role: 'tablist',
            onKeyDown: (event) => handleTabListKeyDown(event, active, switchStudioTab),
          },
          STUDIO_NAV_ITEMS.map((item) =>
            h(
              'button',
              {
                key: item.key,
                type: 'button',
                role: 'tab',
                'aria-selected': active === item.key ? 'true' : 'false',
                tabIndex: active === item.key ? 0 : -1,
                'data-tab-key': item.key,
                className: 'pl-studio-tab',
                'data-active': active === item.key ? 'true' : undefined,
                disabled: !snapshot,
                onClick: () => switchStudioTab(item.key),
              },
              h(Icon, { name: item.navIcon, size: 15 }),
              h('span', null, item.label),
            ),
          ),
        ),
      ),
      h(
        'div',
        { className: 'pl-studio-meta' },
        snapshot &&
          h(
            'span',
            { className: 'pl-studio-badge', 'data-live': hasActiveRun ? 'true' : undefined },
            hasActiveRun ? '流水线运行中' : '工作台就绪',
          ),
        snapshot?.version && h('span', { className: 'pl-version', title: '插件版本' }, `v${snapshot.version}`),
      ),
    ),
    h(
      'div',
      { className: 'pl-studio-body' },
      loadError && h('div', { className: 'pl-studio-section' }, h(Banner, { tone: 'error' }, loadError)),
      !snapshot &&
        !loadError &&
        h(
          'div',
          { className: 'pl-loading-state', role: 'status' },
          h('span', { className: 'pl-loading-dot', 'aria-hidden': 'true' }),
          '正在加载 CI/CD 数据…',
        ),
      snapshot &&
        (active === 'pipelines'
          ? h(PipelinesTab, {
              services,
              snapshot,
              refreshState,
              onOpenConfig: () => switchStudioTab('config'),
              onOpenRun: (runId) => {
                setSelectedRunId(runId)
                setTab('runs')
              },
            })
          : active === 'runs'
            ? h(RunsTab, {
                services,
                snapshot,
                selectedRunId,
                setSelectedRunId,
                refreshState,
              })
            : h(ConfigTab, { services, snapshot, refreshState })),
    ),
  )
}

export function apply(ctx, config) {
  try {
    ctx.homeEntries.register({
      id: 'cicd',
      placement: 'primary',
      icon: 'play',
      titleKey: 'CI/CD',
      order: 40,
      component: () =>
        h(PipelineStudio, {
          services: ctx.profile.services,
          binding: config?.binding ?? config?.clientId ?? 'cicd',
        }),
    })
  } catch (failure) {
    console.error('[cicd-plugin] apply failed', failure)
    throw failure
  }
}
