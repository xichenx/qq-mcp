import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync, existsSync } from 'node:fs'
import { z } from 'zod'
import { readReceipt } from '../../core/receipt.js'
import { previewPhotos, selection, stagePhotos, digest } from './review-photos.js'
import { draft, taskId, postText } from '../../modules/qzone/post.js'
import { localRegistry, type LocalOptions } from '../../modules/qzone/local.js'
import { home, expectedAccount, profileName, type Profiles } from '../../core/profiles.js'
import { scopes } from '../../core/permission.js'
import { succeeded } from '../../core/registry.js'
import type { Result, Visibility } from '../../core/contracts.js'

const reviewHtml = readFileSync(new URL('./post-review.html', import.meta.url), 'utf8')
export const reviewUri = `ui://qq-mcp/post-review-${digest(reviewHtml).slice(0, 12)}.html`
export const reviewLifetime = 10 * 60 * 1000
const paths = z.array(z.string().min(1).max(1024)).min(1).max(9).optional()
const reviewDraft = draft.extend({ photos: paths, photoChoices: paths })
type Draft = z.infer<typeof reviewDraft>
const sources = (draft: Draft) => [...(draft.photos ?? []), ...(draft.photoChoices ?? [])]
type Review = { draft: Draft; account: string; profile: string; token: string; expires: number;
  hashes?: string[]; submitted?: string; state: 'pending' | 'running' | 'finished'; visibility?: Visibility; result?: Result }
const response = (result: Result & { profile?: string }) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }],
  structuredContent: { ...result }, isError: !succeeded(result) })

const reviewPath = join(home, 'post-reviews', 'pending.json')

function activeReviews(now: number): Review[] {
  const existing: Review[] = existsSync(reviewPath) ? JSON.parse(readFileSync(reviewPath, 'utf8')) : []
  return existing.filter(item => item.expires > now)
}

// Tunnel requests can arrive at different stdio processes. Only hold the
// directory lock for a local read/modify/rename, never during browser work.
function transaction<T>(now: number, change: (reviews: Review[]) => T): T | undefined {
  const dir = join(home, 'post-reviews')
  const lock = join(dir, 'lock')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { mkdirSync(lock, { mode: 0o700 }) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return
    throw err
  }
  try {
    const active = activeReviews(now)
    const result = change(active)
    const temp = join(dir, randomBytes(16).toString('hex'))
    writeFileSync(temp, JSON.stringify(active), { flag: 'wx', mode: 0o600 })
    renameSync(temp, reviewPath)
    return result
  } finally { rmdirSync(lock) }
}

// Tokens are delivered in widget-only _meta, never in model-visible text or tool arguments.
// This is a separate UI confirmation path; it does not claim elicitation support.
export function registerPostReview(server: McpServer, accounts: Profiles, options: LocalOptions = {}, now = Date.now) {
  const env = options.env ?? process.env
  const statusRegistry = localRegistry({ ...options, accounts, privateHost: true, postsOnly: true })
  const outputSchema = z.object({ status: z.string() }).passthrough()
  server.registerResource('qzone-post-review', reviewUri, { mimeType: 'text/html;profile=mcp-app' }, async () => ({
    contents: [{ uri: reviewUri, mimeType: 'text/html;profile=mcp-app',
      text: reviewHtml,
      _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        'openai/widgetDescription': '核对 QQ 账号、编辑说说图文并选择可见范围，用户点击确认后仅发布一次。',
        'openai/widgetPrefersBorder': true } }]
  }))
  server.registerTool('qzone_post_receipt', {
    title: '查询说说发布回执',
    description: '使用原账号和原 taskId 只读查询本机记录，不登录、不发布。no_receipt 不能证明未发布。处理中或结果不明时禁止自动补发。',
    inputSchema: z.object({ ...accounts.fields, taskId }).strict(), outputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    _meta: { ui: { visibility: ['app', 'model'] }, 'openai/widgetAccessible': true }
  }, async ({ profile, taskId }) => accounts.run(profile, async () => {
    const account = expectedAccount()
    if (!account) return response({ status: 'account_required' })
    const identity = { profile: profileName(), taskId }
    const current = activeReviews(now()).find(item => item.account === account &&
      item.profile === identity.profile && item.draft.taskId === taskId)
    const record = await readReceipt(home, account, taskId)
    // A durable receipt identifies a task, not its text or audience. Never infer
    // those from a newly supplied draft or from a duplicate submission.
    const confirmed = current?.result?.status === 'published'
    const status = confirmed ? 'published' : record?.status === 'already_published' ? 'already_published'
      : current?.state === 'running' ? 'running' : record?.status ?? current?.result?.status ??
        (current ? 'confirmation_required' : 'no_receipt')
    return { ...response({ ...identity, status, ...(confirmed ? { visibility: current.visibility } : {}) }), isError: false }
  }))
  server.registerTool('qzone_post_review', {
    title: '确认发布 QQ 空间说说',
    description: '在 ChatGPT 聊天内显示发布确认卡片，不发布。原生 MCP 表单不可用时优先用此工具，用户在卡片选择可见范围并点击确认后才发布。支持编辑正文和最多九张静态照片。photos 为已选，photoChoices 为可在卡片中添加的候选图，合计最多九张，仅传执行机媒体目录内已有的图片路径。固定 taskId 防重复。不要让模型调用提交工具或索取卡片凭证。',
    inputSchema: reviewDraft.extend(accounts.fields).strict(), outputSchema,
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    _meta: { ui: { resourceUri: reviewUri }, 'openai/outputTemplate': reviewUri,
      'openai/widgetAccessible': true, 'openai/toolInvocation/invoking': '准备发布确认',
      'openai/toolInvocation/invoked': '请核对并选择可见范围' }
  }, async ({ profile, ...input }) => accounts.run(profile, async () => {
    const account = expectedAccount()
    if (!account) return response({ status: 'account_required' })
    const record = await readReceipt(home, account, input.taskId)
    if (record) return response({ ...record, profile: profileName(), taskId: input.taskId })
    const status = await statusRegistry.execute('qzone_status', { profile: profileName() })
    if (status.status !== 'ready') return response(status)
    if (!(status as Result & { publishEnabled?: boolean }).publishEnabled) return response({ status: 'disabled' })
    const images = await previewPhotos(sources(input), env.QZONE_MEDIA_DIR).catch(() => null)
    if (!images) return response({ status: 'invalid_media' })
    const profileKey = profileName()
    const review = transaction(now(), entries => {
      const current = entries.find(item => item.profile === profileKey && item.draft.taskId === input.taskId)
      if (current || entries.length >= 100) return current
      const created: Review = { draft: input, hashes: images.hashes, account, profile: profileKey, token: randomBytes(32).toString('hex'),
        expires: now() + reviewLifetime, state: 'pending' }
      entries.push(created)
      return created
    })
    if (!review) return response({ status: 'busy' })
    if (review.account !== account || JSON.stringify(review.draft) !== JSON.stringify(input)) {
      return response({ status: 'approval_conflict' })
    }
    if (JSON.stringify(review.hashes ?? []) !== JSON.stringify(images.hashes)) return response({ status: 'approval_conflict' })
    if (review.state === 'running') return response({ status: 'busy' })
    if (review.result) return response(review.result)
    const data = { status: 'confirmation_required', review: { text: input.text, taskId: input.taskId, visibility: input.visibility, photoCount: images.hashes.length, selectedCount: input.photos?.length ?? 0, profile: review.profile,
      suffix: review.account.slice(-4) }, message: '卡片已就绪，尚未发布。正文、选图和权限以卡片内编辑后的预览为准。请勿在聊天中复述初始草稿或已选数量，避免与编辑后的内容冲突。无法显示时保留原任务，勿自动改发纯文字。' }
    return { ...response(data), isError: false, _meta: { qqPostReview: { thumbnails: images.thumbnails, token: review.token, expires: review.expires } } }
  }))
  server.registerTool('qzone_post_review_submit', {
    title: '提交已核对的说说', description: '仅供确认卡片按钮调用；不向模型公开。',
    inputSchema: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/),
      action: z.enum(['confirm', 'cancel']), text: postText.optional(), photos: selection.optional(), visibility: z.enum(['public', 'friends', 'private']).optional() }).strict(),
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: { ui: { visibility: ['app'] }, 'openai/visibility': 'private', 'openai/widgetAccessible': true }
  }, async ({ token, action, visibility, text, photos }) => {
    const submitted = digest(JSON.stringify([visibility, text, photos]))
    const claim = transaction(now(), entries => {
      const review = entries.find(item => item.token === token)
      if (!review) return { result: { status: 'approval_expired' } }
      if (review.state !== 'pending') {
        if (action !== 'confirm' || visibility !== review.visibility || review.submitted !== submitted) return { result: { status: 'approval_conflict' } }
        return { result: review.result ?? { status: 'busy' } }
      }
      if (action === 'cancel') {
        review.state = 'finished'
        review.result = { status: 'cancelled' }
        return { result: review.result }
      }
      if (!visibility) return { result: { status: 'confirmation_required' } }
      review.submitted = submitted
      review.state = 'running'
      review.visibility = visibility
      return { review }
    })
    if (!claim?.review || !visibility) return response(claim?.result ?? { status: 'busy' })
    const review = claim.review
    try {
      review.result = await accounts.run(review.profile, async () => {
        if (expectedAccount() !== review.account) return { status: 'account_mismatch' }
        const originals = sources(review.draft)
        const order = photos ?? (review.draft.photos ?? []).map((_, i) => i)
        const staged = order.length ? await stagePhotos(originals, review.hashes ?? [], order, env.QZONE_MEDIA_DIR).catch(() => null) : undefined
        if (staged === null) return { status: 'invalid_media' }
        try {
          const registry = localRegistry({ ...options, accounts, privateHost: true, postsOnly: true,
            env: staged ? { ...env, QZONE_MEDIA_DIR: staged.dir } : env,
            postApproval: undefined, confirmation: { supported: () => true, choose: async () => scopes[visibility] } })
          return await registry.execute('qzone_post', { taskId: review.draft.taskId, text: text ?? review.draft.text,
            photos: staged?.names, visibility, profile: review.profile, publish: true })
        } finally { await staged?.cleanup().catch(() => {}) }
      })
    } catch { review.result = { status: 'unavailable' } }
    transaction(now(), entries => {
      const stored = entries.find(item => item.token === token)
      if (stored) Object.assign(stored, { state: 'finished', result: review.result })
    })
    return response(review.result)
  })
}
