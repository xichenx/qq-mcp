import { expectedAccount, profileName } from '../../core/profiles.js'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { openBrowser, sessionPage, landing, composer, account, withSession, home, ensureComposer } from './qzone.js'
import type { Result } from '../../core/contracts.js'

const owner = join(home, 'private-account')
export async function loadOwner() {
  if (expectedAccount()) return
  try {
    const id = await readFile(owner, 'utf8')
    if (!/^\d+$/.test(id)) throw Error('Invalid account binding')
    process.env.QZONE_ACCOUNT = id
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

async function verifyOwner(id: string, bind: boolean) {
  if (bind && !expectedAccount()) {
    try {
      await writeFile(owner, id, { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if (!(e instanceof Error) || !('code' in e) || e.code !== 'EEXIST') throw e
    }
    await loadOwner()
  }
  return { status: !expectedAccount() ? 'account_required'
    : expectedAccount() === id ? 'ready' : 'account_mismatch', suffix: id.slice(-4) }
}

export function checkLogin(bind = false) {
  return withSession(({ id }) => verifyOwner(id, bind), undefined, true)
}

export async function ensureLogin(onScan: () => void, showLogin?: (page: import('playwright-core').Page) => Promise<void>,
  check = () => checkLogin(true), open = scan): Promise<Result> {
  const result = await check()
  if (result.status !== 'login_required') return result
  onScan()
  return open(showLogin)
}

async function scan(showLogin?: (page: import('playwright-core').Page) => Promise<void>): Promise<Result> {
  const browser = await openBrowser(!!showLogin)
  let id: string | undefined
  try {
    const page = await sessionPage(browser)
    await page.goto(landing, { waitUntil: 'domcontentloaded', timeout: 30000 })
    if (!showLogin) await page.bringToFront()
    if (showLogin && !account(page)) await showLogin(page)
    const deadline = Date.now() + 300000
    const navigated = new WeakSet<import('playwright-core').Page>()
    while (!id && Date.now() < deadline) {
      if (!browser.pages().length) return { status: 'cancelled' }
      for (const tab of browser.pages()) {
        if (!account(tab)) continue
        if (!navigated.has(tab)) { navigated.add(tab); await ensureComposer(tab) }
        if (!await tab.locator(composer).filter({ visible: true }).last().isVisible().catch(() => false)) continue
        await tab.waitForLoadState('load', { timeout: 8000 }).catch(() => {})
        await delay(2500)
        id = account(tab)
        break
      }
      if (!id) await delay(750)
    }
  } finally {
    await browser.close()
  }
  if (!id) return { status: 'login_timeout' }
  return withSession(async session => {
    if (session.id !== id) return { status: 'account_mismatch' }
    return verifyOwner(session.id, true)
  })
}

export function loginController(run: (onScan: () => void) => Promise<Result> = ensureLogin) {
  let pending = false
  let last: Result = { status: 'not_started' }
  return {
    get pending() { return pending },
    status() { return last },
    start() {
      if (pending) return last
      pending = true
      last = { status: 'checking_session', message: '正在复查已有登录，请通过 qzone_login_status 查询。此时无需扫码。' }
      void run(() => {
        last = { status: 'waiting_for_scan', message: '请用手机 QQ 扫描执行电脑上 QQ 空间的二维码，保持窗口打开。通过 qzone_login_status 查看结果。' }
      }).then(result => { last = result }, () => {
        last = { status: 'login_failed', message: '请检查执行机桌面、专用浏览器是否被占用和 QQ 网络连接。' }
      }).finally(() => {
        pending = false
        console.error(JSON.stringify({ event: 'qzone_login', status: last.status }))
      })
      return last
    }
  }
}
const controllers = new Map<string, ReturnType<typeof loginController>>()
export function currentLogin() {
  const key = profileName()
  if (!controllers.has(key)) controllers.set(key, loginController())
  return controllers.get(key)!
}
