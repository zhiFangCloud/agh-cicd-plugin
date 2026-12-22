const skills = [
  {
    name: 'cicd-project-status',
    description: '查询 CI/CD 项目、构建部署运行状态、阶段进度和日志。',
    body: [
      '用户询问项目、构建或部署进展时，先确认项目名或项目 ID；缺少目标时调用 cicd_project_list 列出项目并请用户选择，不要猜测。',
      '查询项目后，可用 cicd_run_status 获取指定 runId 的状态；需要阶段详情或失败原因时调用 cicd_run_logs。',
      '对仍在运行的任务，用 cicd_run_wait 等待终态，再用 cicd_run_status 或 cicd_run_logs 核对结果。',
      '只根据工具返回的真实状态、阶段、提交、镜像和访问地址回答；找不到项目或运行记录时明确说明。',
    ].join('\n'),
  },
  {
    name: 'cicd-workflow-deploy',
    description: '按已保存的 CI/CD 工作流执行构建、部署并跟踪结果。',
    body: [
      '用户要求运行、构建或部署工作流时，先调用 cicd_workflow_list 按精确名称或 workflowId 查询目标。目标有歧义时先向用户确认。',
      '完整构建并部署使用返回的 runInput 调用 cicd_workflow_run；只构建镜像调用 cicd_image_build；部署已有镜像时必须让用户明确提供 imageRef，再调用 cicd_image_deploy。',
      '这些操作会改变构建或部署状态，必须保留宿主审批流程，不要声称已执行成功，直到工具返回启动结果。',
      '启动后使用返回的同一个 runId 调用 cicd_workflow_logs，等待最终状态；汇报时优先使用工具返回的 source、commit、image、containerName、containerId、url 和 recovery 字段。',
      '审批被拒绝、取消、目标变化或结果不明时停止后续操作并如实说明。',
    ].join('\n'),
  },
  {
    name: 'cicd-project-run',
    description: '在本地 Docker、SSH Runner 或 DevOps 平台构建并部署项目。',
    body: [
      '用户要求构建并部署项目时，先调用 cicd_project_list 确认 projectId 和可用目标；缺少项目或平台时向用户询问，不要自行选择生产目标。',
      '准备运行前确认 platform（local、runner 或 cloud）；需要 Runner 时确认 runnerId，需要副本数或是否包含未提交修改时向用户确认。',
      '调用 cicd_project_run 发起运行。该操作会改变远端或本地部署状态，必须经过宿主审批；只有工具返回 runId 后才能说已启动。',
      '启动后用 cicd_run_wait 等待终态，并用 cicd_run_status 或 cicd_run_logs 核对阶段、提交、镜像、容器和访问地址。失败时报告实际错误和恢复结果，不要编造部署成功。',
      '删除项目、修改凭据和编辑 Runner 不属于普通会话操作；应告知用户通过 CI/CD 页面完成。',
    ].join('\n'),
  },
]

export function registerSkills(skillsApi) {
  for (const skill of skills) skillsApi.register(skill)
}
