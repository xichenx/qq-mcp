import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { urlencoded, type Express } from 'express'
import type { z } from 'zod'
import type { draft } from '../../modules/qzone/post.js'
import { audience, scopes } from '../../core/permission.js'

type Draft = z.infer<typeof draft> | { taskId: string; text: string; visibility: 'inherited' }
type Request = { id: string; data: Draft; expires: number; nonce?: string; approved?: boolean }
export const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const html = (body: string, label = '单次授权') => `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QQ 空间 · ${label}</title>
<style>
body{font:17px/1.6 system-ui;background:#f3f6fa;color:#15253c;margin:0}
main{max-width:30rem;margin:5vh auto;padding:1.3rem;background:white;border-radius:18px}
h1{font-size:1.45rem}small{color:#405673}p,pre{overflow-wrap:anywhere;white-space:pre-wrap}
pre{background:#f3f6fa;padding:1rem;font:inherit;white-space:pre-wrap;border-radius:10px}
label,button,input,textarea,select{display:block;padding:.7rem;font:inherit}
button,input,textarea,select{width:100%;box-sizing:border-box;border-radius:10px;border:1px solid #b5c4d6}
button{background:#184db5;color:white;margin-top:1rem}button[value=deny]{background:white;color:#293a55}
input[type=radio]{display:inline;width:auto;margin-right:.8rem}
fieldset,article{border:1px solid #dbe3ee;border-radius:12px;margin:1rem 0;padding:.8rem;min-width:0}
legend{font-weight:600}textarea{resize:vertical}select{background:white;color:#15253c}
article button{margin-top:.5rem}strong{color:#17489c}a{color:#184db5}
</style><main><small>QQ 空间 · ${label}</small>${body}</main></html>`

// Pending reviews live only in this single-owner process. The MCP client
// never receives the browser proof or the owner's independent secret.
export function mobileApproval(resource: URL, account: string, digest: string, now = Date.now, profile = 'default', kind: 'post' | 'album' | 'interaction' | 'like' | 'feed-comment' | 'repost' = 'post', rememberOwner = false) {
  const heading = { post: '核对说说', album: '核对新建相册名称', interaction: '核对留言或评论', like: '核对点赞的作者和动态',
    'feed-comment': '核对好友动态和评论', repost: '核对原动态和转发范围' }[kind]
  const base = (kind === 'post' ? '/approve' : '/approve-' + kind) + (profile === 'default' ? '' : '/' + profile)
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error('Invalid QQ_MCP_APPROVAL_SHA256')
  const pending = new Map<string, Request>()
  const sessions = new Map<string, number>()
  const cookieName = 'qq_approval_' + profile
  function authenticated(cookie: string | undefined) {
    for (const [key, expires] of sessions) if (expires <= now()) sessions.delete(key)
    const value = cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
    return !!value && (sessions.get(value) ?? 0) > now()
  }
  function details(item: Request) {
    const { taskId, text, visibility } = item.data
    item.nonce = randomUUID()
    return html(`<h1>${heading}</h1><p>账号 ${escape(profile)} · QQ 尾号 ${account.slice(-4)} · 任务 <bdi>${escape(taskId)}</bdi></p>
      <pre dir="auto">${escape(text)}</pre><p>申请范围为<strong>${visibility === 'inherited' ? audience : scopes[visibility]}</strong>。仅允许与申请一致的选择。</p>
      <form method="post"><input type="hidden" name="nonce" value="${item.nonce}">
      <fieldset><legend>请选择可见范围</legend>${Object.entries(visibility === 'inherited' ? { inherited: audience } : scopes).map(([key, name]) =>
        `<label><input type="radio" name="choice" required value="${key}">${name}</label>`).join('')}</fieldset>
      <button name="action" value="allow">仅授权这一次</button>
      <button name="action" value="deny" formnovalidate>拒绝</button></form>`)
  }
  function prune() {
    for (const [key, item] of pending) if (item.expires <= now()) pending.delete(key)
  }
  function request(data: Draft) {
    if ((kind === 'interaction' || kind === 'like' || kind === 'feed-comment') !== (data.visibility === 'inherited')) return { status: 'invalid_visibility' }
    prune()
    let item = pending.get(data.taskId)
    if (item && (item.data.text !== data.text || item.data.visibility !== data.visibility)) {
      return { status: 'approval_conflict', message: '同一任务已有不同内容或权限，请先拒绝旧申请或等待过期。' }
    }
    if (item?.approved) {
      pending.delete(data.taskId)
      return
    }
    if (!item) {
      if (pending.size >= 32) return { status: 'busy' }
      item = { id: randomUUID(), data, expires: now() + 600000 }
      pending.set(data.taskId, item)
    }
    return { status: 'confirmation_required', approvalUrl: new URL(base + '/' + item.id, resource).href,
      expires: item.expires, message: '请在可信浏览器打开确认链接。不要在聊天中输入确认密钥。确认后原样重试一次。' }
  }
  function mount(app: Express) {
    protectPage(app, base)
    app.get(base + '/:id', (req, res) => {
      if (rememberOwner && authenticated(req.headers.cookie)) {
        prune()
        const item = [...pending.values()].find(r => r.id === req.params.id)
        if (!item || item.approved) return res.status(410).send(html('<h1>申请已失效或已处理</h1>'))
        return res.send(details(item))
      }
      res.send(html(`<h1>${kind === 'like' ? '查看点赞申请' : kind === 'album' ? '查看新建相册申请' : '查看发布申请'}</h1><p>请先核对网址。确认密钥仅在此处使用，请勿发给 Agent。</p>
        <form method="post"><label>确认密钥<input required type="password" name="secret" autocomplete="current-password"></label>
        <button>查看详情</button></form>`))
    })
    app.post(base + '/:id', urlencoded({ extended: false, limit: '2kb', parameterLimit: 5 }), (req, res) => {
      if (req.headers.origin !== resource.origin || !req.is('application/x-www-form-urlencoded')) {
        return res.sendStatus(403)
      }
      prune()
      const item = [...pending.values()].find(r => r.id === req.params.id)
      if (!item || item.approved) return res.status(410).send(html('<h1>申请已失效或已处理</h1>'))
      const { taskId, visibility } = item.data
      const { secret, nonce, action, choice } = req.body
      if (typeof secret === 'string') {
        if (!validSecret(secret, digest)) {
          return res.sendStatus(403)
        }
        if (rememberOwner) {
          authenticated(req.headers.cookie)
          if (sessions.size >= 32) sessions.delete(sessions.keys().next().value!)
          const key = randomUUID()
          sessions.set(key, now() + 3600000)
          res.cookie(cookieName, key, { httpOnly: true, secure: resource.protocol === 'https:',
            sameSite: 'lax', path: base, maxAge: 3600000 })
        }
        return res.send(details(item))
      }
      if (!item.nonce || nonce !== item.nonce || (rememberOwner && !authenticated(req.headers.cookie))) return res.sendStatus(403)
      if (action === 'deny') {
        pending.delete(taskId)
        return res.send(html('<h1>已拒绝</h1>'))
      }
      if (action !== 'allow' || choice !== visibility) {
        return res.status(400).send(html('<h1>未授权</h1><p>可见范围与申请不一致。请返回拒绝原申请，再重新申请。</p>'))
      }
      item.approved = true
      delete item.nonce
      if (kind === 'like') return res.send(html('<h1>已授权一次，尚未点赞</h1><p>请返回对话，在过期前按原参数继续点赞。</p>'))
      return res.send(html(kind === 'album' ? '<h1>已授权一次，尚未创建</h1><p>请返回对话，在过期前按原参数继续创建相册。</p>' : '<h1>已授权一次，尚未发布</h1><p>请返回对话，让 Agent 在申请过期前按原参数继续发布。</p>'))
    })
  }
  return { mount, request }
}

export function validSecret(secret: string, digest: string) {
  return /^[0-9a-f]{64}$/.test(secret) &&
    timingSafeEqual(createHash('sha256').update(secret).digest(), Buffer.from(digest, 'hex'))
}

export function protectPage(app: Express, base: string) {
  app.use(base, (_, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" })
    next()
  })
}
