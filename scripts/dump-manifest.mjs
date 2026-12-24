// 开发脚本：根据服务/工具契约重新生成 package.json 与客户端清单中的清单字段。
// 用法：node scripts/dump-manifest.mjs
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  PIPELINE_RUNTIME_ID,
  PIPELINE_SERVICES,
  PIPELINE_SERVICE_NAMES,
  PIPELINE_TOOL_NAMES,
} from '../src/pipeline-contract.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const metadata = {
  displayName: 'CI/CD',
  summary: 'Pipeline orchestration for AGH: visually compose stages and nodes, run from the page or Agent chat, and follow live node status graphs and logs.',
  description:
    'Design pipelines on the page with stages and nodes, then run them from the page or Agent chat. Node capabilities: commands on the AGH host, local Docker Desktop build/push/commands, SSH Runner commands, inline container deploy, HTTP requests, Feishu bot messages and manual approval. Runs show a live node status graph, per-node logs, retries, conditions, approval and cancellation.',
  locales: {
    'zh-CN': {
      displayName: 'CI/CD',
      summary: '以流水线为主体的 CI/CD 编排：在页面可视化编排阶段与节点，支持服务内命令、本机 Docker、Runner 命令、部署容器、发起 HTTP 请求、飞书机器人消息与人工审批，并在运行状态图中实时查看节点状态与日志。',
      description:
        '在页面中可视化编排流水线：阶段内节点按顺序执行并可通过依赖编排，节点类型包括服务内命令、本机 Docker、Runner 命令、部署容器、发起 HTTP 请求、飞书机器人消息与人工审批。支持流水线变量与手动触发参数、节点运行状态图与实时日志、失败重试与超时、条件执行与审批门禁。',
    },
  },
}

const packagePath = join(root, 'package.json')
const pkg = JSON.parse(await readFile(packagePath, 'utf8'))
pkg.agnes.metadata = metadata
const plugin = pkg.agnes.plugins[0]
plugin.capabilities.tools = { prefix: 'cicd_', names: PIPELINE_TOOL_NAMES }
plugin.capabilities.services = PIPELINE_SERVICES
plugin.capabilities.managedServices = [
  {
    id: PIPELINE_RUNTIME_ID,
    scope: 'profile',
    artifact: { kind: 'in-process' },
    healthPath: '/health',
    listeners: [],
    startupTimeoutMs: 10000,
    shutdownTimeoutMs: 5000,
    apiVersion: '1.0.0',
    requires: [],
  },
]
plugin.metadata = metadata
await writeFile(packagePath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')

const clientPath = join(root, 'src/client/agnes.client.json')
const client = JSON.parse(await readFile(clientPath, 'utf8'))
client.client.services = PIPELINE_SERVICE_NAMES
await writeFile(clientPath, `${JSON.stringify(client, null, 2)}\n`, 'utf8')

console.log(
  `manifest updated: ${PIPELINE_SERVICE_NAMES.length} services, ${PIPELINE_TOOL_NAMES.length} tools, version ${pkg.version}`,
)
