import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync, existsSync } from 'node:fs'
import { z } from 'zod'
import { draft } from '../../modules/qzone/post.js'
import { localRegistry, type LocalOptions } from '../../modules/qzone/local.js'
import { home, expectedAccount, profileName, type Profiles } from '../../core/profiles.js'
import { scopes } from '../../core/permission.js'
import { succeeded } from '../../core/registry.js'
import type { Result, Visibility } from '../../core/contracts.js'

export const reviewUri = 'ui://qq-mcp/post-review-v1.html'
export const reviewLifetime = 10 * 60 * 1000
type Draft = z.infer<typeof draft>
type Review = { draft: Draft; account: string; profile: string; token: string; expires: number;
  state: 'pending' | 'running' | 'finished'; visibility?: Visibility; result?: Result }
const response = (result: Result) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }],
  structuredContent: { ...result }, isError: !succeeded(result) })

// Tunnel requests can arrive at different stdio processes. Only hold the
// directory lock for a local read/modify/rename, never during browser work.
function transaction<T>(now: number, change: (reviews: Review[]) => T): T | undefined {
  const dir = join(home, 'post-reviews')
  const lock = join(dir, 'lock')
  const path = join(dir, 'pending.json')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { mkdirSync(lock, { mode: 0o700 }) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return
    throw err
  }
  try {
    const existing: Review[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    const active = existing.filter(item => item.expires > now)
    const result = change(active)
    const temp = join(dir, randomBytes(16).toString('hex'))
    writeFileSync(temp, JSON.stringify(active), { flag: 'wx', mode: 0o600 })
    renameSync(temp, path)
    return result
  } finally { rmdirSync(lock) }
}

// Tokens are delivered in widget-only _meta, never in model-visible text or tool arguments.
// This is a separate UI confirmation path; it does not claim elicitation support.
export function registerPostReview(server: McpServer, accounts: Profiles, options: LocalOptions = {}, now = Date.now) {
  const statusRegistry = localRegistry({ ...options, accounts, privateHost: true, postsOnly: true })
  const outputSchema = z.object({ status: z.string() }).passthrough()
  server.registerResource('qzone-post-review', reviewUri, { mimeType: 'text/html;profile=mcp-app' }, async () => ({
    contents: [{ uri: reviewUri, mimeType: 'text/html;profile=mcp-app',
      text: readFileSync(new URL('./post-review.html', import.meta.url), 'utf8'),
      _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        'openai/widgetDescription': '核对 QQ 账号、说说正文和可见范围，用户点击确认后仅发布一次。',
        'openai/widgetPrefersBorder': true } }]
  }))
  server.registerTool('qzone_post_review', {
    title: '确认发布 QQ 空间说说',
    description: '在 ChatGPT 聊天内显示发布确认卡片，不发布。原生 MCP 表单不可用时优先用此工具，用户在卡片选择可见范围并点击确认后才发布。仅支持纯文字；固定 taskId 防重复。不要让模型调用提交工具或索取卡片凭证。',
    inputSchema: draft.extend(accounts.fields).strict(), outputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    _meta: { ui: { resourceUri: reviewUri }, 'openai/outputTemplate': reviewUri,
      'openai/widgetAccessible': true, 'openai/toolInvocation/invoking': '准备发布确认',
      'openai/toolInvocation/invoked': '请核对并选择可见范围' }
  }, async ({ profile, ...input }) => accounts.run(profile, async () => {
    const account = expectedAccount()
    if (!account) return response({ status: 'account_required' })
    const status = await statusRegistry.execute('qzone_status', { profile: profileName() })
    if (status.status !== 'ready') return response(status)
    if (!(status as Result & { publishEnabled?: boolean }).publishEnabled) return response({ status: 'disabled' })
    const profileKey = profileName()
    const review = transaction(now(), entries => {
      const current = entries.find(item => item.profile === profileKey && item.draft.taskId === input.taskId)
      if (current || entries.length >= 100) return current
      const created: Review = { draft: input, account, profile: profileKey, token: randomBytes(32).toString('hex'),
        expires: now() + reviewLifetime, state: 'pending' }
      entries.push(created)
      return created
    })
    if (!review) return response({ status: 'busy' })
    if (review.account !== account || JSON.stringify(review.draft) !== JSON.stringify(input)) {
      return response({ status: 'approval_conflict' })
    }
    if (review.state === 'running') return response({ status: 'busy' })
    if (review.result) return response(review.result)
    const data = { status: 'confirmation_required', review: { ...review.draft, profile: review.profile,
      suffix: review.account.slice(-4) }, message: '请在聊天内卡片选择可见范围并确认。尚未发布；若卡片无法显示，使用现有备用确认页。' }
    return { ...response(data), isError: false, _meta: { qqPostReview: { token: review.token, expires: review.expires } } }
  }))
  server.registerTool('qzone_post_review_submit', {
    title: '提交已核对的说说', description: '仅供确认卡片按钮调用；不向模型公开。',
    inputSchema: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/),
      action: z.enum(['confirm', 'cancel']), visibility: z.enum(['public', 'friends', 'private']).optional() }).strict(),
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: { ui: { visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true }
  }, async ({ token, action, visibility }) => {
    const claim = transaction(now(), entries => {
      const review = entries.find(item => item.token === token)
      if (!review) return { result: { status: 'approval_expired' } }
      if (review.state !== 'pending') {
        if (action !== 'confirm' || visibility !== review.visibility) return { result: { status: 'approval_conflict' } }
        return { result: review.result ?? { status: 'busy' } }
      }
      if (action === 'cancel') {
        review.state = 'finished'
        review.result = { status: 'cancelled' }
        return { result: review.result }
      }
      if (!visibility) return { result: { status: 'confirmation_required' } }
      review.state = 'running'
      review.visibility = visibility
      return { review }
    })
    if (!claim?.review || !visibility) return response(claim?.result ?? { status: 'busy' })
    const review = claim.review
    try {
      review.result = await accounts.run(review.profile, async () => {
        if (expectedAccount() !== review.account) return { status: 'account_mismatch' }
        const registry = localRegistry({ ...options, accounts, privateHost: true, postsOnly: true,
          postApproval: undefined, confirmation: { supported: () => true, choose: async () => scopes[visibility] } })
        return registry.execute('qzone_post', { ...review.draft, visibility, profile: review.profile, publish: true })
      })
    } catch { review.result = { status: 'unavailable' } }
    transaction(now(), entries => {
      const stored = entries.find(item => item.token === token)
      if (stored) Object.assign(stored, { state: 'finished', result: review.result })
    })
    return response(review.result)
  })
}
