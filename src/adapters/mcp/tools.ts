import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { compose } from './modules.js'
import { profiles } from '../../core/profiles.js'
import { expose, mcpConfirmation } from './registry.js'
import { localRegistry } from '../../modules/qzone/local.js'
import { approvalClient } from '../web/approval-service.js'
import { registerPostReview } from './post-review.js'
import type { LocalOptions } from '../../modules/qzone/local.js'

export function createServer({ scheduled = false } = {}) {
  return compose([{ name: 'qzone', register: server => registerQzone(server, scheduled) }])
}

export function registerQzone(server: McpServer, scheduled: boolean, privateHost = false, accounts = profiles(), postsOnly = false) {
  const inline = privateHost && !scheduled && process.env.QZONE_CHATGPT_UI === '1'
  const backup = privateHost && !scheduled ? approvalClient() : undefined
  const postApproval: LocalOptions['postApproval'] = inline ? async task => {
    const result = backup ? await backup(task) : { status: 'confirmation_required' }
    if (!result) return
    if (['approval_conflict', 'busy'].includes(result.status)) return result
    return { ...result, status: 'confirmation_required', message: '请优先调用 qzone_post_review，在聊天内卡片核对并选择可见范围，点击确认后仅发布一次。只有卡片不能显示时，才使用 approvalUrl 备用确认页。不要自行调用卡片提交工具。' }
  } : backup
  expose(server, localRegistry({ accounts, scheduled, privateHost, postsOnly, confirmation: mcpConfirmation(server),
    postApproval }))
  if (inline) registerPostReview(server, accounts)
}
