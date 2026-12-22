import { main as legacy } from './src/generated/cicd-backend.mjs'
import { registerWorkflow } from './src/workflow.mjs'
import { registerWorkflowTools } from './src/workflow-tools.mjs'

export const main = {
  ...legacy,
  apply(ctx) {
    legacy.apply(ctx)
    registerWorkflowTools(ctx.tools, registerWorkflow(ctx))
  },
}
