import { defineAgnesPlugin } from '@agnes/plugin-runtime'
import { registerPlugin } from './src/plugin.mjs'
import { registerPipelineTools } from './src/pipeline-tools.mjs'
import { registerSkills } from './src/skills.mjs'

export const main = defineAgnesPlugin({
  apply(ctx) {
    const pluginApi = registerPlugin(ctx)
    registerPipelineTools(ctx.tools, pluginApi)
    registerSkills(ctx.skills)
  },
})
