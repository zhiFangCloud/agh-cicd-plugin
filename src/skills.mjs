const skills = [
  {
    name: 'cicd-pipeline-overview',
    description: '查询 CI/CD 流水线、运行记录、部署服务与 Runner 机器配置。',
    body: [
      'CI/CD 使用「流水线」模型：流水线包含若干阶段，阶段内是节点（DAG，可通过 dependsOn 指定依赖）；平台不读取仓库里的流水线文件。',
      '查询已保存流水线（阶段、节点数量、最近运行）用 cicd_pipeline_list；读取完整定义用 cicd_pipeline_get（按 pipelineId 或精确名称）。',
      '查看运行状态、各节点状态与输出用 cicd_run_status（省略 runId 查最近一次）；等待运行结束用 cicd_run_wait（单次最多 90 秒，仍在跑或等待审批时 settled=false，需要继续调用或提示用户处理审批）；查看节点日志用 cicd_run_logs。',
      '查看已部署服务用 cicd_deployment_list（refresh=true 会实时探测容器状态）；查看部署版本历史用 cicd_deployment_history；只读健康检查用 cicd_deployment_health。',
      '查看 Runner 机器用 cicd_runner_list。',
      '只根据工具返回的真实数据回答；找不到流水线或运行时如实说明。',
    ].join('\n'),
  },
  {
    name: 'cicd-pipeline-author',
    description: '创建、校验、修改或删除 CI/CD 流水线定义（阶段与节点编排）。',
    body: [
      '流水线结构：{ id?, revision?, name, description?, source:{ kind:"none"|"local"|"github", directory?, repository?, ref? }, variables:[{name,value,secret}], maxParallelNodes, stages:[{name,nodes:[node]}] }。',
      '节点字段：{ id, name, type, params, dependsOn?:[节点id], when?, timeoutSeconds?, retry:{maxAttempts,intervalSeconds}, continueOnError? }。节点 name 全局唯一；id 可省略由服务端生成。可先用 cicd_pipeline_get 参考现有流水线结构。',
      '阶段语义：阶段内节点默认按列表顺序依次执行（后一节点依赖前一节点）；下一阶段首个节点默认依赖上一阶段的全部节点；节点填写 dependsOn（节点 id 数组）时覆盖默认依赖。',
      '节点类型（params 按类型填写）：',
      '- type "script"：在 AGH 服务所在机器直接执行命令。params: { shell: "auto"|"cmd"|"powershell"|"bash", script, cwd? }。',
      '- type "docker"：连接本机 Docker Desktop，必须在 params.projectDir 填写项目目录（Docker 命令与构建上下文以此目录为工作目录）。params.mode 为 "commands" 时执行 commands 中的 docker 命令；为 "build" 时按 context/dockerfile/imageName/tag 构建镜像并输出 outputs.image；为 "push" 时把 sourceImage（留空取上游镜像）打标并推送到 targetImage。',
      '- type "runner"：通过 SSH 在指定 Runner 主机直接执行 shell 脚本，不上传本地工作区。params: { runnerId, script, workdir? }，workdir 可为相对 Runner 工作目录的子目录或 Linux 绝对路径，留空使用 Runner 配置的工作目录。',
      '- type "deploy"：直接在本节点配置目标机器与端口部署容器。params: { host: "local"|runnerId, bind?, port?, containerPort?, image?, name?, url?, healthPath? }，image 留空时使用上游节点输出的镜像。',
      '- type "http"：发起 HTTP 请求。params: { method: "GET"|"POST"|"PUT"|"PATCH"|"DELETE"|"HEAD", url, headers?, body? }，headers 为每行 "Key: Value" 的文本；2xx 视为成功，输出 outputs.status 与 outputs.body。',
      '- type "feishu"：发送飞书群自定义机器人消息。params: { webhook, msgType: "text"|"post", title?, message, signSecret? }，飞书返回 code/StatusCode 非 0 时节点失败；输出 outputs.ok 与 outputs.status。',
      '- type "approval"：人工审批门禁。params: { message, timeoutSeconds, timeoutAction: "reject"|"cancel" }，timeoutSeconds=0 表示不超时。',
      '变量与表达式：脚本/参数中可用 ${{ vars.变量名 }} 引用流水线变量或触发时传入的变量；可用 ${{ needs.节点名.outputs.image }}、${{ needs.节点名.outputs.stdout }}、${{ needs.节点名.outputs.body }} 引用上游节点输出。节点 when 支持 == != > < >= <= && || ! 与括号，例如 vars.env == \'prod\'。secret 变量会在日志中脱敏。',
      '保存前先调用 cicd_pipeline_validate 检查草稿；新建调用 cicd_pipeline_save 且不带 id；修改必须先 cicd_pipeline_get 取最新 id 与 revision 再整体保存。删除用 cicd_pipeline_delete。',
      '保存/删除失败时按错误提示修正并重新校验；不要编造成功。',
    ].join('\n'),
  },
  {
    name: 'cicd-pipeline-run',
    description: '手动触发流水线、审批门禁、取消运行，以及部署服务的启停与回滚。',
    body: [
      '手动触发运行用 cicd_pipeline_run（按 pipelineId 或精确名称，可传 variables 覆盖变量值）；目标不明确时先向用户确认。',
      '启动后使用返回的 runId 调用 cicd_run_wait 等待终态；若状态为 waiting_approval，调用 cicd_run_status 找到待审批项，经 cicd_run_approve 批准或拒绝（只有一个待审批项时 approvalId 可省略）。',
      '需要中止运行用 cicd_run_cancel（传同一个 runId），结束后用 cicd_run_wait 确认最终状态；取消不会关闭已经部署成功的服务。',
      '部署服务管理：查看列表用 cicd_deployment_list；关闭服务用 cicd_deployment_stop；重新启动用 cicd_deployment_start；回滚前先用 cicd_deployment_history 取得精确 deploymentId，再调用 cicd_deployment_rollback（只切换镜像，不恢复旧配置）；健康检查用 cicd_deployment_health。',
      '失败时读取 cicd_run_logs 定位失败节点并向用户说明；未确认结果前不要声称成功。修改 Runner 凭据等基础配置请引导用户在 CI/CD 页面操作。',
    ].join('\n'),
  },
]

export function registerSkills(skillsApi) {
  for (const skill of skills) skillsApi.register(skill)
}
