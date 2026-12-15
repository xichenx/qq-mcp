import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright-core'
import { z } from 'zod'
import type { Result } from './contracts.js'
import { taskId } from './post.js'
import { publish } from './publish.js'
import { account, withSpacePage } from './qzone.js'
import { recentInput } from './recent.js'
import { audience } from './approval.js'

export const feedInput = recentInput.extend({ author: z.string().trim().min(1).max(80).optional() })
export const likeInput = z.object({
  feedRef: z.string().regex(/^[0-9a-f]{64}$/), taskId, like: z.boolean().default(false)
}).strict()
type Query = z.infer<typeof feedInput> | z.infer<typeof likeInput>
type Approval = (summary: string, task: string) => Promise<Result | undefined>
type Target = { owner: string; key: string; author: string; text: string }

// Called inside the page. Re-check the exact card and button in the same JS turn as the click.
function inspect({ id, target }: { id: string; target?: Target }) {
  const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  const entries: (Target & { index: number; liked: boolean | null; time: string | null })[] = []
  const buttons: (HTMLElement | undefined)[] = []
  const all = Array.from(document.querySelectorAll<HTMLElement>('.f-single'))
  const cards = all.filter(visible).slice(0, 100)
  for (const card of cards) {
    if (card.parentElement?.closest('.f-single') || card.matches('.ad, .f-ad, [data-ad], [data-recommend]')) continue
    const top = (el: HTMLElement) => el.closest('.f-single') === card && visible(el) &&
      !el.closest('.f-comments,.comments-list,.comments-item,.f-comment,.f-reprint,.f-reply')
    const who = card.querySelector<HTMLAnchorElement>('.f-nick a[href], a.f-nick[href]')
    const body = card.querySelector<HTMLElement>('.f-info')
    if (!who || !body || !top(who) || !top(body)) continue
    const owner = /^https?:\/\/user\.qzone\.qq\.com\/(\d+)(?:[/?#]|$)/.exec(who.href)?.[1]
    if (!owner || owner === id || (card.dataset.uin && card.dataset.uin !== owner)) continue
    const app = card.dataset.appid || card.getAttribute('appid')
    const link = card.querySelector<HTMLAnchorElement>('.f-time a[href], a.f-time[href]')
    const mood = link?.href.match(/^https?:\/\/user\.qzone\.qq\.com\/(\d+)\/mood\/([^/?#]+)/)
    if ((app ? app !== '311' : !mood) || (mood && mood[1] !== owner)) continue
    const key = card.dataset.tid || mood?.[2]
    const author = who.innerText.trim()
    const text = body.innerText.trim()
    if (!key || !author || !text) continue
    if (target && (owner !== target.owner || key !== target.key || author !== target.author || text !== target.text)) continue
    const controls = Array.from(card.querySelectorAll<HTMLElement>('.qz_like_btn, .f-like, [data-action="like"]')).filter(top)
    const button = controls.length === 1 ? controls[0] : undefined
    let liked: boolean | null = null
    if (button && !button.matches(':disabled,[aria-disabled=true],.disabled') &&
        (!(button instanceof HTMLAnchorElement) || /^(#|javascript:void\(0\);?)?$/.test(button.getAttribute('href') ?? '')) &&
        (!button.dataset.uin || button.dataset.uin === owner) && (!button.dataset.tid || button.dataset.tid === key)) {
      const labels = [button.innerText.trim(), button.title, button.getAttribute('aria-label')]
      const flags = [button.getAttribute('aria-pressed'), button.dataset.islike, button.dataset.isliked]
      const yes = labels.some(v => v && /^(取消赞|取消点赞|已赞|已点赞)$/.test(v)) ||
        flags.some(v => v === 'true' || v === '1') || button.matches('.liked,.item-on,.is-liked')
      const off = flags.some(v => v === 'false' || v === '0')
      if (yes && !off) liked = true
      if (!yes && (off || labels.some(v => v === '赞' || v === '点赞'))) liked = false
    }
    entries.push({ index: all.indexOf(card), owner, key, author, text, liked,
      time: card.querySelector<HTMLElement>('.f-time')?.innerText.trim().slice(0, 50) || null })
    buttons.push(button)
  }
  if (target) {
    if (location.origin !== 'https://user.qzone.qq.com' || location.pathname.split('/')[1] !== id ||
        entries.length !== 1 || entries[0].liked !== false || !buttons[0]) throw Error('Like target changed')
    buttons[0].click()
  }
  return entries
}

function reference(id: string, row: Target) {
  return createHash('sha256').update(JSON.stringify(['feed', id, row.owner, row.key, row.author, row.text])).digest('hex')
}

// Resolve the opaque reference again on every operation. Never take a URL or DOM selector from the caller.
export async function locateFeed(page: Page, id: string, feedRef: string) {
  if (account(page) !== id) return
  await page.locator('.f-single:visible').first().waitFor({ timeout: 8000 })
  const rows = await page.evaluate(inspect, { id })
  const matches = rows.filter(row => reference(id, row) === feedRef)
  if (account(page) !== id || matches.length !== 1) return
  const { index, owner, key, author, text } = matches[0]
  const root = page.locator('.f-single').nth(index)
  return { root, owner, key, author, text }
}

export async function visitFeed(page: Page, id: string, query: Query, review?: Approval, root?: string) {
  if (account(page) !== id) return { status: 'account_mismatch' }
  await page.locator('.f-single:visible').first().waitFor({ timeout: 8000 })
  const snapshot = async () => {
    const entries = await page.evaluate(inspect, { id })
    if (account(page) !== id) throw Error('account changed')
    return entries
  }
  const rows = await snapshot()
  const summary = (row: typeof rows[number]) => ({
    feedRef: reference(id, row), author: row.author.slice(0, 80), text: row.text.slice(0, 500),
    truncated: row.text.length > 500, liked: row.liked
  })
  if (!('feedRef' in query)) {
    if (!rows.length) return { status: 'no_verified_posts' }
    const items = rows.filter(r => (!query.author || r.author === query.author) &&
      (!query.keyword || r.text.toLowerCase().includes(query.keyword.toLowerCase())))
      .slice(0, query.limit).map(r => ({ ...summary(r), time: r.time }))
    return { status: 'ready', scope: 'loaded_feed', items }
  }
  const lookup = (items: typeof rows) => {
    const matches = items.filter(r => reference(id, r) === query.feedRef)
    return matches.length === 1 ? matches[0] : undefined
  }
  const row = lookup(rows)
  if (!row) return { status: 'target_unavailable' }
  const detail = { action: '点赞', ...summary(row), audience }
  if (!query.like) return { status: 'preview', ...detail }
  if (row.liked) return { status: 'already_liked' }
  if (row.liked !== false) return { status: 'like_state_unknown' }
  if (!review) return { status: 'confirmation_required' }
  const pending = await review(JSON.stringify(detail, null, 2), query.taskId)
  if (pending) return pending
  const latest = lookup(await snapshot())
  if (!latest) return { status: 'target_unavailable' }
  if (latest.liked !== false) return { status: latest.liked ? 'already_liked' : 'like_state_unknown' }

  const { owner, key, author, text } = row
  const result = await publish({ taskId: 'like/' + query.feedRef + '/' + query.taskId }, { root, expected: id,
    session: run => run({ id, prepare: async () => async () => {
      await page.evaluate(inspect, { id, target: { owner, key, author, text } })
      for (let i = 0; i < 20; i++) {
        await delay(250)
        if (lookup(await snapshot())?.liked === true) return
      }
      throw Error('Like not confirmed')
    } })
  })
  if (result.status === 'published') return { status: 'liked', feedRef: query.feedRef }
  if (result.status === 'already_published') return { status: 'already_processed', message: '该任务已有成功回执，请手动核对当前状态。' }
  return result
}

export function runFeed(expected: string, query: Query, review?: Approval) {
  return withSpacePage(async (page, id) => id === expected
    ? visitFeed(page, id, query, review) : { status: 'account_mismatch' })
}
