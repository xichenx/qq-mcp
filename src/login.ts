import type { Page } from 'playwright-core'
import { openBrowser, sessionPage, landing, composer, account, ensureComposer } from './providers/playwright/qzone.js'

import { checkLogin } from './providers/playwright/scan.js'
import { expectedAccount } from './core/profiles.js'

const current = await checkLogin()
if (current.status === 'login_required' || current.status === 'account_mismatch') await interactiveLogin()
else {
  console.log('qzone_status', current)
  if (current.status === 'account_required') console.log('已有登录，无需扫码。请设置 QZONE_ACCOUNT 校验账号。')
  else if (current.status !== 'ready') process.exitCode = 1
}

async function interactiveLogin() {
  const browser = await openBrowser(false)
  let verified = false
  try {
    const page = await sessionPage(browser)
    console.log('请扫码登录，若有自动登录选项可按需勾选。检测到个人空间发表框后会自动关闭并复查，请保持窗口打开。')
    // Chrome on macOS may remain running after the last window closes.
    const closed = new Promise<void>(resolve => {
      const watch = (tab: Page) => tab.once('close', () => {
        if (!browser.pages().length) resolve()
      })
      browser.pages().forEach(watch)
      browser.on('page', watch)
      browser.once('close', () => resolve())
    })
    await page.goto(landing, { waitUntil: 'domcontentloaded' })
    await page.bringToFront()
    let inSpace = false
    let warned = false
    const navigated = new WeakSet<Page>()
    while (browser.pages().length && !verified) {
      for (const tab of browser.pages()) {
        if (!account(tab)) continue
        if (expectedAccount() && account(tab) !== expectedAccount()) {
          if (!warned) console.log('当前登录账号与绑定账号不一致。请在专用窗口手动切换账号，绑定不会被覆盖，窗口将保持打开。')
          warned = true
          continue
        }
        if (!inSpace) console.log('已进入个人空间，正在检查发表框。')
        inSpace = true
        if (!navigated.has(tab)) { navigated.add(tab); await ensureComposer(tab) }
        if (await tab.locator(composer).filter({ visible: true }).last().isVisible().catch(() => false)) {
          await tab.waitForLoadState('load', { timeout: 8000 }).catch(() => {})
          await new Promise(resolve => setTimeout(resolve, 2500))
          verified = true
          break
        }
      }
      if (!verified) await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 750))])
    }
    if (verified) console.log('扫码窗口检查通过，正在重启浏览器复查。')
    else console.log(inSpace ? '关闭前未检测到发表框。' : '关闭前未检测到个人空间。')
  } finally {
    await browser.close()
  }
  if (verified) await import('./check.js')
}
