import {
  Button,
  ConfirmDialog,
  Dialog,
  Disclosure,
  Field,
  Icon,
  IconButton,
  Select,
  SettingsInput,
  Tabs,
  Tag,
} from '@agnes/web-ui'
import React, { useEffect, useId, useRef, useState } from 'react'
import { apply as applyLegacy } from '../generated/client/index.js'
import { legacyWorkflowId } from '../workflow-contract.mjs'
import { partCollections, partLabels, workflowParts } from '../workflow-state.mjs'
import {
  buildFieldErrors,
  environmentFieldErrors,
  imageFieldErrors,
  imageStorageHost,
  sourceBuildFieldErrors,
  sourceFieldErrors,
} from '../workflow-validation.mjs'

const h = React.createElement
const service = (name) => `cicd.workflow.${name}`
const removalLabels = {
  ...partLabels,
  runner: 'SSH 服务器',
  environment: '部署配置',
  workflow: '工作流',
}
const actions = 'cicd-workflow-actions'
const heading = 'cicd-workflow-heading'
const fields = 'cicd-workflow-fields'
const muted = 'cicd-workflow-muted'
const initialParts = {
  workspace: { kind: 'local', directory: '' },
  build: { host: 'local', context: '.', dockerfile: 'Dockerfile' },
  image: { kind: 'local', name: 'web-app', registry: '', host: '' },
}
const initialEnvironment = {
  name: '',
  host: 'local',
  bind: '127.0.0.1',
  port: 18080,
  containerPort: 8080,
  url: '',
  healthPath: '',
}
const options = (rows) => rows.map(([value, label]) => ({ value, label }))
const stages = [
  { id: 'source', kind: 'workspace', label: '获取代码', icon: 'folder' },
  { id: 'build', kind: 'build', label: '构建镜像', icon: 'code' },
  { id: 'storage', kind: 'image', label: '存放镜像', icon: 'archive' },
  { id: 'deploy', kind: 'environment', label: '部署', icon: 'monitor' },
]
const stagesState = {
  waiting: '等待',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  unknown: '待核对',
}
const runModeLabel = { build: '只构建镜像', deploy: '部署已有镜像' }
const deploymentStateLabel = { running: '运行中', stopped: '已停止', missing: '容器缺失' }
const deploymentStateTone = { running: 'info', stopped: 'warn', missing: 'bad' }
const absolutePath = (path) => /^(?:[a-z]:[\\/]|[\\/])/iu.test(path)

function panel(title, body, action, icon) {
  return h(
    'section',
    { className: 'cicd-workflow-panel', 'aria-label': title },
    h(
      'div',
      { className: heading },
      h(
        'div',
        { className: 'cicd-workflow-panel-title' },
        icon && h('span', { className: 'cicd-workflow-panel-icon' }, h(Icon, { name: icon, size: 16 })),
        h('h2', null, title),
      ),
      action,
    ),
    body,
  )
}

function button(label, onClick, disabled = false, appearance = 'secondary-outline') {
  return h(Button, { appearance, onClick, disabled }, label)
}

function textField(label, value, onChange, { error, hint, wide, ...config } = {}) {
  return h(
    Field,
    { key: label, label, error, hint, className: wide ? 'cicd-workflow-field-wide' : undefined },
    h(SettingsInput, {
      surface: 'surface',
      value: value ?? '',
      onChange: (event) => onChange(event.target.value),
      ...config,
    }),
  )
}

function selectField(label, value, items, onChange, { id, error, hint, disabled } = {}) {
  return h(
    Field,
    { key: label, label, error, hint },
    h(Select, {
      id,
      'aria-label': label,
      value: value || undefined,
      placeholder: '请选择',
      size: 'middle',
      options: items,
      onChange,
      disabled,
      status: error ? 'error' : undefined,
    }),
  )
}

function recordList(rows, render) {
  return h('ul', { className: 'cicd-workflow-records', role: 'list' }, rows.map(render))
}

function recordRow(id, title, detail, action, status) {
  return h(
    'li',
    { key: id, className: 'cicd-workflow-record' },
    h(
      'div',
      { className: 'cicd-workflow-record-main' },
      h('div', { className: 'cicd-workflow-record-title' }, h('strong', null, title), status),
      detail && h('small', null, detail),
    ),
    action,
  )
}

function empty(icon, title, message, action) {
  return h(
    'div',
    { className: 'cicd-workflow-empty' },
    h(
      'span',
      { className: 'cicd-workflow-empty-icon', 'aria-hidden': true },
      h(Icon, { name: icon, size: 20 }),
    ),
    h('strong', null, title),
    h('p', { className: muted }, message),
    action,
  )
}

function workflowStepsView(chosen, names) {
  const locations = {
    workspace: chosen.workspace?.value.kind === 'github' ? 'GitHub 仓库' : '本地目录',
    build: names.get(chosen.build?.value.host),
    image: chosen.image && imageLocation(chosen.image.value, names),
    environment: names.get(chosen.environment?.host),
  }
  return h(
    'ol',
    { className: 'cicd-workflow-steps', role: 'list', 'aria-label': '工作流阶段' },
    stages.map(({ kind, label, icon }) =>
      h(
        'li',
        { key: kind, className: 'cicd-workflow-step', 'data-missing': chosen[kind] ? undefined : '' },
        h('span', { className: 'cicd-workflow-step-icon', 'aria-hidden': true }, h(Icon, { name: icon, size: 16 })),
        h('div', { className: 'cicd-workflow-step-copy' },
          h('span', { className: 'cicd-workflow-step-label' }, label),
          h('strong', { dir: 'auto', title: chosen[kind]?.name }, chosen[kind]?.name ?? '未配置'),
          chosen[kind] && locations[kind] && h('small', { dir: 'auto', title: locations[kind] }, locations[kind]),
        ),
      ),
    ),
  )
}

function PlatformAccess({ services, active }) {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [form, setForm] = useState(null)
  const [operation, setOperation] = useState(null)
  const [checking, setChecking] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [quota, setQuota] = useState(null)
  const quotaRequest = useRef(null)
  const saving = useRef(false)
  const savedVersion = useRef(0)

  useEffect(() => {
    if (!active) return
    let current = true
    const version = savedVersion.current
    setLoading(true)
    setLoadError('')
    setQuota(null)
    services
      .query('cicd.config.status', {})
      .then((result) => {
        if (current && savedVersion.current === version) setStatus(result)
      })
      .catch((error) => {
        if (current && savedVersion.current === version) setLoadError(error.message)
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
      quotaRequest.current = null
    }
  }, [active, refresh, services])

  useEffect(() => {
    if (!active || !operation || !checking) return
    let current = true
    let timer
    const deadline = Date.now() + 60_000
    const tick = async () => {
      try {
        const result = await services.effect('cicd.config.save', operation.input, {
          operationId: operation.id,
        })
        if (!current) return
        if (result.state === 'unknown') {
          setFeedback({ error: true, message: '保存结果尚未确认，请重新检查。' })
          setChecking(false)
          return
        }
        if (result.state === 'approval-required' || result.state === 'running') {
          const message =
            result.state === 'approval-required'
              ? '请在「操作审批」中允许保存平台连接。'
              : '正在保存平台连接…'
          setFeedback((previous) => (previous?.message === message ? previous : { message }))
          if (Date.now() < deadline) timer = setTimeout(tick, 2500)
          else setChecking(false)
          return
        }
        saving.current = false
        setOperation(null)
        setChecking(false)
        if (result.state !== 'completed' || result.output?.cloudReady !== true) {
          setFeedback({
            error: true,
            message: result.error?.message ?? result.output?.error?.message ?? '平台连接未保存。',
          })
          return
        }
        savedVersion.current++
        quotaRequest.current = null
        setQuota(null)
        setStatus(result.output)
        setLoadError('')
        setForm(null)
        setFeedback({ success: true, message: 'DevOps 平台连接已保存。' })
      } catch {
        if (!current) return
        setFeedback({ error: true, message: '暂时无法确认保存结果，请重新检查。' })
        setChecking(false)
      }
    }
    void tick()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [active, checking, operation, services])

  function openForm() {
    setFeedback(null)
    setForm({
      endpoint: status.endpoint || 'https://aicloud.agnes-ai.cn',
      account: status.account ?? '',
      registryHost: status.registryHost ?? '',
      token: '',
    })
  }

  async function checkQuota() {
    if (quotaRequest.current) return
    const request = {}
    quotaRequest.current = request
    setQuota({ loading: true })
    try {
      const result = await services.query('cicd.quota.get', {})
      if (quotaRequest.current === request) setQuota({ result })
    } catch (error) {
      if (quotaRequest.current === request) setQuota({ error: error.message })
    } finally {
      if (quotaRequest.current === request) quotaRequest.current = null
    }
  }

  function save(event) {
    event.preventDefault()
    if (saving.current) return
    const endpoint = form.endpoint.trim()
    const account = form.account.trim()
    const token = form.token.trim()
    if (!endpoint || !account || (!status.hasToken && !token)) {
      setFeedback({ error: true, message: '请填写平台地址、账号和个人 API Token。' })
      return
    }
    saving.current = true
    setFeedback({ message: '正在提交保存请求…' })
    setOperation({
      id: crypto.randomUUID(),
      input: { endpoint, account, registryHost: form.registryHost.trim(), ...(token ? { token } : {}) },
    })
    setChecking(true)
  }

  const notice =
    feedback &&
    h(
      'p',
      {
        role: feedback.error ? 'alert' : 'status',
        className: feedback.error ? 'cicd-workflow-error' : feedback.success ? 'cicd-workflow-notice' : muted,
      },
      feedback.message,
    )
  const retry = operation && !checking && button('检查保存结果', () => setChecking(true))
  const disabled = loading || !!loadError || !!operation
  const limits = quota?.result
  const quotaDetail = quota?.loading
    ? h('p', { role: 'status' }, '正在读取配额…')
    : quota?.error
      ? h('p', { role: 'alert' }, quota.error)
      : limits &&
        h('section', { className: 'cicd-workflow-quota', 'aria-label': '平台配额' },
          h('h3', null, status?.localReady ? '平台与本地配额' : '平台配额'),
          h('dl', { className: 'cicd-workflow-quota-grid' },
            [['仓库', limits.repos], ['并发构建', limits.buildConcurrency], ['部署副本', limits.deployReplicas]].map(([label, limit]) =>
              h('div', { key: label },
                h('dt', null, label),
                h('dd', null, h('strong', null, limit.used), ` / ${limit.limit}`),
              ),
            ),
          ),
        )
  const list = loadError
    ? h(
        'div',
        { className: 'cicd-workflow-content' },
        h('p', { role: 'alert', className: 'cicd-workflow-error' }, loadError),
        button('重新读取', () => setRefresh((value) => value + 1)),
      )
    : loading
      ? h('p', { role: 'status' }, '正在读取平台连接…')
      : status?.cloudReady
        ? recordList([status], (row) =>
            recordRow(
              'devops',
              'DevOps 平台',
              [row.endpoint, row.account].filter(Boolean).join(' · '),
              h(
                'div',
                { className: actions },
                button('查看配额', checkQuota, disabled || !!quota?.loading, 'ghost'),
                button('编辑', openForm, disabled, 'ghost'),
              ),
              h(Tag, { tone: 'info' }, '已配置'),
            ),
          )
        : empty(
            'plug',
            '还没有接入平台',
            '连接 DevOps 平台后可以查看仓库、构建和部署配额。',
            button('新增平台', openForm, disabled, 'primary'),
          )
  function closeForm() {
    if (!operation) setFeedback(null)
    setForm(null)
  }

  return h(
    'div',
    { className: 'cicd-workflow-content' },
    !form && notice,
    !form && retry && h('div', { className: actions }, retry),
    panel(
      '平台连接',
      h('div', { className: 'cicd-workflow-content' }, list, quotaDetail),
      null,
      'plug',
    ),
    h(
      Dialog,
      {
        title: status?.cloudReady ? '编辑 DevOps 平台' : '新增平台',
        open: active && !!form,
        size: 'md',
        footer: null,
        onCancel: closeForm,
        mask: { closable: false },
        destroyOnHidden: true,
      },
      form &&
        h(
          'form',
          { className: 'cicd-workflow-form', onSubmit: save },
          h(
            'div',
            { className: fields },
            selectField('平台类型', 'devops', options([['devops', 'DevOps 平台']]), undefined, {}),
            ...[
              ['endpoint', '平台地址', { required: true, type: 'url' }],
              ['account', '平台账号', { required: true }],
              [
                'token',
                '个人 API Token',
                {
                  type: 'password',
                  required: !status.hasToken,
                  autoComplete: 'new-password',
                  hint: status.hasToken ? '留空会保留原有令牌。' : undefined,
                },
              ],
              ['registryHost', '镜像仓库地址（选填）', {}],
            ].map(([key, label, props]) =>
              textField(label, form[key], (value) => setForm((current) => ({ ...current, [key]: value })), {
                ...props,
                disabled: !!operation,
                wide: true,
              }),
            ),
          ),
          notice,
          h(
            'div',
            { className: 'cicd-workflow-footer' },
            button(operation ? '关闭' : '取消', closeForm),
            operation ? retry : h(Button, { appearance: 'primary', htmlType: 'submit' }, '保存平台'),
          ),
        ),
    ),
  )
}

function partValue(kind, draft) {
  const raw = draft.value
  const value =
    kind === 'workspace'
      ? raw.kind === 'local'
        ? { kind: 'local', directory: (raw.directory ?? '').trim() }
        : { kind: 'github', repository: (raw.repository ?? '').trim(), ref: (raw.ref ?? '').trim() }
      : kind === 'build'
        ? { host: raw.host, context: raw.context.trim(), dockerfile: raw.dockerfile.trim() }
        : {
            kind: raw.kind,
            name: raw.name.trim(),
            ...(raw.kind === 'server' && raw.host && { host: raw.host }),
            ...(raw.kind === 'registry' && { registry: (raw.registry ?? '').trim().replace(/\/+$/u, '') }),
          }
  return { id: draft.id, name: draft.name.trim(), value }
}

function configurationHost(kind, value) {
  if (kind === 'build' || kind === 'environment') return value.host
  return kind === 'image' && value.kind !== 'registry' ? imageStorageHost(value) : null
}

function fromReceipt(receipt) {
  if (receipt.state !== 'completed')
    throw new Error(receipt.error?.message ?? `操作未完成（${receipt.state}）`)
  if (!receipt.output?.ok) throw new Error(receipt.output?.error ?? '操作未完成')
  return receipt.output
}

function connectionNames(runners) {
  return new Map([
    ['local', '本机 Docker'],
    ...runners.map(({ id, name, host }) => [id, `${name} · ${host}`]),
  ])
}

function environmentAccess(env, hosts) {
  if (env.url) return `访问地址 ${env.url}`
  if (env.bind === '127.0.0.1')
    return env.host === 'local'
      ? `仅此电脑可访问 · 127.0.0.1:${env.port}`
      : `仅在部署服务器上访问 · 127.0.0.1:${env.port}`
  const host = hosts.get(env.host)
  if (!host) return '服务器不可用'
  return `预计访问 http://${host.includes(':') ? `[${host}]` : host}:${env.port}`
}

function imageLocation(image, names) {
  return image.kind === 'registry' ? image.registry : (names.get(imageStorageHost(image)) ?? '服务器不可用')
}

function sourceLocation(source) {
  return source.kind === 'local' ? source.directory : `${source.repository} · ${source.ref}`
}

function useDraft() {
  const [id, select] = useState(null)
  const [drafts, setDrafts] = useState({})
  function change(value) {
    select(value.id)
    setDrafts((previous) => ({ ...previous, [value.id]: value }))
  }
  function forget(removedId) {
    if (id === removedId) select(null)
    setDrafts((previous) => {
      const next = { ...previous }
      delete next[removedId]
      return next
    })
  }
  return { id, select, draft: drafts[id], change, forget }
}

function ConfigurationForm({
  kind,
  draft,
  update,
  chooseMachine,
  targets,
  errors,
  prefix,
  busy,
  save,
  cancel,
  checkDocker,
  checkBuild,
  workspaces,
  workspaceId,
  chooseWorkspace,
  dockerStatus,
}) {
  const value = draft.value
  const field = (key, props) => ({ id: `${prefix}-${key}`, error: errors[key], disabled: busy, ...props })
  const set = (key) => (next) => update({ ...draft, value: { ...value, [key]: next } })
  const host = configurationHost(kind, value)
  const machineField = (label, current, list, change, key) =>
    selectField(label, current, list, change, field(key, { disabled: busy }))
  const groups = {
    workspace: () =>
      h(
        React.Fragment,
        null,
        selectField(
          '代码来源',
          value.kind,
          options([
            ['local', '本地项目'],
            ['github', 'GitHub'],
          ]),
          (kind) => update({ ...draft, value: { ...value, kind, ref: value.ref ?? 'main' } }),
          { disabled: busy },
        ),
        value.kind === 'local'
          ? textField(
              '本机项目目录',
              value.directory,
              set('directory'),
              field('directory', {
                wide: true,
                maxLength: 1024,
                placeholder: 'D:/projects/web-app',
                hint: '填写已有项目的完整目录。',
              }),
            )
          : h(
              React.Fragment,
              null,
              textField(
                'GitHub 仓库',
                value.repository,
                set('repository'),
                field('repository', { maxLength: 512, placeholder: 'https://github.com/org/web-app' }),
              ),
              textField('分支或标签', value.ref, set('ref'), field('ref', { maxLength: 128 })),
            ),
      ),
    build: () =>
      h(
        React.Fragment,
        null,
        machineField(
          '构建机器',
          value.host,
          targets,
          (machine) => chooseMachine({ ...value, host: machine }),
          'host',
        ),
        textField(
          'Dockerfile 路径',
          value.dockerfile,
          set('dockerfile'),
          field('dockerfile', {
            maxLength: 512,
            hint: '相对于项目目录。',
          }),
        ),
        textField(
          '构建目录',
          value.context,
          set('context'),
          field('context', {
            maxLength: 512,
            hint: '项目根目录填 .。',
          }),
        ),
      ),
    image: () =>
      h(
        React.Fragment,
        null,
        machineField(
          '镜像存放位置',
          value.kind === 'registry' ? 'registry:' : host,
          [...targets, { value: 'registry:', label: '镜像仓库' }],
          (machine) =>
            chooseMachine({
              ...value,
              kind: machine === 'registry:' ? 'registry' : machine === 'local' ? 'local' : 'server',
              host: machine,
            }),
          'imageHost',
        ),
        textField('镜像名称', value.name, set('name'), field('imageName', { maxLength: 160 })),
        value.kind === 'registry' &&
          textField(
            '镜像仓库地址',
            value.registry,
            set('registry'),
            field('registry', {
              maxLength: 240,
              placeholder: 'ghcr.io/example-org',
              hint: '构建机推送，部署机拉取。',
            }),
          ),
      ),
  }
  return h(
    React.Fragment,
    null,
    h(
      'div',
      { className: fields },
      textField(
        '配置名称',
        draft.name,
        (name) => update({ ...draft, name }),
        field('name', { maxLength: 100, wide: true }),
      ),
      groups[kind](),
    ),
    host && dockerStatus,
    kind === 'build' &&
      workspaces.length > 0 &&
      h(
        'div',
        { className: 'cicd-workflow-check-row' },
        selectField(
          '用于检查的项目',
          workspaceId,
          options(workspaces.map(({ id, name }) => [id, name])),
          chooseWorkspace,
          { disabled: busy },
        ),
        button('检查 Dockerfile', checkBuild, busy || !workspaceId),
      ),
    kind === 'build' &&
      !workspaces.length &&
      h('p', { className: muted }, '保存项目配置后可检查 Dockerfile。'),
    h(
      'div',
      { className: 'cicd-workflow-footer' },
      button('取消', cancel, busy, 'ghost'),
      host && button('检测 Docker', () => checkDocker(host), busy),
      button('保存配置', save, busy, 'primary'),
    ),
  )
}

function EnvironmentForm({
  draft,
  update,
  targets,
  names,
  hosts,
  errors,
  prefix,
  busy,
  save,
  check,
  chooseMachine,
  dockerStatus,
  cancel,
}) {
  const field = (key, props) => ({ id: `${prefix}-${key}`, error: errors[key], disabled: busy, ...props })
  const set = (key) => (value) => update({ ...draft, [key]: value })
  return h(
    React.Fragment,
    null,
    h(
      React.Fragment,
      null,
      h(
        'div',
        { className: fields },
        textField(
          '环境名称',
          draft.name,
          set('name'),
          field('environmentName', { maxLength: 100, placeholder: '测试环境' }),
        ),
        selectField(
          '部署机器',
          draft.host,
          targets,
          chooseMachine,
          field('environmentHost', { disabled: busy }),
        ),
        selectField(
          '谁可以连接',
          draft.bind,
          options([
            ['127.0.0.1', '仅部署机器自己'],
            ['0.0.0.0', '允许其他机器连接'],
          ]),
          set('bind'),
          {
            disabled: busy,
            hint:
              draft.bind === '127.0.0.1'
                ? '云服务器上的应用只能从那台服务器访问。'
                : '实际能否连上还取决于服务器网络。',
          },
        ),
        textField('访问端口', draft.port, set('port'), field('port', { type: 'number', min: 1, max: 65535 })),
        textField(
          '应用端口',
          draft.containerPort,
          set('containerPort'),
          field('containerPort', { type: 'number', min: 1, max: 65535, hint: '应用在容器里监听的端口。' }),
        ),
      ),
      h(
        'div',
        { className: 'cicd-workflow-summary' },
        h('p', null, `${names.get(draft.host) ?? '请选择机器'} · ${environmentAccess(draft, hosts)}`),
      ),
      dockerStatus,
      h(
        Disclosure,
        {
          summary: '高级设置',
          variant: 'plain',
          key: errors.url || errors.healthPath ? 'invalid' : 'advanced',
          defaultOpen: !!(errors.url || errors.healthPath),
        },
        h(
          'div',
          { className: fields },
          textField(
            '已有访问网址',
            draft.url,
            set('url'),
            field('url', {
              maxLength: 512,
              placeholder: 'https://test.example.com',
              hint: '已有域名或代理时填写。',
            }),
          ),
          textField(
            '健康检查路径',
            draft.healthPath,
            set('healthPath'),
            field('healthPath', { maxLength: 256, placeholder: '/health' }),
          ),
        ),
      ),
      h(
        'div',
        { className: 'cicd-workflow-footer' },
        button('取消', cancel, busy, 'ghost'),
        button('检测 Docker', () => check(draft.host), busy),
        button('保存部署配置', () => save(draft), busy, 'primary'),
      ),
    ),
  )
}

function RunResult({ run, missing, selected, requestState, retry, stop, busy, deployment }) {
  const [logStage, setLogStage] = useState(null)
  const logId = useId()
  return h(
    'section',
    { className: 'cicd-workflow-content', 'aria-label': '运行结果' },
    requestState
      ? h(
          'div',
          { className: 'cicd-workflow-content' },
          h('p', { role: 'status' }, requestState === 'approval-required'
            ? '当前账户策略要求在「待处理」确认。'
            : requestState === 'unknown' ? '暂时无法获取运行状态。' : '正在启动…'),
          requestState === 'unknown' && h('div', { className: actions }, button('刷新运行状态', retry)),
        )
      : run
        ? h(
            React.Fragment,
            null,
            h(
              'div',
              { className: 'cicd-workflow-summary cicd-workflow-run-summary' },
              h('strong', { role: 'status', 'data-stage-state': run.state }, stagesState[run.state]),
              run.startedAt && h('small', null, `开始于 ${new Date(run.startedAt).toLocaleString()}`),
              run.finishedAt && h('small', null, `结束于 ${new Date(run.finishedAt).toLocaleString()}`),
            ),
            run.error && h('p', { role: 'alert', className: 'cicd-workflow-error' }, run.error),
            run.recovery && h('p', { className: muted }, run.recovery),
            deployment &&
              h(
                'p',
                { className: muted, role: 'status' },
                `当前部署状态：${deploymentStateLabel[deployment.state] ?? deployment.state}${deployment.url ? ` · ${deployment.url}` : ''}`,
              ),
            run.url &&
              h(
                'div',
                { className: actions },
                h(
                  Button,
                  { appearance: 'primary', href: run.url, target: '_blank', rel: 'noreferrer' },
                  '打开应用',
                ),
                h('small', null, run.url),
              ),
            run.state === 'running' &&
              h(
                'div',
                { className: actions },
                button('停止运行', () => stop(run.id), busy),
              ),
            h(
              'ol',
              { className: 'cicd-workflow-result-list', role: 'list' },
              stages.filter(({ id }) => !run.mode || run.stages.some(({ name }) => name === id)).map(({ id, label }) => {
                const current = run.stages.find(({ name }) => name === id)
                const state = current?.state ?? 'waiting'
                const expanded = id === logStage
                return h(
                  'li',
                  { key: id },
                  h(
                    'div',
                    { className: 'cicd-workflow-result-row' },
                    h('span', null, label),
                    h('small', { 'data-stage-state': state }, stagesState[state]),
                    h(
                      Button,
                      {
                        appearance: 'ghost',
                        size: 'small',
                        'aria-expanded': expanded,
                        'aria-controls': expanded ? logId : undefined,
                        'aria-label': `${expanded ? '收起' : '查看'}${label}日志`,
                        onClick: () => setLogStage(expanded ? null : id),
                      },
                      expanded ? '收起日志' : '查看日志',
                    ),
                  ),
                  expanded && h('pre', { id: logId, tabIndex: 0, 'aria-label': `${label}日志` }, current?.log || '暂无日志'),
                )
              }),
            ),
            (run.source || run.commit || run.image || run.containerName) &&
              h(
                Disclosure,
                { summary: '构建详情', variant: 'plain' },
                run.source?.kind === 'github' && h('p', null, `仓库 ${run.source.repository}（${run.source.ref}）`),
                run.source?.kind === 'local' && h('p', null, `项目目录 ${run.source.directory}`),
                run.commit && h('p', null, `提交 ${run.commit.slice(0, 12)}`),
                run.image && h('p', null, `镜像 ${run.image}`),
                run.containerName && h('p', null, `容器 ${run.containerName}`),
              ),
          )
        : h(
            'p',
            { className: muted, role: 'status' },
            missing
              ? '找不到该次运行记录。'
              : selected
                ? '正在读取运行详情…'
                : '运行后会在这里显示进度、日志和应用地址。',
          ),
  )
}

function WorkflowPage({ services, binding, Legacy }) {
  const prefix = useId()
  const pendingKey = `cicd-workflow:${binding}`
  const partEditors = { workspace: useDraft(), build: useDraft(), image: useDraft() }
  const environment = useDraft()
  const workflow = useDraft()
  const [tab, setTab] = useState('workflows')
  const [workflowSearch, setWorkflowSearch] = useState('')
  const [selectedWorkflowId, setSelectedWorkflowId] = useState('')
  const [dialog, setDialog] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [snapshot, setSnapshot] = useState(null)
  const [runFilter, setRunFilter] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [formErrors, setFormErrors] = useState({})
  const [dockerChecks, setDockerChecks] = useState({})
  const [buildWorkspace, setBuildWorkspace] = useState('')
  const checkedMachine = useRef(null)
  const [runDetail, setRunDetail] = useState(null)
  const [requestState, setRequestState] = useState('running')
  const [containerLogs, setContainerLogs] = useState(null)
  const [logTail, setLogTail] = useState(200)
  const [logRefresh, setLogRefresh] = useState(0)
  const [pending, setPending] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null')
      return saved?.input?.mode ? null : saved
    } catch {
      return null
    }
  })
  const live = useRef(false)
  const locked = useRef(false)
  const intent = useRef(0)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      intent.current++
    }
  }, [])

  useEffect(() => {
    if (tab === 'platforms') return
    let current = true
    services
      .query(service('state'), {})
      .then((value) => {
        if (!current) return
        setSnapshot((previous) =>
          previous && previous.settings.revision > value.settings.revision ? previous : value,
        )
      })
      .catch((failure) => {
        if (current) setError(failure.message)
      })
    return () => {
      current = false
    }
  }, [services, tab, refresh])

  const active = snapshot?.history.find((row) => row.state === 'running')
  const runDialog = dialog?.kind === 'runs' ? dialog : null
  const selectedRunId =
    runDialog && (runDialog.runId ?? snapshot?.history.find((row) => row.workflowId === runDialog.id)?.id)
  const activeId = active?.id
  useEffect(() => {
    if ((tab !== 'workflows' && tab !== 'runs') || !activeId) return
    let current = true
    let timer
    const tick = async () => {
      try {
        const result = await services.query(service('status'), { runId: activeId })
        if (!current) return
        if (activeId === selectedRunId) setRunDetail({ id: activeId, run: result.run })
        if (result.run?.state === 'running') timer = setTimeout(tick, 1500)
        else {
          setSnapshot(
            (previous) =>
              previous && {
                ...previous,
                history: previous.history.map((row) =>
                  row.id === activeId ? { ...row, state: result.run?.state ?? 'unknown' } : row,
                ),
              },
          )
          setRefresh((value) => value + 1)
        }
      } catch (failure) {
        if (current) setError(failure.message)
      }
    }
    void tick()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [tab, services, activeId, selectedRunId])

  useEffect(() => {
    if (!selectedRunId || selectedRunId === activeId) return
    let current = true
    services
      .query(service('status'), { runId: selectedRunId })
      .then((result) => {
        if (current) setRunDetail({ id: selectedRunId, run: result.run })
      })
      .catch((failure) => {
        if (current) setError(failure.message)
      })
    return () => {
      current = false
    }
  }, [services, selectedRunId, activeId])

  useEffect(() => {
    if (!pending) return
    let current = true
    let timer
    const finish = () => {
      sessionStorage.removeItem(pendingKey)
      setPending(null)
    }
    const tick = async () => {
      let receipt
      try {
        receipt = await services.effect(service('run'), pending.input, { operationId: pending.id })
        if (!current) return
        if (receipt.state === 'approval-required' || receipt.state === 'running') {
          setRequestState(receipt.state)
          timer = setTimeout(tick, 1800)
          return
        }
        const output = fromReceipt(receipt)
        const { run: started } = await services.query(service('status'), { runId: output.runId })
        if (!current) return
        finish()
        if (started) {
          setRunDetail({ id: started.id, run: started })
          setDialog((current) => current?.kind === 'runs' && !current.runId &&
            current.id === pending.input.workflowId ? { ...current, runId: started.id } : current)
          const row = {
            id: started.id,
            state: started.state,
            startedAt: started.startedAt,
            workflowId: started.workflowId ?? pending.input.workflowId ?? legacyWorkflowId,
            workflowName: started.workflowName,
            mode: started.mode,
          }
          setSnapshot(
            (previous) =>
              previous && {
                ...previous,
                history: [row, ...previous.history.filter(({ id }) => id !== row.id)].slice(0, 20),
              },
          )
        }
      } catch (failure) {
        if (!current) return
        setError(failure.message)
        if (
          receipt?.state === 'refused' ||
          receipt?.state === 'cancelled' ||
          receipt?.state === 'unknown' ||
          (receipt?.state === 'completed' && !receipt.output?.ok)
        )
          finish()
        else setRequestState('unknown')
      }
    }
    void tick()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [pending, pendingKey, services])

  useEffect(() => {
    if (dialog?.kind !== 'containerLogs') return
    let current = true
    setContainerLogs({ loading: true, logs: '', error: '' })
    services
      .query(service('logs'), { environmentId: dialog.deployment.environmentId, tail: logTail })
      .then((result) => {
        if (!current) return
        setContainerLogs({
          loading: false,
          logs: result?.logs ?? '',
          error: result?.ok === false ? result?.error ?? '读取容器日志失败' : '',
        })
      })
      .catch((failure) => {
        if (current) setContainerLogs({ loading: false, logs: '', error: failure.message })
      })
    return () => {
      current = false
    }
  }, [dialog, logTail, logRefresh, services])

  function updateDeployment(deployment) {
    if (!deployment?.environmentId) return
    setSnapshot((previous) => {
      if (!previous) return previous
      const list = previous.deployments ?? []
      const exists = list.some((row) => row.environmentId === deployment.environmentId)
      return {
        ...previous,
        deployments: exists
          ? list.map((row) => (row.environmentId === deployment.environmentId ? deployment : row))
          : [...list, deployment],
      }
    })
  }

  function startService(deployment) {
    if (busy) return
    void act(async () => {
      const operationId = crypto.randomUUID()
      const receipt = await effectWithApproval(() =>
        services.effect(service('start'), { environmentId: deployment.environmentId }, { operationId }),
      )
      if (!live.current) return
      if (approvalPending(receipt)) throw new Error('等待「操作审批」中允许后重试。')
      const output = fromReceipt(receipt)
      updateDeployment(output.deployment)
      setNotice(
        output.warning
          ? `服务「${output.deployment?.environmentName ?? deployment.environmentName}」已启动：${output.warning}`
          : `服务「${output.deployment?.environmentName ?? deployment.environmentName}」已启动`,
      )
    })
  }

  function stopService(deployment) {
    if (busy) return
    void act(async () => {
      const operationId = crypto.randomUUID()
      const receipt = await effectWithApproval(() =>
        services.effect(service('stop'), { environmentId: deployment.environmentId }, { operationId }),
      )
      if (!live.current) return
      if (approvalPending(receipt)) throw new Error('等待「操作审批」中允许后重试。')
      const output = fromReceipt(receipt)
      updateDeployment(output.deployment)
      setDialog(null)
      setNotice(`服务「${output.deployment?.environmentName ?? deployment.environmentName}」已关闭（容器与镜像保留，可随时重新启动）`)
    })
  }

  async function act(work) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (failure) {
      if (live.current) setError(failure.message)
    } finally {
      locked.current = false
      if (live.current) setBusy(false)
    }
  }

  async function persist(name, input, success, close = false) {
    const operationId = crypto.randomUUID()
    const receipt = await effectWithApproval(() =>
      services.effect(service(name), input, { operationId }),
    )
    if (approvalPending(receipt)) throw new Error('等待「操作审批」中允许后重试。')
    const output = fromReceipt(receipt)
    if (!live.current) return
    if (output.settings) setSnapshot((previous) => previous && { ...previous, settings: output.settings })
    if (close) setDialog(null)
    setNotice(success)
  }

  // Services with requiresApproval=always ask in the native approval surface. Retry with the
  // same operationId until the receipt settles; stop early when the approval is rejected,
  // expired or withdrawn so the page does not wait for the full timeout.
  async function effectWithApproval(call, { timeoutMs = 90_000 } = {}) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const receipt = await call()
      if (receipt?.state === 'approval-required') {
        const status = receipt.approvalStatus
        if (status === 'rejected' || status === 'expired' || status === 'withdrawn') return receipt
        if (Date.now() > deadline) return receipt
        await new Promise((resolve) => setTimeout(resolve, 1800))
        continue
      }
      if (receipt?.state === 'running') {
        if (Date.now() > deadline) return receipt
        await new Promise((resolve) => setTimeout(resolve, 1800))
        continue
      }
      return receipt
    }
  }

  function approvalPending(receipt) {
    return receipt?.state === 'approval-required' || receipt?.state === 'running'
  }

  function resetFeedback() {
    intent.current++
    setError('')
    setNotice('')
    setFormErrors({})
  }

  function chooseTab(next, workflowFilter = '') {
    checkedMachine.current = null
    resetFeedback()
    setDialog(null)
    if (next === 'runs') setRunFilter(workflowFilter)
    setTab(next)
  }

  function showDialog(kind, id) {
    checkedMachine.current = null
    resetFeedback()
    setDialog({ kind, id })
  }

  function closeDialog() {
    if (locked.current) return
    resetFeedback()
    setDialog(null)
  }

  function checkRemoval(kind, row) {
    if (locked.current) return
    resetFeedback()
    const target = { kind, id: row.id, name: row.name }
    setDialog({ kind: 'remove', target })
    void act(async () => {
      const check = await services.query(service('removal'), { kind, id: row.id })
      if (live.current) setDialog({ kind: 'remove', target: { ...target, ...check } })
    })
  }

  function confirmRemoval(target) {
    const { kind, id, revision, references } = target
    if (!references || references.length) return
    void act(async () => {
      const runner = kind === 'runner'
      const operationId = crypto.randomUUID()
      const receipt = await effectWithApproval(() =>
        services.effect(
          runner ? 'cicd.runner.delete' : service('remove'),
          runner ? { id } : { kind, id, revision },
          { operationId },
        ),
      )
      if (!live.current) return
      if (approvalPending(receipt)) throw new Error('等待「操作审批」中允许后重试。')
      const output = receipt.output
      if (receipt.state !== 'completed' || !(runner ? output?.deleted : output?.ok)) {
        const detail = receipt.error?.message ?? output?.error?.message ?? output?.error
        throw new Error(
          typeof detail === 'string'
            ? detail.replace(/^RUNNER_IN_USE:\s*/u, '')
            : '删除未完成，请重新检查后再试',
        )
      }
      setSnapshot(
        (previous) =>
          previous &&
          (runner
            ? { ...previous, runners: previous.runners.filter((item) => item.id !== id) }
            : { ...previous, settings: output.settings }),
      )
      const draft = { ...partEditors, environment, workflow }[kind]
      draft?.forget(id)
      if (runner) {
        setDockerChecks((previous) => {
          const next = { ...previous }
          delete next[id]
          return next
        })
      }
      setDialog(null)
      setNotice(`已删除「${target.name}」`)
    })
  }

  function removeButton(kind, row) {
    return h(
      Button,
      {
        appearance: 'ghost',
        disabled: busy,
        'aria-label': `删除${removalLabels[kind]} ${row.name}`,
        onClick: () => checkRemoval(kind, row),
      },
      '删除',
    )
  }

  function configurationActions(kind, row, edit) {
    return h('div', { className: actions }, button('编辑', edit, false, 'ghost'), removeButton(kind, row))
  }

  if (!snapshot)
    return h(
      'main',
      { className: 'cicd-workflow' },
      panel(
        'CI/CD',
        h('p', { role: error ? 'alert' : 'status' }, error || '正在读取配置…'),
        error && button('重新加载', () => {
          setError('')
          setRefresh((value) => value + 1)
        }),
      ),
    )

  const { settings, runners } = snapshot
  const deployments = snapshot.deployments ?? []
  const { workspaces, environments, workflows, revision } = settings
  const names = connectionNames(runners)
  const hosts = new Map([['local', '127.0.0.1'], ...runners.map(({ id, host }) => [id, host])])
  const targets = [
    { value: 'local', label: '本机 Docker' },
    ...runners.map(({ id, verified }) => ({
      value: id,
      label: names.get(id) + (verified ? '' : '（待验证）'),
      disabled: !verified,
    })),
  ]
  const validTarget = (id) => targets.some((row) => row.value === id && !row.disabled)
  const activePart = Object.hasOwn(partCollections, dialog?.kind) ? dialog.kind : null
  const partEditor = activePart && partEditors[activePart]
  const storedPart =
    activePart && settings[partCollections[activePart]].find(({ id }) => id === partEditor.id)
  const partDraft = partEditor && (partEditor.draft ?? storedPart)
  const env = environment.draft ?? environments.find(({ id }) => id === environment.id)
  const storedWorkflow = workflows.find(({ id }) => id === workflow.id)
  const rawWorkflow = workflow.draft ?? storedWorkflow
  const workflowDraft = rawWorkflow && {
    id: rawWorkflow.id,
    name: rawWorkflow.name,
    ...workflowParts(rawWorkflow),
    environment: rawWorkflow.environment,
  }
  const workflowValue = workflowDraft && { ...workflowDraft, name: workflowDraft.name.trim() }
  const saved =
    !!storedWorkflow &&
    storedWorkflow.name === workflowValue.name &&
    Object.entries(workflowParts(storedWorkflow)).every(([kind, id]) => workflowValue[kind] === id) &&
    storedWorkflow.environment === workflowValue.environment
  const partLists = {
    ...Object.fromEntries(Object.entries(partCollections).map(([kind, key]) => [kind, settings[key]])),
    environment: environments,
  }
  const hasWorkflowParts = Object.values(partLists).every((rows) => rows.length > 0)
  const configurationLabels = { ...partLabels, environment: '部署配置' }
  const workspaceForCheck = workspaces.find(
    ({ id }) => id === (buildWorkspace || (workspaces.length === 1 ? workspaces[0].id : '')),
  )

  function openPart(kind, id) {
    partEditors[kind].select(id)
    if (kind === 'build') setBuildWorkspace('')
    showDialog(kind, id)
  }

  function newPart(kind) {
    const id = crypto.randomUUID()
    partEditors[kind].change({ id, name: '', value: initialParts[kind] })
    openPart(kind, id)
  }

  function openEnvironment(id) {
    environment.select(id)
    showDialog('environment', id)
  }

  function newEnvironment() {
    const id = crypto.randomUUID()
    environment.change({ ...initialEnvironment, id })
    openEnvironment(id)
  }

  function newWorkflow() {
    workflow.change({
      id: crypto.randomUUID(),
      name: '',
      ...Object.fromEntries(
        Object.entries(partLists).map(([kind, rows]) => [kind, rows.length === 1 ? rows[0].id : '']),
      ),
    })
    showDialog('workflow')
  }

  function selectedParts(row) {
    const ids = { ...workflowParts(row), environment: row.environment }
    return Object.fromEntries(
      Object.entries(partLists).map(([kind, rows]) => [kind, rows.find(({ id }) => id === ids[kind])]),
    )
  }

  function showRuns(id, runId) {
    resetFeedback()
    setRunDetail(null)
    setDialog({ kind: 'runs', id, runId })
  }

  function showErrors(errors) {
    setFormErrors(errors)
    setError('')
    setNotice('')
    return Object.keys(errors).length > 0
  }

  function savePart(kind, draft) {
    const part = partValue(kind, draft)
    const errors =
      kind === 'workspace'
        ? sourceFieldErrors(part.value, absolutePath)
        : kind === 'build'
          ? buildFieldErrors(part.value)
          : imageFieldErrors(part.value)
    if (!part.name) errors.name = '请输入配置名称'
    const host = configurationHost(kind, part.value)
    if (host && !validTarget(host))
      errors[kind === 'image' ? 'imageHost' : 'host'] = '请选择本机或已确认的 SSH 服务器'
    if (showErrors(errors)) return
    void act(async () => {
      if (host && checkedMachine.current !== host) await readDocker(host)
      await persist('part', { revision, configuration: { kind, part } }, `${partLabels[kind]}已保存`, true)
      partEditors[kind].forget(part.id)
    })
  }

  function saveEnvironment(candidate) {
    const errors = environmentFieldErrors(candidate)
    if (!validTarget(candidate.host)) errors.environmentHost = '请选择本机或已确认的部署服务器'
    if (showErrors(errors)) return
    void act(async () => {
      if (checkedMachine.current !== candidate.host) await readDocker(candidate.host)
      await persist(
        'environment',
        {
          revision,
          environment: {
            ...candidate,
            name: candidate.name.trim(),
            url: candidate.url.trim(),
            healthPath: candidate.healthPath.trim(),
            port: Number(candidate.port),
            containerPort: Number(candidate.containerPort),
          },
        },
        '部署配置已保存',
        true,
      )
      environment.forget(candidate.id)
    })
  }

  function saveWorkflow() {
    const selected = selectedParts(workflowValue)
    const errors = Object.fromEntries(
      Object.keys(selected)
        .filter((kind) => !selected[kind])
        .map((kind) => [kind, `请选择${configurationLabels[kind]}`]),
    )
    if (!workflowValue.name) errors.workflowName = '请输入工作流名称'
    if (showErrors(errors)) return
    void act(() => persist('manage', { revision, workflow: workflowValue }, '工作流已保存', true))
  }

  async function readDocker(host) {
    const request = intent.current
    checkedMachine.current = null
    setDockerChecks((previous) => ({ ...previous, [host]: { state: 'checking' } }))
    try {
      let version
      if (host === 'local') {
        const local = await services.query(service('docker'), {})
        if (!local.version) throw new Error(local.error ?? '无法确认本机 Docker 可用')
        version = local.version
      } else {
        const operationId = crypto.randomUUID()
        const receipt = await effectWithApproval(() =>
          services.effect('cicd.runner.test', { id: host }, { operationId }),
        )
        if (approvalPending(receipt)) throw new Error('等待「操作审批」中允许后重试。')
        if (receipt.state !== 'completed') throw new Error(receipt.error?.message ?? 'SSH 检测未完成')
        if (receipt.output?.ok === false)
          throw new Error(receipt.output.error?.message ?? 'SSH 检测失败')
        const result = receipt.output?.test
        if (!result?.verified || !result.dockerVersion || result.error)
          throw new Error(result?.error ?? '无法确认服务器上的 Docker 可用')
        version = result.dockerVersion
      }
      if (live.current) {
        if (request === intent.current) checkedMachine.current = host
        setDockerChecks((previous) => ({ ...previous, [host]: { state: 'ready', version } }))
      }
    } catch (failure) {
      if (live.current)
        setDockerChecks((previous) => ({
          ...previous,
          [host]: { state: 'failed', message: failure.message },
        }))
      throw failure
    }
  }

  function checkDocker(host) {
    if (!validTarget(host)) {
      setError('请先在机器管理确认 SSH 连接')
      return
    }
    void act(() => readDocker(host))
  }

  function dockerStatus(host) {
    const check = dockerChecks[host]
    if (!check) return h('span', { className: muted }, 'Docker 未检测')
    if (check.state === 'checking') return h('span', { role: 'status', className: muted }, '正在检测 Docker…')
    return check.state === 'ready'
      ? h(Tag, { tone: 'info' }, check.version ? `Docker ${check.version} 可用` : 'Docker 可用')
      : h(Tag, { tone: 'bad', title: check.message }, 'Docker 不可用')
  }

  function changeMachine(editor, next, host) {
    updateDraft(editor, next)
    checkedMachine.current = null
    if (host && validTarget(host)) checkDocker(host)
  }

  function beginRun(workflowId) {
    if (pending || active) return
    showRuns(workflowId)
    const operation = { id: crypto.randomUUID(), input: { revision, workflowId } }
    sessionStorage.setItem(pendingKey, JSON.stringify(operation))
    setRequestState('running')
    setPending(operation)
  }

  function preflight(candidate, publishId) {
    if (locked.current) return
    const request = ++intent.current
    if (!publishId && showErrors(sourceBuildFieldErrors(candidate.source, candidate.build, absolutePath)))
      return
    void act(async () => {
      const result = await services.query(service('preflight'), {
        source: candidate.source,
        build: candidate.build,
      })
      if (!live.current || request !== intent.current) return
      const [first] = Object.keys(result.errors)
      if (first) {
        if (publishId) {
          if (['directory', 'repository', 'ref'].includes(first)) {
            openPart('workspace', candidate.workspaceId)
          } else {
            openPart('build', candidate.buildId)
            setBuildWorkspace(candidate.workspaceId)
          }
        }
        showErrors(result.errors)
        return
      }
      if (!publishId) {
        setNotice('已找到 Dockerfile 和构建目录。')
        return
      }
      beginRun(publishId)
    })
  }

  function updateDraft(editor, value) {
    resetFeedback()
    editor.change(value)
  }

  function environmentSummary(row) {
    return `${names.get(row.host) ?? '服务器不可用'} · ${environmentAccess(row, hosts)}`
  }

  const workflowNames = new Map(workflows.map(({ id, name }) => [id, name]))
  for (const item of snapshot.history) {
    if (!workflowNames.has(item.workflowId)) {
      workflowNames.set(item.workflowId, item.workflowName ?? '已删除的工作流')
    }
  }
  const pendingWorkflow = pending && (pending.input.workflowId ?? legacyWorkflowId)
  const searchTerm = workflowSearch.trim().toLowerCase()
  const visibleWorkflows = tab === 'workflows' ? (searchTerm
    ? workflows.filter(({ name }) => name.toLowerCase().includes(searchTerm))
    : workflows) : []
  const selectedWorkflow = visibleWorkflows.find(({ id }) => id === selectedWorkflowId) ?? visibleWorkflows[0]
  const selectedWorkflowParts = selectedWorkflow && selectedParts(selectedWorkflow)
  const latestWorkflowRun = selectedWorkflow && snapshot.history.find((run) => (run.workflowId ?? legacyWorkflowId) === selectedWorkflow.id)
  const runningWorkflowId = active && (active.workflowId ?? legacyWorkflowId)
  const visibleRuns = runFilter
    ? snapshot.history.filter((row) => row.workflowId === runFilter)
    : snapshot.history
  const runsPage =
    tab === 'runs' &&
    h(
      'div',
      { className: 'cicd-workflow-content' },
      panel(
        '工作流运行',
        h(
          'div',
          { className: 'cicd-workflow-content cicd-workflow-history' },
          h('div', { className: 'cicd-workflow-history-toolbar' },
            workflowNames.size > 0 && selectField(
              '工作流', runFilter || 'all', options([['all', '全部工作流'], ...workflowNames]),
              (id) => setRunFilter(id === 'all' ? '' : id), {},
            ),
            h('small', { role: 'status' }, `${visibleRuns.length} 条记录 · 最近 20 条内`),
          ),
          visibleRuns.length
            ? recordList(visibleRuns, (row) =>
                recordRow(
                  row.id,
                  row.workflowName ?? workflowNames.get(row.workflowId),
                  [runModeLabel[row.mode] ?? '构建并部署', new Date(row.startedAt).toLocaleString()].join(' · '),
                  button('查看详情', () => showRuns(row.workflowId, row.id), false, 'ghost'),
                  h(
                    Tag,
                    { tone: row.state === 'failed' ? 'bad' : row.state === 'succeeded' ? 'info' : 'warn' },
                    stagesState[row.state],
                  ),
                ),
              )
            : empty(
                'clock',
                '没有工作流运行记录',
                runFilter ? '可选择「全部工作流」查看其他记录。' : '运行工作流后，进度和日志会保存在这里。',
              ),
        ),
        h(IconButton, {
          name: 'refresh-cw', label: '刷新运行记录', appearance: 'ghost',
          onClick: () => setRefresh((value) => value + 1),
        }),
        'history',
      ),
    )
  const configPage =
    tab === 'config' &&
    h(
      'div',
      { className: 'cicd-workflow-content cicd-workflow-configuration' },
      h(
        'div',
        { className: 'cicd-workflow-config-grid', role: 'group', 'aria-label': '工作流阶段配置' },
        [
          ['workspace', 'folder', '使用本机目录或 GitHub 仓库。', (row) => sourceLocation(row.value)],
          [
            'build',
            'code',
            '选择构建机器和 Dockerfile。',
            (row) => `${names.get(row.value.host) ?? '机器不可用'} · ${row.value.dockerfile}`,
          ],
          [
            'image',
            'archive',
            '选择镜像留在哪台机器或推到仓库。',
            (row) => `${imageLocation(row.value, names)} · ${row.value.name}`,
          ],
          ['environment', 'monitor', '选择部署机器和访问端口。', environmentSummary],
        ].map(([kind, icon, hint, summarize]) => {
          const label = configurationLabels[kind]
          const rows = partLists[kind]
          const edit = kind === 'environment' ? openEnvironment : (id) => openPart(kind, id)
          return h(
            React.Fragment,
            { key: kind },
            panel(
              label,
              rows.length
                ? recordList(rows, (row) =>
                    recordRow(
                      row.id,
                      row.name,
                      summarize(row),
                      configurationActions(kind, row, () => edit(row.id)),
                    ),
                  )
                : h('p', { className: 'cicd-workflow-config-empty' }, hint),
              h(Button, {
                appearance: 'secondary-outline',
                size: 'small',
                icon: h(Icon, { name: 'plus', size: 16 }),
                'aria-label': `添加${label}`,
                disabled: busy,
                onClick: kind === 'environment' ? newEnvironment : () => newPart(kind),
              }, '添加'),
              icon,
            ),
          )
        }),
      ),
      panel(
        '机器管理',
        recordList([{ id: 'local', name: '本机 Docker' }, ...runners], (row) => {
          const local = row.id === 'local'
          return recordRow(
            row.id,
            row.name,
            local ? '默认机器' : row.host,
            h(
              'div',
              { className: actions },
              (local || row.verified) && button('检测 Docker', () => checkDocker(row.id), busy, 'ghost'),
              !local && configurationActions('runner', row, () => showDialog('runner', row.id)),
            ),
            local || row.verified ? dockerStatus(row.id) : h(Tag, { tone: 'warn' }, '待验证 SSH'),
          )
        }),
        button('添加 SSH 服务器', () => showDialog('runner'), busy),
        'terminal',
      ),
    )

  function renderWorkflowDetail(row, chosen) {
    const complete = Object.values(chosen).every(Boolean)
    const running = runningWorkflowId === row.id
    const edit = () => {
      workflow.select(row.id)
      showDialog('workflow')
    }
    const run = () => preflight({
      source: chosen.workspace.value,
      build: chosen.build.value,
      workspaceId: chosen.workspace.id,
      buildId: chosen.build.id,
    }, row.id)

    return h(
      'section',
      { className: 'cicd-workflow-detail', 'aria-label': '选中的发布流程' },
      h(
        'header',
        { className: 'cicd-workflow-detail-heading' },
        h(
          'div',
          { className: 'cicd-workflow-detail-title' },
          h('h3', { dir: 'auto', title: row.name }, row.name),
          h('div', { className: actions },
            !complete && h(Tag, { tone: 'warn' }, '配置缺失'),
            running && h(Tag, { tone: 'info' }, '运行中'),
            !running && pendingWorkflow === row.id &&
              h(Tag, { tone: requestState === 'running' ? 'info' : 'warn' },
                { running: '启动中', 'approval-required': '待确认', unknown: '状态待核对' }[requestState],
              ),
          ),
        ),
        complete
          ? h(Button, {
              appearance: 'primary', icon: h(Icon, { name: 'play', size: 16 }),
              disabled: busy || !!active || !!pending, onClick: run,
            }, '运行工作流')
          : button('补齐配置', hasWorkflowParts ? edit : () => chooseTab('config'), busy, 'secondary-outline'),
      ),
      workflowStepsView(chosen, names),
      h(
        Disclosure,
        { key: row.id, summary: '查看完整名称', variant: 'plain' },
        h('dl', { className: 'cicd-workflow-full-names' },
          h('dt', null, '工作流'),
          h('dd', { dir: 'auto' }, row.name),
          stages.map(({ kind, label }) => h(React.Fragment, { key: kind },
            h('dt', null, label),
            h('dd', { dir: 'auto' }, chosen[kind]?.name ?? '未配置'),
          )),
        ),
      ),
      h(
        'div',
        { className: 'cicd-workflow-detail-history' },
        h(Icon, { name: 'clock', size: 16, 'aria-hidden': true }),
        h('div', { className: 'cicd-workflow-history-meta' },
          h('span', null, '最近运行'),
          h('strong', { 'data-stage-state': latestWorkflowRun?.state },
            latestWorkflowRun ? stagesState[latestWorkflowRun.state] : '暂无记录',
          ),
          latestWorkflowRun && h('small', null, new Date(latestWorkflowRun.startedAt).toLocaleString()),
        ),
        latestWorkflowRun && button('查看最近一次', () => showRuns(row.id, latestWorkflowRun.id), false, 'link'),
      ),
      h(
        'div',
        { className: 'cicd-workflow-footer' },
        button('查看记录', () => chooseTab('runs', row.id), false, 'ghost'),
        button('编辑', edit, false, 'ghost'),
        removeButton('workflow', row),
      ),
    )
  }

  function refreshDeployments() {
    if (busy) return
    void act(async () => {
      const result = await services.query(service('deployments'), { refresh: true })
      if (!live.current) return
      setSnapshot((previous) => previous && { ...previous, deployments: result?.deployments ?? [] })
      setNotice('已刷新已部署服务')
    })
  }

  const servicesPage =
    tab === 'services' &&
    h(
      'div',
      { className: 'cicd-workflow-content' },
      panel(
        '已部署服务',
        deployments.length
          ? recordList(deployments, (row) =>
              recordRow(
                row.environmentId,
                row.environmentName,
                [
                  row.workflowName,
                  row.url || row.host,
                  `容器 ${row.container}`,
                  row.deployedAt && `部署于 ${new Date(row.deployedAt).toLocaleString()}`,
                  row.stoppedAt && `停止于 ${new Date(row.stoppedAt).toLocaleString()}`,
                ]
                  .filter(Boolean)
                  .join(' · '),
                h(
                  'div',
                  { className: actions },
                  button('查看日志', () => {
                    setContainerLogs(null)
                    setLogTail(200)
                    setDialog({ kind: 'containerLogs', deployment: row })
                  }, busy, 'ghost'),
                  row.state === 'running'
                    ? button('关闭服务', () => {
                        resetFeedback()
                        setDialog({ kind: 'stopService', deployment: row })
                      }, busy, 'ghost')
                    : row.state === 'stopped'
                      ? button('启动服务', () => startService(row), busy)
                      : null,
                ),
                h(Tag, { tone: deploymentStateTone[row.state] ?? 'warn' }, deploymentStateLabel[row.state] ?? row.state),
              ),
            )
          : empty(
              'monitor',
              '没有已部署的服务',
              '运行工作流完成部署后，会在这里显示，并可启动、关闭或查看容器日志。',
            ),
        h(IconButton, {
          name: 'refresh-cw',
          label: '刷新已部署服务',
          appearance: 'ghost',
          onClick: refreshDeployments,
        }),
        'monitor',
      ),
    )

  const workflowPage =
    tab === 'workflows' &&
    (workflows.length
      ? h(
          'section',
          { className: 'cicd-workflow-browser', 'aria-label': '工作流管理' },
          h(
            'aside',
            { className: 'cicd-workflow-list-pane', 'aria-label': '选择工作流' },
            h(
              'h2',
              null,
              '工作流 ',
              h('small', null, searchTerm ? `${visibleWorkflows.length} / ${workflows.length}` : workflows.length),
            ),
            h(SettingsInput, {
              surface: 'surface',
              type: 'search',
              'aria-label': '搜索工作流',
              placeholder: '搜索工作流',
              value: workflowSearch,
              onChange: (event) => setWorkflowSearch(event.target.value),
            }),
            visibleWorkflows.length
              ? h('ul', { className: 'cicd-workflow-list', role: 'list', 'aria-label': '工作流' },
                  visibleWorkflows.map((row) => h('li', { key: row.id },
                    h('button', {
                      type: 'button',
                      className: 'cicd-workflow-choice',
                      'aria-current': row.id === selectedWorkflow.id ? 'true' : undefined,
                      onClick: () => setSelectedWorkflowId(row.id),
                    },
                      h(Icon, { name: 'git-branch', size: 16, 'aria-hidden': true }),
                      h('span', { dir: 'auto', title: row.name }, row.name),
                      h(Icon, { name: 'chevron-right', size: 16, 'aria-hidden': true }),
                    ),
                  )),
                )
              : h('div', { className: 'cicd-workflow-content' },
                  h('p', { className: muted, role: 'status' }, '没有匹配的工作流'),
                  button('清除筛选', () => setWorkflowSearch(''), false, 'ghost'),
                ),
          ),
          selectedWorkflow && renderWorkflowDetail(selectedWorkflow, selectedWorkflowParts),
        )
      : h(
          'div',
          { className: 'cicd-workflow-panel' },
          empty(
            'git-branch',
            '还没有工作流',
            hasWorkflowParts
              ? '从已保存的配置中选择代码来源、构建方式、镜像存储和部署环境。'
              : '先为获取代码、构建镜像、存放镜像和部署各保存一份配置。',
            !hasWorkflowParts && button('配置环境', () => chooseTab('config')),
          ),
        )
  )

  let dialogBody
  let dialogTitle
  switch (dialog?.kind) {
    case 'workspace':
    case 'build':
    case 'image':
      dialogTitle = `${storedPart ? '编辑' : '添加'}${partLabels[activePart]}`
      if (partDraft)
        dialogBody = h(ConfigurationForm, {
          kind: activePart,
          draft: partDraft,
          update: (value) => updateDraft(partEditor, value),
          chooseMachine: (value) =>
            changeMachine(partEditor, { ...partDraft, value }, configurationHost(activePart, value)),
          targets,
          errors: formErrors,
          prefix,
          busy,
          checkDocker,
          checkBuild: () =>
            preflight({ source: workspaceForCheck.value, build: partValue('build', partDraft).value }),
          workspaces,
          workspaceId: workspaceForCheck?.id,
          chooseWorkspace: (id) => {
            resetFeedback()
            setBuildWorkspace(id)
          },
          dockerStatus: dockerStatus(configurationHost(activePart, partDraft.value)),
          save: () => savePart(activePart, partDraft),
          cancel: closeDialog,
        })
      break
    case 'environment':
      dialogTitle = environments.some(({ id }) => id === environment.id) ? '编辑部署配置' : '添加部署配置'
      if (env)
        dialogBody = h(EnvironmentForm, {
          draft: env,
          update: (value) => updateDraft(environment, value),
          targets,
          names,
          hosts,
          errors: formErrors,
          prefix,
          busy,
          save: saveEnvironment,
          check: checkDocker,
          chooseMachine: (host) => changeMachine(environment, { ...env, host }, host),
          dockerStatus: dockerStatus(env.host),
          cancel: closeDialog,
        })
      break
    case 'runner':
      dialogTitle = dialog.id ? '编辑 SSH 服务器' : '添加 SSH 服务器'
      dialogBody = h(Legacy, {
        key: dialog.id ?? 'new-runner',
        connectionEditor: {
          id: dialog.id,
          close: closeDialog,
          saved: () => {
            const id = dialog.id
            if (id)
              setDockerChecks((previous) => {
                const next = { ...previous }
                delete next[id]
                return next
              })
            setDialog(null)
            setNotice('服务器配置已保存')
            setRefresh((value) => value + 1)
          },
        },
      })
      break
    case 'workflow':
      dialogTitle = storedWorkflow ? '编辑工作流' : '新建工作流'
      if (workflowDraft)
        dialogBody = h(
          React.Fragment,
          null,
          textField(
            '工作流名称',
            workflowDraft.name,
            (name) => updateDraft(workflow, { ...workflowDraft, name }),
            { error: formErrors.workflowName, maxLength: 100, placeholder: '例如 测试环境发布' },
          ),
          h(
            'div',
            { className: fields },
            Object.entries(partLists).map(([kind, rows]) =>
              selectField(
                configurationLabels[kind],
                workflowDraft[kind],
                options(rows.map(({ id, name }) => [id, name])),
                (value) => updateDraft(workflow, { ...workflowDraft, [kind]: value }),
                { error: formErrors[kind], disabled: busy },
              ),
            ),
          ),
          !hasWorkflowParts &&
            h('p', { className: muted }, '请先到「配置环境管理」添加缺少的配置。'),
          h(
            'div',
            { className: 'cicd-workflow-footer' },
            button('取消', closeDialog, busy, 'ghost'),
            button(
              '保存工作流',
              saveWorkflow,
              busy || saved || !hasWorkflowParts,
              'primary',
            ),
          ),
        )
      break
    case 'containerLogs':
      dialogTitle = `容器日志 · ${dialog.deployment.environmentName}`
      dialogBody = h(
        'div',
        { className: 'cicd-workflow-content' },
        h(
          'div',
          { className: actions },
          selectField(
            '日志行数',
            String(logTail),
            options([['200', '最近 200 行'], ['500', '最近 500 行'], ['1000', '最近 1000 行']]),
            (value) => {
              setContainerLogs(null)
              setLogTail(Number(value))
            },
            {},
          ),
          button('刷新', () => setLogRefresh((value) => value + 1), !!containerLogs?.loading, 'ghost'),
        ),
        h(
          'p',
          { className: muted },
          `容器 ${dialog.deployment.container} · ${deploymentStateLabel[dialog.deployment.state] ?? dialog.deployment.state}`,
        ),
        containerLogs?.loading
          ? h('p', { role: 'status' }, '正在读取容器日志…')
          : containerLogs?.error
            ? h('p', { role: 'alert', className: 'cicd-workflow-error' }, containerLogs.error)
            : h(
                'pre',
                { className: 'cicd-workflow-container-logs', tabIndex: 0, 'aria-label': '容器日志', role: 'log' },
                containerLogs?.logs || '暂无日志输出',
              ),
      )
      break
    case 'runs':
      dialogTitle = `运行详情 · ${workflowNames.get(dialog.id) ?? '工作流'}`
      dialogBody = h(RunResult, {
        key: selectedRunId ?? dialog.id,
        run: runDetail?.id === selectedRunId ? runDetail?.run : null,
        missing: !!runDetail && runDetail.id === selectedRunId && !runDetail.run,
        selected: !!selectedRunId,
        requestState: !dialog.runId && pendingWorkflow === dialog.id ? requestState : undefined,
        deployment:
          runDetail?.id === selectedRunId && runDetail?.run?.environmentId
            ? deployments.find((row) => row.environmentId === runDetail.run.environmentId)
            : undefined,
        retry: () => setPending({ ...pending }),
        stop: (runId) => void act(() => persist('cancel', { runId }, '已请求停止')),
        busy,
      })
      break
  }

  const feedback = h(
    React.Fragment,
    null,
    error && h('p', { role: 'alert', className: 'cicd-workflow-error' }, error),
    notice && h('p', { role: 'status', className: 'cicd-workflow-notice' }, notice),
  )
  return h(
    'main',
    { className: 'cicd-workflow' },
    h(
      'div',
      { className: 'cicd-workflow-page-heading' },
      h(
        'div',
        { className: 'cicd-workflow-page-title' },
        h('span', { className: 'cicd-workflow-page-icon', 'aria-hidden': true }, h(Icon, { name: 'git-branch', size: 20 })),
        h('div', null,
          h('h1', null, '发布工作台'),
          h('p', { className: muted }, '从代码到 Docker 部署，统一管理发布流程。'),
        ),
      ),
      tab === 'workflows' &&
        h(Button, { appearance: workflows.length ? 'secondary-outline' : 'primary', icon: h(Icon, { name: 'plus', size: 16 }), onClick: newWorkflow }, '新建工作流'),
    ),
    !dialog && feedback,
    h(Tabs, {
      layout: 'separated',
      activeKey: tab,
      onChange: chooseTab,
      items: [
        { key: 'workflows', label: '工作流管理', children: workflowPage, destroyOnHidden: true },
        { key: 'services', label: '我的服务', children: servicesPage, destroyOnHidden: true },
        { key: 'runs', label: '运行记录', children: runsPage, destroyOnHidden: true },
        { key: 'config', label: '配置环境管理', children: configPage, destroyOnHidden: true },
        {
          key: 'platforms',
          label: '平台接入',
          children: h(PlatformAccess, { services, active: tab === 'platforms' }),
        },
      ],
    }),
    h(
      Dialog,
      {
        title: dialogTitle,
        open: !!dialog && dialog.kind !== 'remove' && dialog.kind !== 'stopService',
        className: 'cicd-workflow-dialog',
        width: dialog?.kind === 'runs' || dialog?.kind === 'runner' || dialog?.kind === 'containerLogs' ? 720 : 640,
        size: dialog?.kind === 'runs' || dialog?.kind === 'runner' || dialog?.kind === 'containerLogs' ? 'lg' : 'md',
        footer: null,
        onCancel: closeDialog,
        closable: !busy,
        keyboard: !busy,
        mask: { closable: false },
        destroyOnHidden: true,
      },
      h('div', { className: 'cicd-workflow-form' }, feedback, dialogBody),
    ),
    dialog?.kind === 'remove' &&
      h(
        ConfirmDialog,
        {
          open: true,
          title: `删除${removalLabels[dialog.target.kind]}`,
          destructive: true,
          confirmOnEnter: false,
          busy,
          confirmLabel: '删除',
          cancelLabel: '取消',
          confirmDisabled: !dialog.target.references || dialog.target.references.length > 0 || !!error,
          onCancel: closeDialog,
          onConfirm: () => confirmRemoval(dialog.target),
        },
        h(
          'div',
          { className: 'cicd-workflow-content' },
          h('p', null, `「${dialog.target.name}」`),
          feedback,
          !dialog.target.references && !error && h('p', { role: 'status' }, '正在检查引用…'),
          !!dialog.target.references?.length &&
            h(
              React.Fragment,
              null,
              h('p', null, '请先解除以下绑定，或等运行结束，再删除：'),
              h(
                'ul',
                null,
                dialog.target.references.map((reference, index) =>
                  h('li', { key: `${index}:${reference}` }, reference),
                ),
              ),
            ),
          dialog.target.references?.length === 0 &&
            h('p', null, '此操作仅删除本地记录。已部署的容器会继续运行。'),
        ),
      ),
    dialog?.kind === 'stopService' &&
      h(
        ConfirmDialog,
        {
          open: true,
          title: '关闭服务',
          destructive: true,
          confirmOnEnter: false,
          busy,
          confirmLabel: '关闭服务',
          cancelLabel: '取消',
          onCancel: closeDialog,
          onConfirm: () => stopService(dialog.deployment),
        },
        h(
          'div',
          { className: 'cicd-workflow-content' },
          feedback,
          h('p', null, `环境「${dialog.deployment.environmentName}」· 工作流「${dialog.deployment.workflowName}」`),
          dialog.deployment.url && h('p', null, dialog.deployment.url),
          h(
            'p',
            null,
            `将停止容器 ${dialog.deployment.container}（docker stop）。容器与镜像会保留，之后可在「已部署服务」中重新启动服务。`,
          ),
        ),
      ),
  )
}

export function apply(ctx, config) {
  try {
  let original
  applyLegacy(
    {
      profile: ctx.profile,
      locale: ctx.locale,
      homeEntries: {
        register(entry) {
          original = entry
        },
      },
    },
    config,
  )
  ctx.homeEntries.register({
    ...original,
    placement: 'primary',
    icon: original.icon ?? 'plugin',
    titleKey: original.titleKey ?? 'CI/CD',
    order: original.order ?? 40,
    component: () =>
      h(WorkflowPage, {
        services: ctx.profile.services,
        binding: config.binding ?? config.clientId ?? 'cicd',
        Legacy: original.component,
      }),
  })
  } catch (error) {
    console.error('[cicd-plugin] apply failed', error)
    throw error
  }
}
