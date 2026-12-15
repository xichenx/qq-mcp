import express from 'express'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { mobileApproval } from './mobile.js'
import { draft } from '../../modules/qzone/post.js'
import { expectedAccount, profileName, profiles } from '../../core/profiles.js'
import type { Task } from '../../core/contracts.js'

const secret = z.string().min(32).max(256)
export function approvalConfig(env: NodeJS.ProcessEnv) {
  const internal = new URL(env.QZONE_APPROVAL_SERVICE_URL || 'http://127.0.0.1:8790')
  if (internal.protocol !== 'http:' || internal.hostname !== '127.0.0.1' ||
    internal.username || internal.password || internal.pathname !== '/' || internal.search || internal.hash) {
    throw Error('QZONE_APPROVAL_SERVICE_URL must be a loopback HTTP origin')
  }
  const token = secret.parse(env.QZONE_APPROVAL_SERVICE_TOKEN)
  return { internal, token }
}

// Only the trusted local MCP process calls this endpoint. Models receive the public review URL.
export function approvalClient(env: NodeJS.ProcessEnv = process.env) {
  if (!env.QZONE_APPROVAL_SERVICE_TOKEN && !env.QZONE_APPROVAL_SERVICE_URL) return
  const { internal, token } = approvalConfig(env)
  return async (task: Task) => {
    if (task.photos || task.video || !task.text) return {
      status: 'confirmation_required', message: '手机确认页目前支持纯文字说说，附件仍需权限表单。'
    }
    try {
      const response = await fetch(new URL('/internal/requests', internal), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...draft.parse({ text: task.text, taskId: task.taskId, visibility: task.visibility }),
          profile: profileName(), account: expectedAccount() })
      })
      if (!response.ok) throw Error('approval service unavailable')
      const result = z.object({
        status: z.enum(['approved', 'confirmation_required', 'approval_conflict', 'busy']),
        approvalUrl: z.url().optional(), expires: z.number().optional(), message: z.string().optional()
      }).strict().parse(await response.json())
      if (result.status === 'approved') return
      if (result.status === 'confirmation_required' && !result.approvalUrl) throw Error('missing review URL')
      return result
    } catch {
      return { status: 'approval_unavailable', message: '手机确认服务未就绪，请检查执行端确认服务配置。尚未发布。' }
    }
  }
}

export function approvalApp(env: NodeJS.ProcessEnv = process.env, accounts = profiles(env, true)) {
  const config = approvalConfig(env)
  const publicUrl = new URL(env.QZONE_APPROVAL_PUBLIC_URL || '')
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password ||
    publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) throw Error('Set an approval public origin')
  if (publicUrl.protocol === 'http:' && !/^(localhost|127\.0\.0\.1|10\.(?:\d+\.){2}\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(publicUrl.hostname)) {
    throw Error('Public approval pages require HTTPS')
  }
  const digest = z.string().regex(/^[a-f0-9]{64}$/).parse(env.QQ_MCP_APPROVAL_SHA256)
  const app = express()
  app.disable('x-powered-by')
  const reviews = new Map<string, ReturnType<typeof mobileApproval>>()
  for (const profile of accounts.names) accounts.run(profile, () => {
    const account = expectedAccount()
    if (!account) throw Error('Every approval profile needs a bound account')
    const page = mobileApproval(publicUrl, account, digest, Date.now, profile, 'post', true)
    reviews.set(profile, page)
    page.mount(app)
  })
  app.post('/internal/requests', (req, res, next) => {
    const expected = Buffer.from('Bearer ' + config.token)
    const actual = Buffer.from(req.get('authorization') || '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || req.get('origin')) return res.sendStatus(403)
    next()
  }, express.json({ limit: '16kb' }), (req, res) => {
    const parsed = draft.extend({ ...accounts.fields, account: z.string().regex(/^\d+$/) }).strict().safeParse(req.body)
    if (!parsed.success) return res.sendStatus(400)
    const { account, profile = 'default', ...data } = parsed.data
    if (!accounts.run(profile, () => expectedAccount() === account)) return res.sendStatus(403)
    const result = reviews.get(profile)!.request(data)
    res.set('Cache-Control', 'no-store').json(result ?? { status: 'approved' })
  })
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (!res.headersSent) res.sendStatus(error instanceof SyntaxError ? 400 : 500)
  })
  return app
}
