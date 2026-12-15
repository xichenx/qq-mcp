import { randomUUID } from 'node:crypto'
import { compose, type QQModule } from './modules.js'
import { draft, previewPost } from '../../modules/qzone/post.js'

export const postPreview: QQModule = {
  name: 'qzone.preview',
  register(server) {
    server.registerTool('qzone_post_preview', {
      description: '仅生成 QQ 空间文字说说预览。用户明确选择可见范围后传入 visibility。不会登录、上传或发布。返回本次调用的随机回执。',
      inputSchema: draft,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async input => {
      const receipt = randomUUID()
      const data = { ...previewPost(input), receipt, published: false }
      console.error(JSON.stringify({ event: 'qzone_post_preview', receipt, time: new Date().toISOString() }))
      return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
    })
  }
}
export const createPreviewServer = () => compose([postPreview])
