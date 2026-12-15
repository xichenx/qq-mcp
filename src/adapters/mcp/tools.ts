import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { compose } from './modules.js'
import { profiles } from '../../core/profiles.js'
import { expose, mcpConfirmation } from './registry.js'
import { localRegistry } from '../../modules/qzone/local.js'
import { approvalClient } from '../web/approval-service.js'

export function createServer({ scheduled = false } = {}) {
  return compose([{ name: 'qzone', register: server => registerQzone(server, scheduled) }])
}

export function registerQzone(server: McpServer, scheduled: boolean, privateHost = false, accounts = profiles(), postsOnly = false) {
  expose(server, localRegistry({ accounts, scheduled, privateHost, postsOnly, confirmation: mcpConfirmation(server),
    postApproval: privateHost && !scheduled ? approvalClient() : undefined }))
}
