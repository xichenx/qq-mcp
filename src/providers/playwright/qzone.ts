import type { BrowserContext, Page } from 'playwright-core'
import type { Options, Result, SessionHandler } from '../../core/contracts.js'
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { browserRoot, expectedAccount } from '../../core/profiles.js'
import { join } from 'node:path'
import { postedCards, postKeys } from './post-receipt.js'

export { home } from '../../core/profiles.js'
export const landing = 'https://qzone.qq.com/'

export function browserLocation() {
  return process.env.QZONE_BROWSER_PATH ? { executablePath: process.env.QZONE_BROWSER_PATH }
    : { channel: process.env.QZONE_BROWSER || 'chrome' }
}

export async function openBrowser(headless: boolean) {
  const home = browserRoot()
  await mkdir(home, { recursive: true, mode: 0o700 })
  return chromium.launchPersistentContext(join(home, 'chrome'), {
    ...browserLocation(),
    headless, timeout: 15000,
    args: ['--restore-last-session']
  })
}

export async function sessionPage(browser: BrowserContext, startUrl = landing) {
  const tabs = browser.pages()
  // Preserve the restored tab's sessionStorage, but never trust stale content.
  // Callers always navigate back through the official landing page.
  const page = tabs.find(tab => account(tab)) ?? tabs.find(tab => tab.url().startsWith(startUrl))
    ?? await browser.newPage()
  await Promise.all(tabs.filter(tab => tab !== page).map(tab => tab.close().catch(() => {})))
  return page
}

export function account(page: Page) {
  return /^https:\/\/user\.qzone\.qq\.com\/(\d+)(?:[/?#]|$)/.exec(page.url())?.[1]
}

export const composer = '#QM_Mood_Poster_Inner, #QM_Mood_Poster'

// QQ may restore the own-homepage view, whose comment inputs are not a post composer.
// Follow only the official personal-center link for the same account.
export async function ensureComposer(page: Page, timeout = 12000) {
  const box = () => page.locator(composer).filter({ visible: true }).last()
  const wait = async (duration: number) => {
    try { await box().waitFor({ state: 'visible', timeout: duration }); return true }
    catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error
      return false
    }
  }
  if (await wait(Math.min(1500, timeout))) return true
  const id = account(page)
  if (!id) return wait(timeout)
  if (expectedAccount() && expectedAccount() !== id) return false
  const href = await page.locator('a#aIcenter').getAttribute('href', { timeout: 1000 }).catch(() => null)
  if (href) {
    const center = new URL(href, page.url())
    if (center.origin === 'https://user.qzone.qq.com' && center.pathname === '/' + id + '/infocenter') {
      await page.goto(center.origin + center.pathname, { waitUntil: 'domcontentloaded', timeout: 20000 })
    }
  }
  return wait(timeout)
}

const ranges = { private: '仅自己可见', friends: 'QQ好友可见', public: '所有人可见' }

export async function prepare(page: Page, text: string, { visibility = 'public', files = [], video, stillAuthorized }: Options = {}) {
  page.setDefaultTimeout(10000)
  const box = page.locator(composer).filter({ visible: true }).last()
  const editor = box.locator('[contenteditable="true"]:visible, textarea:visible')
  const audience = box.locator('a.audience')
  const read = () => editor.evaluate(el => (el instanceof HTMLTextAreaElement ? el.value : el instanceof HTMLElement ? el.innerText : '').replaceAll('\r\n', '\n'))
  const media = box.locator('.thumbnail:visible, .video-cube:visible')
  const label = ranges[visibility]
  if (!label) throw Error('invalid visibility')
  await editor.click()
  await audience.waitFor()
  // QQ can restore a text draft after the privacy menu opens. Only reuse
  // identical plain text, without attachments or embedded mentions.
  const inspectDraft = async () => {
    const current = await read()
    if (await media.count() || (current.trim() && (current !== text ||
      await editor.locator('a,img,video,[contenteditable=false]').count()))) throw Error('existing draft')
    return current
  }
  await inspectDraft()
  if ((await audience.innerText()).trim() !== label) {
    const choice = page.locator('span.icon-txt:visible').filter({ hasText: new RegExp('^' + label + '$') })
    // The composer can appear before QQ attaches the mouseenter handler.
    // Re-enter the trigger if the first hover was lost. Clicking a late menu toggles it closed.
    for (const timeout of [1500, 3000, 4500]) {
      if (await choice.isVisible()) break
      await editor.hover()
      await audience.hover()
      try {
        await choice.waitFor({ state: 'visible', timeout })
        break
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error
      }
    }
    if (!await choice.isVisible()) await audience.click()
    await choice.click()
    await audience.filter({ hasText: new RegExp('^' + label + '$') }).waitFor({ timeout: 3000 })
    await editor.click()
  }
  async function guard() {
    if (stillAuthorized && !await stillAuthorized()) throw Error('schedule authorization changed')
    if ((await audience.innerText()).trim() !== label) throw Error('visibility mismatch')
    const sync = box.locator('a.sync-qq')
    if (!await sync.evaluate(e => e.className.trim() === 'sync-qq evt_click' &&
      e.firstElementChild?.className === 'icon icon-qq' && e.parentElement?.className === 'sync-nuts')) {
      throw Error('unexpected signature sync')
    }
  }
  await guard()
  if (await inspectDraft() !== text) await editor.fill(text)
  const button = box.locator('a.btn-post').filter({ hasText: /^发\s*表$/ })
  const matching = (nodes: Element[], value: string) => nodes.filter(node =>
    node instanceof HTMLElement && node.innerText.trim() === value && node.getClientRects().length).length
  const before = await page.locator('.f-single .f-info').evaluateAll(matching, text)
  const owner = account(page)
  const beforeKeys = await page.evaluate(postKeys)
  const photos = box.locator('.thumbnail:visible img')
  const clip = box.locator('.video-cube:visible .video-title')
  async function verify() {
    await guard()
    if (await read() !== text) throw Error('content mismatch')
    if (await media.count() !== files.length) throw Error('attachment count mismatch')
    if (video) {
      if (!(await clip.innerText()).trim()) throw Error('missing video')
    } else if (files.length && !await photos.evaluateAll((es, n) =>
      es.length === n && es.every(e => e instanceof HTMLImageElement && e.complete && e.naturalWidth > 0), files.length)) {
      throw Error('missing images')
    }
    if (await box.getByText(/上传失败|正在上传|上传中|上传错误/).filter({ visible: true }).count()) {
      throw Error('upload incomplete')
    }
  }
  return async () => {
    // Run uploads after the task receipt has been reserved.
    if (files.length) {
      if (video) {
        await box.locator('a.other').click()
        await box.getByText('视频', { exact: true }).filter({ visible: true }).click()
      }
      const input = box.locator(video ? 'input[accept*="video"]' : 'input[accept*="image"]')
      await guard()
      if (await inspectDraft() !== text) throw Error('content mismatch')
      await input.setInputFiles(files)
      await (video ? clip : photos.nth(files.length - 1)).waitFor({ timeout: 30000 })
      await box.getByText(/正在上传|上传中/).filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 30000 })
    }
    await button.click({ trial: true })
    await verify()
    const since = Math.floor(Date.now() / 1000) - 2
    await button.click()
    // Leave the composer open while QQ finishes sending media.
    const handle = await page.waitForFunction(({ text, before }) => {
      const entries = [...document.querySelectorAll('.f-single .f-info')].filter(node =>
        node instanceof HTMLElement && node.innerText.trim() === text && node.getClientRects().length)
      return entries.length > before && entries[0].closest('.f-single')
    }, { text, before }, { timeout: 35000 }).catch(async error => {
      if (!(error instanceof Error) || error.name !== 'TimeoutError' || !owner || account(page) !== owner) throw error
      // Never click again. A fresh page can show a post absent from the immediate feed.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 })
      if (account(page) !== owner) throw Error('account changed')
      const ids = await page.waitForFunction(postedCards, {
        owner, text, since, before: beforeKeys
      }, { timeout: 10000 })
      const values = await ids.jsonValue()
      await ids.dispose()
      if (account(page) !== owner) throw Error('account changed')
      if (!values) throw Error('posted entry missing')
      const id = values[0]
      return page.locator('[id=' + JSON.stringify(id) + ']').elementHandle()
    })
    const latest = handle && ('asElement' in handle ? handle.asElement() : handle)
    if (!latest) throw Error('posted entry missing')
    if (visibility === 'private') await latest.waitForSelector('[title="仅自己可见"]', { state: 'attached' })
    if (video) {
      await latest.waitForSelector('.f-single-content :is(video,[class*=video],[class*=play])')
    } else if (files.length) {
      if ((await latest.$$('.f-single-content img')).length < files.length) throw Error('missing posted images')
    }
  }
}

type Prepare = (page: Page, text: string, settings: Options) => Promise<() => Promise<void>>

export async function withSession(run: SessionHandler, prepareEntry: Prepare = prepare, headless = process.env.QZONE_HEADLESS !== '0') {
  return withSpacePage((page, id) => run({
    id,
    prepare: async (text, settings) => {
      const click = await prepareEntry(page, text, settings)
      return async () => {
        if (account(page) !== id) throw Error('account changed')
        await click()
      }
    }
  }), headless)
}

export async function withSpacePage(run: (page: Page, id: string) => Promise<Result>, headless = process.env.QZONE_HEADLESS !== '0') {
  const browser = await openBrowser(headless)
  try {
    const page = await sessionPage(browser)
    await page.goto(landing, { waitUntil: 'domcontentloaded', timeout: 20000 })
    const owner = account(page)
    if (owner && expectedAccount() && owner !== expectedAccount()) return { status: 'account_mismatch', suffix: owner.slice(-4) }
    if (!await ensureComposer(page)) {
      const login = await page.locator('#login_frame:visible, #login_div:visible').count()
      const frames = await Promise.all(page.frames().map(async frame => ({
        main: frame === page.mainFrame(),
        posters: await frame.locator(composer).count().catch(() => 0),
        visiblePosters: await frame.locator(composer).filter({ visible: true }).count().catch(() => 0),
        editors: await frame.locator('textarea:visible, [contenteditable="true"]:visible').count().catch(() => 0)
      })))
      return { status: login ? 'login_required' : 'composer_missing', personalSpace: !!account(page), composerDiagnostics: frames }
    }
    const id = account(page)
    if (!id) throw Error('no personal space')
    return await run(page, id)
  } finally {
    await browser.close().catch(() => {})
  }
}
