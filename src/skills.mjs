const skills = [
  {
    name: 'cicd-workflow-status',
    description: '查询 CI/CD 工作流、配置、运行状态、平台配额与诊断信息。',
    body: [
      'CI/CD 当前使用「工作流」模型；旧版项目相关工具已下线，不要查找旧版项目，也不要向用户描述旧版项目列表。',
      '查询已保存工作流及最近运行用 cicd_workflow_list；查询项目、构建、镜像存储、部署环境配置及当前 revision、SSH Runner 与平台连接状态用 cicd_workflow_config_list。',
      '查询 DevOps 平台配额用 cicd_workflow_quota；检查本机 Docker 用 cicd_workflow_docker；保存或运行前检查代码来源与 Dockerfile、构建目录用 cicd_workflow_preflight。',
      '查看运行状态、阶段与日志用 cicd_workflow_logs，并沿用返回的同一个 runId。',
      '查看已部署服务列表（各部署环境当前容器、运行状态 running/stopped/missing、访问地址）用 cicd_workflow_deployments；读取容器内部输出日志（docker logs）用 cicd_workflow_container_logs（按部署环境名称或 environmentId，可传 tail 行数与 since）。',
      'cicd_workflow_cancel 只取消进行中的运行；运行已结束的服务需要关闭时用 cicd_workflow_service_stop，重新启动已关闭容器用 cicd_workflow_service_start。',
      '只根据工具返回的真实状态、阶段、提交、镜像和访问地址回答；找不到工作流或运行记录时明确说明。',
    ].join('\n'),
  },
  {
    name: 'cicd-workflow-configure',
    description: '按类型创建、修改和删除 CI/CD 的项目、构建、镜像存储、部署配置与工作流。',
    body: [
      'CI/CD 配置按类型独立管理：项目配置用 cicd_workflow_workspace_save，构建配置用 cicd_workflow_build_save，镜像存储配置用 cicd_workflow_image_save，部署配置用 cicd_workflow_environment_save，工作流用 cicd_workflow_save。',
      '每次创建或修改前先调用 cicd_workflow_config_list 取得当前 revision 与已有配置的 ID/名称；写操作必须传入该 revision，不要自行编造。',
      '更新已有配置时传入 id，未提供的字段保留已保存值；新建时不传 id。host 可填 local 或 SSH Runner 的名称/ID。',
      '删除配置或工作流（cicd_workflow_delete、cicd_workflow_workspace_delete、cicd_workflow_build_delete、cicd_workflow_image_delete、cicd_workflow_environment_delete）时只需提供目标（name 或 id），不要自行捏造或代填确认名称：工具会在人工批准后弹出名称输入确认卡片，由用户手动输入与当前名称完全一致的文字（60 秒内有效）。删除每次都需要人工单独确认，即使完全访问会话也不会自动通过；若返回引用阻塞、名称不匹配或超时取消，如实说明未删除，先解除引用或请用户重新发起。',
      '保存或删除失败时根据错误提示刷新配置或修正字段，不要编造成功。',
      'SSH Runner 与 DevOps 平台凭据的添加、编辑只在 CI/CD 页面操作；对话中只能只读查询 Runner 列表与平台配额。',
    ].join('\n'),
  },
  {
    name: 'cicd-workflow-deploy',
    description: '按已保存的 CI/CD 工作流执行构建、部署、停止并跟踪结果。',
    body: [
      '用户要求运行、构建或部署工作流时，先调用 cicd_workflow_list 按精确名称或 workflowId 查询目标。目标有歧义时先向用户确认。',
      '完整构建并部署使用返回的 runInput 调用 cicd_workflow_run；只构建镜像调用 cicd_image_build；部署已有镜像时必须让用户明确提供 imageRef，再调用 cicd_image_deploy。',
      '这些操作会改变构建或部署状态，必须保留宿主审批流程，不要声称已执行成功，直到工具返回启动结果。',
      '启动后使用返回的同一个 runId 调用 cicd_workflow_logs，等待最终状态；汇报时优先使用工具返回的 source、commit、image、containerName、containerId、url 和 recovery 字段。',
      '需要取消正在进行的构建/部署流程时调用 cicd_workflow_cancel（传同一个 runId），结束后用 cicd_workflow_logs 确认最终状态；该工具不会停止已经部署成功的容器。',
      '已部署服务使用独立启停：先调用 cicd_workflow_deployments 确认目标部署环境与当前状态。关闭服务用 cicd_workflow_service_stop（docker stop，保留容器与镜像，可再次启动；每次调用都需要人工单独确认，即使完全访问会话也不会自动通过，不要谎称已关闭）；重新启动已关闭的服务用 cicd_workflow_service_start（普通写操作，标准权限逐次审批、完全访问自动通过）。需要排查服务输出时用 cicd_workflow_container_logs 读取容器日志。',
      '部署容器状态为 missing（容器不存在）时无法启动或读取日志，应说明需要重新运行工作流部署。',
      '审批被拒绝、取消、目标变化或结果不明时停止后续操作并如实说明。',
      '删除或编辑工作流使用配置管理技能；修改凭据与编辑 Runner 请通过 CI/CD 页面完成。',
    ].join('\n'),
  },
]

export function registerSkills(skillsApi) {
  for (const skill of skills) skillsApi.register(skill)
}
