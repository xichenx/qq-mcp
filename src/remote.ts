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
import { profiles, expectedAccount, profileName, type Profiles } from './profiles.js'
import { wrap } from './tools.js'

const preview = 'qzone.preview'
const write = 'qzone.publish'

// Stateless HTTP cannot start an interactive MCP elicitation. Only an operator
// can grant the exact account + text + visibility + taskId, once.
function ownerTools(accounts: Profiles, send: typeof publish, reviews: Map<string, ReturnType<typeof mobileApproval>>): QQModule {
  const busy = new Set<string>()
  function exclusive(profile: string | undefined, run: (account: string) => ReturnType<typeof publish>) {
    return accounts.run(profile, async () => {
      const key = profileName()
      const account = expectedAccount()
      if (!account) return { status: 'account_required' }
      if (busy.has(key)) return { status: 'busy' }
      busy.add(key)
      try {
        const result = await run(account)
        return accounts.multiple ? { ...result, profile: key } : result
      } finally { busy.delete(key) }
    })
  }
  return { name: 'qzone.owner', register(server) {
    accounts.register(server)
    server.registerTool('qzone_status', {
      description: '检查绑定账号的登录状态和发布开关。',
      inputSchema: accounts.fields, annotations: { readOnlyHint: true }
    }, wrap(async ({ profile }: { profile?: string }) => exclusive(profile, account => withSession(async ({ id }) => ({
      status: id === account ? 'ready' : 'account_mismatch', publishEnabled: true
    })))))
    server.registerTool('qzone_post', {
      description: '仅文字说说，默认预览。用户选定可见范围后才传 publish=true。重试沿用原 taskId，unknown 必须人工核对。' +
        (reviews.size ? '收到 approvalUrl 时展示给用户，等待用户确认后按原参数重试。禁止索取确认密钥。' : '请在执行端 approve-post。'),
      inputSchema: draft.extend({ ...accounts.fields, publish: z.boolean().default(false) }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, wrap(async ({ publish: confirmed, profile, ...args }: z.infer<typeof draft> & { publish: boolean; profile?: string }) => {
      return exclusive(profile, async account => {
        if (!confirmed) return previewPost(args)
        const mobile = reviews.get(profileName())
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
  const accounts = profiles(env)
  const reviews = new Map<string, ReturnType<typeof mobileApproval>>()
  const digest = env.QQ_MCP_APPROVAL_SHA256
  if (enabled && digest) {
    for (const key of accounts.names) accounts.run(key, () => {
      reviews.set(key, mobileApproval(config.resource, expectedAccount()!, digest, Date.now, key))
    })
  }
  const owner = ownerTools(accounts, send, reviews)
  const app = protectedApp(config, keys ?? createRemoteJWKSet(config.jwks), {
    subject, clientId, scopes: enabled ? [preview, write] : [preview],
    create: scopes => compose(enabled && scopes.includes(write) ? [postPreview, owner] : [postPreview])
  })
  for (const review of reviews.values()) review.mount(app)
  return app
}
