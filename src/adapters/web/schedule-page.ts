import { randomUUID } from 'node:crypto'
import { urlencoded, type Express } from 'express'
import { z } from 'zod'
import { postText } from '../../modules/qzone/post.js'
import { scopes } from '../../core/permission.js'
import { escape, html, protectPage, validSecret } from './mobile.js'
import { expectedAccount, type Profiles } from '../../core/profiles.js'
import { localTime, pattern, startTime, type TimedPosts, type Job } from '../../core/timed-posts.js'
import type { QQModule } from '../mcp/modules.js'

const base = '/schedules'
const labels = { once: '单次', daily: '每天', weekly: '每周同一天' }
const states = { active: '已启用', running: '执行中', paused: '已暂停', finished: '已结束', cancelled: '已取消' }
const draft = z.object({ text: postText, start: startTime, repeat: pattern }).strict()
type Draft = z.infer<typeof draft>
type Revision = Pick<Job, 'id' | 'version'>
const show = (time: number) => localTime(time).replace('T', ' ')
const page = (body: string) => html(body, '定时说说')
const back = '<p><a href="/schedules">返回任务管理</a></p>'

export function schedulePage(resource: URL, digest: string, accounts: Profiles, jobs: TimedPosts, now = Date.now) {
  const url = new URL(base, resource).href
  const drafts = new Map<string, { data: Draft; expires: number }>()
  const forms = new Map<string, { expires: number; edit?: Revision; draftId?: string }>()
  function prune() {
    for (const map of [drafts, forms]) {
      for (const [key, item] of map) if (item.expires <= now()) map.delete(key)
    }
  }

  const tools: QQModule = { name: 'qzone.timed', register(server) {
    server.registerTool('qzone_schedule_create', {
      description: '仅准备定时文字说说草稿。start 为北京时间 YYYY-MM-DDTHH:mm。返回链接让用户在手机选账号、范围并确认，确认后服务自动执行。不得索取确认密钥。',
      inputSchema: draft,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    }, async data => {
      prune()
      if (drafts.size >= 64) return { isError: true, content: [{ type: 'text', text: 'busy' }] }
      const id = randomUUID()
      const expires = now() + 600000
      drafts.set(id, { data, expires })
      const result = { status: 'confirmation_required', approvalUrl: url + '/' + id, expires, scheduled: false }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
    })
    server.registerTool('qzone_schedule_list', {
      description: '查询已确认的定时说说及最近执行结果。通过管理链接修改、暂停或取消任务。',
      inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false }
    }, async () => {
      const result = { status: 'ready', manageUrl: url, schedules: jobs.list().map(({ version, next, ...job }) => ({
        ...job, nextRun: job.state === 'active' ? localTime(next) + '+08:00' : null
      })) }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
    })
  } }

  function render(data?: Draft, edit?: Revision, draftId?: string, message = '') {
    const nonce = randomUUID()
    if (forms.size >= 128) forms.delete(forms.keys().next().value!)
    forms.set(nonce, { expires: now() + 600000, edit, draftId })
    const proof = `<input type="hidden" name="nonce" value="${nonce}">`
    const choices = accounts.names.map(name => `<option value="${name}">${name} · 尾号 ${accounts.run(name, expectedAccount)?.slice(-4)}</option>`).join('')
    const list = jobs.list().sort((a, b) => a.next - b.next).map(job => {
      const prior = job.last ? `<p>上次计划 ${show(job.last.at)} · ${escape(job.last.status)}</p>` : ''
      const buttons = (job.state === 'active' || job.state === 'paused'
        ? '<button name="action" value="edit">编辑并重新授权</button>' : '') +
        (job.state === 'active' || job.state === 'running'
          ? '<button name="action" value="pause">暂停</button>' : '') +
        (['active', 'running', 'paused'].includes(job.state)
          ? '<button name="action" value="cancel">取消并撤销授权</button>' : '')
      return `<article><strong>${states[job.state]} · ${labels[job.repeat]}</strong>
        <p>${escape(job.profile)} · 尾号 ${escape(job.suffix)} · ${scopes[job.visibility]}</p>
        <p>${job.state === 'active' ? '下次执行 ' : '计划时间 '}${show(job.next)}</p>
        <pre dir="auto">${escape(job.text)}</pre>${prior}
        <form method="post" action="${base}">${proof}<input type="hidden" name="id" value="${job.id}">
        <input type="hidden" name="version" value="${job.version}">${buttons}</form></article>`
    }).join('')
    return page(`${message ? '<p role="status"><strong>' + message + '</strong></p>' : ''}
      <h1>${edit ? '重新授权定时说说' : '新建定时说说'}</h1>
      <form method="post" action="${base}">${proof}
      <label>QQ 账号<select required name="profile"><option value="">请选择账号</option>${choices}</select></label>
      <label>说说正文<textarea required rows="4" maxlength="2000" name="text" dir="auto">${escape(data?.text ?? '')}</textarea></label>
      <label>首次发布 · 北京时间<input required type="datetime-local" name="start" min="${localTime(now() + 60000)}" value="${data?.start ?? ''}"></label>
      <label>执行频率<select name="repeat">${pattern.options.map(key =>
        `<option value="${key}"${data?.repeat === key ? ' selected' : ''}>${labels[key]}</option>`).join('')}</select></label>
      <fieldset><legend>谁可以看见</legend>${Object.entries(scopes).map(([key, value]) =>
        `<label><input type="radio" name="visibility" required value="${key}">${value}</label>`).join('')}</fieldset>
      <small>确认后自动发布以上固定正文，不再逐次询问。重复任务持续至暂停或取消。已发出的内容无法通过取消任务撤回。</small>
      <button name="action" value="save">确认并启用定时发布</button></form>
      <h2>我的任务</h2><small>时间均为北京时间。结果为 unknown 时请先到 QQ 空间核对。</small>${list || '<p>暂无任务</p>'}`)
  }

  function mount(app: Express) {
    protectPage(app, base)
    const paths = [base, base + '/:draftId']
    app.get(paths, (_, res) => {
      res.send(page(`<h1>定时说说</h1><p>请先核对网址。只在此处输入个人确认密钥，切勿发给 Agent。</p>
        <form method="post"><label>确认密钥<input type="password" name="secret" required autocomplete="current-password"></label>
        <button>管理任务</button></form>`))
    })
    app.post(paths, urlencoded({ extended: false, limit: '32kb', parameterLimit: 10 }), (req, res) => {
      if (req.headers.origin !== resource.origin || !req.is('application/x-www-form-urlencoded')) return res.sendStatus(403)
      prune()
      const expired = () => res.status(409).send(page('<h1>申请已过期或任务已更新</h1>' + back))
      const { secret, nonce, action, id, version, profile, text, start, repeat, visibility } = req.body
      if (typeof secret === 'string') {
        if (!validSecret(secret, digest)) return res.sendStatus(403)
        const draftId = typeof req.params.draftId === 'string' ? req.params.draftId : undefined
        if (draftId && !drafts.has(draftId)) return expired()
        return res.send(render(draftId ? drafts.get(draftId)?.data : undefined, undefined, draftId))
      }
      const form = forms.get(nonce)
      if (!form || req.params.draftId) return res.sendStatus(403)
      if (action === 'save') {
        if (form.draftId && !drafts.has(form.draftId)) return expired()
        if (!jobs.save({ profile, text, start, repeat, visibility }, form.edit)) {
          return res.status(400).send(page('<h1>未保存</h1><p>请检查账号、范围和未来的发布时间。任务如有变化，请重新打开管理页。</p>' + back))
        }
        forms.delete(nonce)
        if (form.draftId) drafts.delete(form.draftId)
        return res.send(render(undefined, undefined, undefined, '已授权，服务会按计划自动发布。'))
      }
      const job = jobs.list().find(item => item.id === id && item.version === version)
      if (!job) return expired()
      forms.delete(nonce)
      if (action === 'edit' && ['active', 'paused'].includes(job.state)) {
        return res.send(render({ text: job.text, start: localTime(job.next), repeat: job.repeat }, { id, version },
          undefined, '编辑期间原任务仍按原设置执行。请重新选择账号和范围。'))
      }
      if (action !== 'pause' && action !== 'cancel') return res.sendStatus(400)
      if (!jobs.stop(id, version, action === 'pause' ? 'paused' : 'cancelled')) return expired()
      return res.send(render(undefined, undefined, undefined, '已停止后续执行。若原任务正在发送，请核对 QQ 空间。'))
    })
  }
  return { tools, mount }
}
