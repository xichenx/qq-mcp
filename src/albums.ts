import { z } from 'zod'
import type { Frame, Page } from 'playwright-core'
import { range, type Visibility } from './contracts.js'
import { taskId } from './post.js'
import { account, withSpacePage } from './qzone.js'

const limit = z.number().int().min(1).max(50).default(20)
const title = z.string().trim().min(1).max(100)
export const albumsInput = z.object({ keyword: title.optional(), limit }).strict()
export const photosInput = z.object({ album: title, limit }).strict()
export const createInput = z.object({
  name: title.max(30).regex(/^[^\p{Cc}\p{Cf}]+$/u), visibility: range, taskId,
  create: z.boolean().default(false)
}).strict()
type Query = z.infer<typeof albumsInput> | z.infer<typeof photosInput> | z.infer<typeof createInput>
const cards = '.js-album-item:visible, .album-item:visible, [data-album-id]:visible'
const heading = '.js-album-name, .album-name, .album-title'
const labels = {
  public: /^(公开|所有人可见|所有人可看)$/,
  friends: /^(QQ好友可见|QQ好友可看|好友可见)$/,
  private: /^(仅自己可见|仅自己可看|仅主人可见)$/
}

function trusted(frame: Frame, id: string) {
  const page = frame.page()
  if (frame.isDetached() || account(page) !== id || new URL(page.url()).pathname.split('/')[2] !== 'photo') return false
  const url = new URL(frame.url())
  if (url.protocol !== 'https:' || !/^(?:[\w-]+\.)*(?:qzone|photo)\.qq\.com$/.test(url.hostname)) return false
  return ['hostUin', 'hostuin', 'uin'].every(k => url.searchParams.getAll(k).every(value => value === id))
}

async function createAlbum(frame: Frame, id: string, name: string, visibility: Visibility) {
  const button = frame.getByText(/^(创建相册|新建相册)$/).filter({ visible: true })
  await button.click()
  const dialog = frame.locator('[role=dialog]:visible, .mod-dialog:visible, .ui-dialog:visible')
    .filter({ hasText: /创建相册|新建相册/ })
  const input = dialog.locator('input[name=albumname], input[name=albumName], input[placeholder*="相册名"]')
  await input.fill(name)
  const choice = dialog.getByRole('radio', { name: labels[visibility] })
  await choice.check()
  const submit = dialog.getByRole('button', { name: /^(确定|创建|保存)$/ })
  await submit.click({ trial: true })
  if (!trusted(frame, id) || await input.inputValue() !== name || !await choice.isChecked() ||
      await dialog.getByRole('radio', { checked: true }).count() !== 1 ||
      await dialog.locator('input[type=checkbox]:checked, [role=checkbox][aria-checked=true]').count()) {
    return { status: 'settings_unverified' }
  }
  try {
    await submit.click()
    await dialog.waitFor({ state: 'hidden' })
    const created = frame.locator(cards).filter({ has: frame.getByText(name, { exact: true }) })
    await created.locator(heading).waitFor()
    if (trusted(frame, id) && (await created.locator(heading).innerText()).trim() === name) {
      return { status: 'created', name, visibility }
    }
  } catch { /* A click may already have reached QQ. */ }
  return { status: 'unknown', message: '请手动检查相册，禁止自动重试。' }
}

export async function inspectAlbums(frame: Frame, id: string, query: Query) {
  if (!trusted(frame, id)) return { status: 'account_mismatch' }
  const items = frame.locator(cards)
  const empty = frame.getByText(/^(暂无相册|还没有相册|暂无任何相册)$/).filter({ visible: true })
  await items.or(empty).first().waitFor()
  const entries = await items.evaluateAll((nodes, selector) => nodes.slice(0, 200).map((node, index) => ({
    index, name: node.querySelector<HTMLElement>(selector)?.innerText.trim().slice(0, 101),
    count: node.querySelector<HTMLElement>('.photo-count, .js-photo-count')?.innerText.trim().match(/^\d+/)?.[0]
  })), heading)
  if (!trusted(frame, id)) return { status: 'account_mismatch' }
  if (entries.some(e => !e.name || e.name.length > 100) || (!entries.length && !await empty.count())) {
    return { status: 'album_layout_unknown' }
  }
  if ('album' in query || 'name' in query) {
    const name = 'album' in query ? query.album : query.name
    const matches = entries.filter(e => e.name === name)
    if ('name' in query) {
      if (!query.create) return { status: 'preview', name, visibility: query.visibility }
      if (matches.length) return { status: 'album_exists' }
      if (await items.count() > entries.length) return { status: 'incomplete_list' }
      return createAlbum(frame, id, name, query.visibility)
    }
    if (matches.length !== 1) return { status: matches.length ? 'ambiguous_album' : 'album_not_loaded' }
    const link = items.nth(matches[0].index).locator(heading)
    if ((await link.innerText()).trim() !== name) return { status: 'album_changed' }
    await link.click()
    const current = frame.locator('.js-current-album-name:visible, .album-detail h1:visible')
    await current.waitFor()
    const photos = frame.locator('.js-photo-item:visible, .photo-item:visible')
    await photos.or(frame.getByText(/^(暂无照片|还没有照片)$/)).first().waitFor()
    const names = await photos.evaluateAll((nodes, limit) => nodes.slice(0, limit).map((n, i) => ({
      position: i + 1, name: (n.querySelector<HTMLElement>('.photo-name, .js-photo-name')?.innerText ||
        n.querySelector('img')?.alt || '').trim().slice(0, 100) || null
    })), query.limit)
    if (!trusted(frame, id) || (await current.innerText()).trim() !== name) return { status: 'album_changed' }
    return { status: 'ready', scope: 'loaded', album: name, photos: names }
  }
  const albums = entries.filter(e => !query.keyword || e.name!.toLowerCase().includes(query.keyword.toLowerCase()))
    .slice(0, query.limit).map(e => ({ name: e.name, count: e.count ? Number(e.count) : null }))
  return { status: 'ready', scope: 'loaded', albums }
}

export function runAlbum(id: string, query: Query) {
  return withSpacePage(async (page: Page, actual) => {
    if (actual !== id || !/^\d+$/.test(id)) return { status: 'account_mismatch' }
    page.setDefaultTimeout(10000)
    await page.goto('https://user.qzone.qq.com/' + id + '/photo', { waitUntil: 'domcontentloaded' })
    if (account(page) !== id) return { status: 'account_mismatch' }
    const iframe = page.locator('iframe#tphoto, iframe[name=tphoto], iframe#app_canvas_frame')
    await iframe.waitFor()
    const frame = await (await iframe.elementHandle())?.contentFrame()
    if (!frame) return { status: 'album_layout_unknown' }
    await frame.waitForURL(url => url.protocol === 'https:')
    return inspectAlbums(frame, id, query)
  })
}
