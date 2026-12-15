import { z } from 'zod'
import type { Registry } from '../../core/registry.js'
import type { Exclusive } from '../../core/context.js'
import type { Reviews } from './social.js'
import type { Providers } from '../../providers/index.js'
import { profileName, type Profiles } from '../../core/profiles.js'
import { draft, previewPost } from './post.js'
import { takePostConsent } from '../../core/consent.js'

export function registerOwner(registry: Registry, accounts: Profiles, provider: Providers, reviews: Reviews, exclusive: Exclusive) {
  registry.define('qzone_status', {
    description: '检查绑定账号的登录状态和发布开关。',
    inputSchema: accounts.fields, annotations: { readOnlyHint: true }
  }, (async ({ profile }: { profile?: string }) => exclusive(profile, account => provider.withSession(async ({ id }) => ({
    status: id === account ? 'ready' : 'account_mismatch', publishEnabled: true
  })))))
  registry.define('qzone_post', {
    description: '仅文字说说，默认预览。用户选定可见范围后才传 publish=true。重试沿用原 taskId，unknown 必须人工核对。' +
      (reviews.size ? '收到 approvalUrl 时展示给用户，等待用户确认后按原参数重试。禁止索取确认密钥。' : '请在执行端 approve-post。'),
    inputSchema: draft.extend({ ...accounts.fields, publish: z.boolean().default(false) }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  }, (async ({ publish: confirmed, profile, ...args }: z.infer<typeof draft> & { publish: boolean; profile?: string }) => {
    return exclusive(profile, async account => {
      if (!confirmed) return previewPost(args)
      const mobile = reviews.get(profileName())
      if (mobile) {
        const pending = mobile.request(args)
        if (pending) return pending
      } else if (!await takePostConsent(args, account)) return {
        status: 'confirmation_required', message: '请在执行端确认账号、正文、taskId 和可见范围后使用 approve-post。'
      }
      return { ...await provider.publish(args, { expected: account }), visibility: args.visibility, taskId: args.taskId }
    })
  }))
}
