export function sourceFieldErrors(source, absolutePath) {
  const errors = {}
  if (source.kind === 'github') {
    const { repository, ref } = source
    if (!repository) errors.repository = '请填写 GitHub 仓库地址'
    else if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/u.test(repository))
      errors.repository = '请输入 GitHub 仓库的 HTTPS 地址'
    if (!ref) errors.ref = '请填写分支或标签，例如 main'
    else if (!/^[\w][\w./-]{0,127}$/u.test(ref)) errors.ref = '请输入有效的分支或标签'
  } else if (!source.directory) {
    errors.directory = '请填写包含项目代码的目录'
  } else if (!absolutePath(source.directory)) {
    errors.directory = '请输入项目目录的完整路径'
  }
  return errors
}

export function buildFieldErrors(build) {
  const errors = {}
  for (const [key, label] of [
    ['dockerfile', 'Dockerfile 路径'],
    ['context', '构建目录'],
  ]) {
    const value = build[key]
    if (!value) errors[key] = `请填写${label}`
    else if (!/^[\w.][\w. /-]*$/u.test(value) || value.split('/').includes('..'))
      errors[key] = `${label}必须是相对于源码目录的路径`
  }
  return errors
}

export function sourceBuildFieldErrors(source, build, absolutePath) {
  return { ...sourceFieldErrors(source, absolutePath), ...buildFieldErrors(build) }
}

export const imageStorageHost = (image) => (image.kind === 'server' ? image.host : 'local')

export function imageReferenceError(ref, storage) {
  if (!ref) return '请填写已有镜像的名称和标签，或镜像 ID'
  const imageId = /^sha256:[a-f0-9]{64}$/u
  const imageName = /^(?:[a-z0-9][a-z0-9.-]*(?::[1-9]\d{0,4})?\/)?(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*\/)*[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[\w][\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/u
  if (ref.length > 512 || (!imageId.test(ref) && !imageName.test(ref))) return '请输入有效的 Docker 镜像引用'
  if (storage.kind === 'registry' && !ref.startsWith(`${storage.registry}/`))
    return '请输入此工作流已配置镜像仓库中的完整镜像地址'
  return ''
}

export function imageFieldErrors(image) {
  const errors = {}
  if (!image.name) errors.imageName = '请填写镜像名称'
  else if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u.test(image.name))
    errors.imageName = '请输入有效的小写镜像名称，例如 web-app'
  if (image.kind === 'registry') {
    const registry = image.registry ?? ''
    const host = registry.split('/')[0]
    if (!registry) errors.registry = '请填写镜像仓库，例如 ghcr.io/example-org'
    else if (
      !/^[a-z0-9.-]+(?::[1-9]\d{0,4})?(?:\/[a-z0-9][a-z0-9._-]*)*$/u.test(registry) ||
      !(host === 'localhost' || host.includes('.') || host.includes(':'))
    )
      errors.registry = '镜像仓库必须包含主机地址，例如 ghcr.io/example-org'
  }
  if (image.kind === 'server' && !image.host) errors.imageHost = '请选择存放镜像的服务器'
  return errors
}

export function workflowFieldErrors(workflow, absolutePath) {
  const errors = {
    ...sourceBuildFieldErrors(workflow.source, workflow.build, absolutePath),
    ...imageFieldErrors(workflow.image),
  }
  if (!workflow.name.trim()) errors.name = '请输入配置名称'
  return errors
}

export function environmentFieldErrors(environment) {
  const errors = {}
  if (!environment.name.trim()) errors.environmentName = '请填写环境名称'
  for (const [key, label] of [
    ['port', '对外端口'],
    ['containerPort', '容器端口'],
  ]) {
    const number = Number(environment[key])
    if (!environment[key]) errors[key] = `请填写${label}`
    else if (!Number.isInteger(number) || number < 1 || number > 65535)
      errors[key] = `${label}必须是 1–65535 之间的整数`
  }
  if (environment.url) {
    const url = URL.parse(environment.url)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      errors.url = '请输入有效的 HTTP 或 HTTPS 地址'
  }
  if (environment.healthPath && !/^\/(?!\/)[\w./~%?&=+-]*$/u.test(environment.healthPath))
    errors.healthPath = '请输入以 / 开头的路径，例如 /health'
  return errors
}
