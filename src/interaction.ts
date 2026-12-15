import { audience } from './approval.js'
import { createHash } from 'node:crypto'
import type { Frame, Locator, Page } from 'playwright-core'
import { z } from 'zod'
import { taskId } from './post.js'
import { account, withSpacePage } from './qzone.js'
import { locateFeed } from './feed.js'
import { verifiedFeed } from './recent.js'
import { publish } from './publish.js'
import type { Result } from './contracts.js'

const ref = z.string().regex(/^[a-f0-9]{64}$/)
export const boardList = z.object({ limit: z.number().int().min(1).max(30).default(10) }).strict()
export const commentList = boardList.extend({ postRef: ref })
export const boardSend = z.object({
  text: z.string().trim().min(1).max(500).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  replyRef: ref.optional(), taskId, publish: z.boolean().default(false)
}).strict()
export const commentSend = boardSend.extend({ postRef: ref })
export const feedComments = boardList.extend({ feedRef: ref })
export const feedComment = boardSend.extend({ feedRef: ref })
type Query = (z.infer<typeof boardList> | z.infer<typeof boardSend>) & { postRef?: string; feedRef?: string }
type Review = (summary: string, taskId: string) => Promise<Result | undefined>
const boardRows = '.msg_item:visible, .msg-item:visible, .board-item:visible'
const commentRows = '.comments-item:visible, .f-comment:visible'
const boardBody = '.msg_content, .msg-content, .board-content'
const commentBody = '.comments-content, .comment-content'

function boardOwner(frame: Frame, id: string) {
  const url = new URL(frame.url())
  return !frame.isDetached() && account(frame.page()) === id &&
    new URL(frame.page().url()).pathname.split('/')[2] === 'msgboard' &&
    url.protocol === 'https:' && /^(?:[\w-]+\.)*qzone\.qq\.com$/.test(url.hostname) &&
    ['hostUin', 'hostuin', 'uin'].every(k => url.searchParams.getAll(k).every(v => v === id))
}

async function locate(page: Page, id: string, { postRef, feedRef }: Query) {
  if (account(page) !== id) return
  if (feedRef) {
    const item = await locateFeed(page, id, feedRef)
    if (!item) return
    const { root, author, text } = item
    return { root, heading: author.slice(0, 80) + ' · ' + text.slice(0, 500), rows: root.locator(commentRows), body: commentBody }
  }
  if (postRef) {
    const feed = await verifiedFeed(page, id, { limit: 100 })
    const matches = feed.posts?.filter(post => post.postRef === postRef)
    if (matches?.length !== 1) return
    const post = matches[0]
    const root = page.locator('.f-single:visible').nth(post.index)
    return { root, heading: post.text.slice(0, 160), rows: root.locator(commentRows), body: commentBody }
  }
  const iframe = page.locator('iframe#tmsg, iframe[name=tmsg], iframe#app_canvas_frame, iframe#tmsgboard')
  const frame = await (await iframe.elementHandle())?.contentFrame()
  if (!frame) return
  await frame.waitForURL(url => url.protocol === 'https:')
  if (!boardOwner(frame, id)) return
  const root = frame.locator('body')
  await root.locator(boardRows + ', .msg_editor:visible, .board-editor:visible')
    .or(frame.getByText(/^(暂无留言|还没有留言)$/)).first().waitFor()
  if (!boardOwner(frame, id)) return
  return { root, heading: '本人留言板', rows: root.locator(boardRows), body: boardBody }
}

type Area = NonNullable<Awaited<ReturnType<typeof locate>>>
async function entries(area: Area, id: string, postRef?: string) {
  const found = await area.rows.evaluateAll((nodes, selector) => nodes.slice(0, 100).flatMap((row, index) => {
    const content = row.querySelector<HTMLElement>(selector)
    if (!content?.getClientRects().length || content.closest('.comments-item,.f-comment,.msg_item,.msg-item,.board-item') !== row) return []
    const text = content.innerText.trim()
    const author = row.querySelector<HTMLElement>('.nickname, .user-name, .msg_nick')?.innerText.trim()
    const key = row.getAttribute('data-commentid') || row.getAttribute('data-msgid') ||
      row.getAttribute('data-id') || row.id
    return text ? [{ index, key, author, text }] : []
  }), area.body)
  return found.map(({ index, key, author, text }) => {
    const replyRef = key ? createHash('sha256').update(JSON.stringify([id, postRef ?? 'board', key, author, text])).digest('hex') : null
    return { index, replyRef, author: author?.slice(0, 60) ?? null, text: text.slice(0, 500) }
  })
}

async function editorFor(area: Area, reply: Locator | undefined, comment: boolean) {
  if (reply) {
    await reply.getByText('回复', { exact: true }).filter({ visible: true }).click()
    return reply.locator('.reply-box:visible, .comments-poster:visible, .reply_editor:visible')
  }
  if (!comment) return area.root.locator('.msg_editor:visible, .board-editor:visible')
  const editor = area.root.locator('.comments-poster:visible, .comment-box:visible')
  if (!await editor.count()) await area.root.getByText('评论', { exact: true }).filter({ visible: true }).click()
  return editor
}

export async function interact(page: Page, id: string, query: Query, review?: Review, root?: string) {
  const { postRef, feedRef } = query
  const thread = feedRef ?? postRef
  const area = await locate(page, id, query)
  if (!area) return { status: 'target_unavailable' }
  const original = await area.root.elementHandle()
  const rows = await entries(area, id, thread)
  const recheck = async () => {
    const current = await locate(page, id, query)
    if (current && await current.root.evaluate((el, other) => el === other, original)) return current
  }
  if (!await recheck()) return { status: 'target_unavailable' }
  if (account(page) !== id) return { status: 'account_mismatch' }
  if (!('text' in query)) {
    if (!rows.length && (await area.rows.count() || !await area.root.getByText(
      thread ? /^(暂无评论|还没有评论)$/ : /^(暂无留言|还没有留言)$/).filter({ visible: true }).count())) {
      return { status: 'layout_unknown', message: '当前页面无法核实列表，请在 QQ 空间检查。' }
    }
    return { status: 'ready', scope: 'loaded', heading: area.heading,
      items: rows.slice(0, query.limit).map(({ index, ...item }) => item) }
  }
  const matches = query.replyRef ? rows.filter(row => row.replyRef === query.replyRef) : []
  if (query.replyRef && matches.length !== 1) return { status: 'reply_unavailable' }
  const reply = matches[0]
  const action = feedRef ? (reply ? '回复好友动态评论' : '评论好友动态')
    : postRef ? (reply ? '回复说说评论' : '评论本人说说') : (reply ? '回复留言' : '本人留言板留言')
  const preview = { action, target: area.heading, postRef, feedRef, replyTo: reply && {
    author: reply.author, text: reply.text, replyRef: reply.replyRef
  }, text: query.text, audience }
  if (!query.publish) return { status: 'preview', ...preview }
  if (!review) return { status: 'confirmation_required' }
  const pending = await review(JSON.stringify(preview, null, 2), query.taskId)
  if (pending) return pending

  // Resolve the original identifiers again after confirmation, never rely on row order alone.
  const verify = async () => {
    const current = await recheck()
    if (!current) throw Error('target changed')
    if (reply) {
      const latest = (await entries(current, id, thread)).filter(row => row.replyRef === query.replyRef)
      if (latest.length !== 1 || latest[0].index !== reply.index) throw Error('reply changed')
    }
  }
  return publish({ taskId: (feedRef ? 'feed-comment/' + feedRef + '/' : 'interaction/') + query.taskId, text: query.text }, { root, expected: id,
    session: run => run({ id, prepare: async () => {
      await verify()
      const editor = await editorFor(area, reply ? area.rows.nth(reply.index) : undefined, !!thread)
      const field = editor.locator('textarea:visible, [contenteditable=true]:visible')
      const read = () => field.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : (el as HTMLElement).innerText.trim())
      await verify()
      if (await read()) throw Error('existing draft')
      await field.fill(query.text)
      const send = editor.getByText(/^(发表|发送|回复|发表评论|发表留言)$/).filter({ visible: true })
      const button = await send.elementHandle()
      await button.click({ trial: true })
      const bodies = area.root.locator(area.body).filter({ visible: true }).and(area.root.getByText(query.text, { exact: true }))
      const before = await bodies.count()
      return async () => {
        await verify()
        if (!await area.root.evaluate((el, previous) => el === previous, original) || await read() !== query.text ||
          await editor.locator('input:checked, [aria-checked=true]').count()) throw Error('editor changed')
        if (!await send.evaluate((el, prev) => el === prev, button)) throw Error('button changed')
        await button.click()
        await bodies.nth(before).waitFor()
        if (account(page) !== id || !await locate(page, id, query)) throw Error('target changed')
      }
    } })
  })
}

export function runInteraction(expected: string, query: Query, review?: Review) {
  return withSpacePage(async (page, id) => {
    if (id !== expected) return { status: 'account_mismatch' }
    page.setDefaultTimeout(8000)
    if (!query.postRef && !query.feedRef) await page.goto('https://user.qzone.qq.com/' + id + '/msgboard', { waitUntil: 'domcontentloaded' })
    return interact(page, id, query, review)
  })
}
