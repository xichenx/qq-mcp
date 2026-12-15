import { expectedAccount } from './core/profiles.js'
import { ensureLogin } from './providers/playwright/scan.js'

if (!/^\d+$/.test(expectedAccount() ?? '')) throw Error('Set QZONE_ACCOUNT before login')
if (process.stdout.isTTY) throw Error('Redirect stdout to a private PNG file')
const result = await ensureLogin(() => {}, async page => {
  const frame = page.frameLocator('#login_frame')
  const qr = frame.locator('#qrlogin_img, #qrlogin img').first()
  await qr.waitFor({ state: 'visible', timeout: 20000 })
  await qr.evaluate(async image => {
    if (!(image instanceof HTMLImageElement)) throw Error('Missing QR image')
    await image.decode()
  })
  process.stdout.write(await qr.screenshot({ type: 'png' }))
  console.error('请在本地查看 PNG 并用手机 QQ 扫码确认。若二维码过期，请等待退出后重试。')
})
console.error(result.status)
if (result.status !== 'ready') process.exitCode = 1
