import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import { oauthConfig, protectedApp } from './oauth.js'
import { compose, type QQModule } from './modules.js'
import { postPreview } from './preview-module.js'
import { draft, previewPost } from './post.js'
import { takePostConsent } from './consent.js'
import { publish } from './publish.js'
import { withSession } from './qzone.js'
import { mobileApproval } from './mobile.js'
import { wrap } from './tools.js'

const preview = 'qzone.preview'
const write = 'qzone.publish'

// Stateless HTTP cannot start an interactive MCP elicitation. Only an operator
// can grant the exact account + text + visibility + taskId, once.
function ownerTools(account: string, enabled: boolean, send: typeof publish, mobile?: ReturnType<typeof mobileApproval>): QQModule {
  let busy = false
  async function exclusive(run: () => ReturnType<typeof publish>) {
    if (busy) return { status: 'busy' }
    busy = true
    try { return await run() } finally { busy = false }
  }
  return { name: 'qzone.owner', register(server) {
    server.registerTool('qzone_status', {
      description: '检查绑定账号的登录状态和发布开关。',
      inputSchema: {}, annotations: { readOnlyHint: true }
    }, wrap(async () => exclusive(() => withSession(async ({ id }) => ({
      status: id === account ? 'ready' : 'account_mismatch', publishEnabled: enabled
    })))))
    server.registerTool('qzone_post', {
      description: '仅文字说说，默认预览。用户选定可见范围后才传 publish=true。重试沿用原 taskId，unknown 必须人工核对。' +
        (mobile ? '收到 approvalUrl 时展示给用户，等待用户确认后按原参数重试。禁止索取确认密钥。' : '请在执行端 approve-post。'),
      inputSchema: draft.extend({ publish: z.boolean().default(false) }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, wrap(async ({ publish: confirmed, ...args }: z.infer<typeof draft> & { publish: boolean }) => {
      if (!confirmed) return previewPost(args)
      return exclusive(async () => {
        if (mobile) {
          const pending = mobile.request(args)
          if (pending) return pending
        } else if (!await takePostConsent(args, account)) return {
          status: 'confirmation_required', message: '请在执行端确认账号、正文、taskId 和可见范围后使用 approve-post。'
        }
        return { ...await send(args, { expected: account }), visibility: args.visibility, taskId: args.taskId }
      })
    }))
  } }
}

export function remoteApp(env: NodeJS.ProcessEnv, keys?: JWTVerifyGetKey, send = publish) {
  const config = oauthConfig(env)
  const { QQ_MCP_SUBJECT: subject, QQ_MCP_CLIENT_ID: clientId, QZONE_ACCOUNT: account } = env
  if (!subject?.trim() || !clientId?.trim() || !account || !/^\d+$/.test(account)) {
    throw Error('Set QQ_MCP_SUBJECT, QQ_MCP_CLIENT_ID and numeric QZONE_ACCOUNT')
  }
  const enabled = env.QZONE_ALLOW_PUBLISH === '1'
  const mobile = enabled && env.QQ_MCP_APPROVAL_SHA256
    ? mobileApproval(config.resource, account, env.QQ_MCP_APPROVAL_SHA256) : undefined
  const owner = ownerTools(account, enabled, send, mobile)
  const app = protectedApp(config, keys ?? createRemoteJWKSet(config.jwks), {
    subject, clientId, scopes: enabled ? [preview, write] : [preview],
    create: scopes => compose(enabled && scopes.includes(write) ? [postPreview, owner] : [postPreview])
  })
  mobile?.mount(app)
  return app
}
