import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import express from 'express'
import { mobileApproval } from './adapters/web/mobile.js'

test('browser review escapes content, supports rejection and expires pending and approved requests', async t => {
  const resource = new URL('https://qq.example/mcp')
  const secret = randomBytes(32).toString('hex')
  const hash = createHash('sha256').update(secret).digest('hex')
  assert.throws(() => mobileApproval(resource, '12345', 'invalid'))
  let clock = 1
  const mobile = mobileApproval(resource, '12345', hash, () => clock)
  const app = express()
  mobile.mount(app)
  const listener = app.listen(0, '127.0.0.1')
  t.after(() => { listener.close() })
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const data = { text: '</pre><button>hello</button>', visibility: 'private' as const, taskId: '<img>' }
  const request = () => new URL(String(mobile.request(data)?.approvalUrl)).pathname
  const post = (path: string, fields: Record<string, string>) =>
    fetch('http://127.0.0.1:' + address.port + path, {
      method: 'POST', headers: { origin: resource.origin }, body: new URLSearchParams(fields)
    })
  const first = request()
  clock += 600000
  assert.equal((await post(first, { secret })).status, 410)
  for (const action of ['deny', 'allow']) {
    const path = request()
    const html = await (await post(path, { secret })).text()
    assert.match(html, /&lt;img&gt;/)
    assert.ok(!html.includes(data.text))
    const nonce = html.match(/name="nonce" value="([^"]+)"/)?.[1]
    assert.ok(nonce)
    assert.equal((await post(path, { nonce, action, choice: 'private' })).status, 200)
    if (action === 'allow') clock += 600000
    assert.notEqual(request(), path)
  }
})

test('phone-sized browser explicitly selects scope before granting once', async t => {
  const app = express()
  const listener = app.listen(0, '127.0.0.1')
  t.after(() => { listener.close() })
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const secret = randomBytes(32).toString('hex')
  const resource = new URL('http://127.0.0.1:' + address.port + '/mcp')
  const mobile = mobileApproval(resource, '12345', createHash('sha256').update(secret).digest('hex'))
  mobile.mount(app)
  const input = { text: '手机确认测试\n仅自己可见', taskId: 'mobile', visibility: 'private' as const }
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true })
  page.setDefaultTimeout(8000)
  await page.goto(String(mobile.request(input)?.approvalUrl))
  await page.locator('input[name=secret]').fill(secret)
  await page.getByRole('button', { name: '查看详情' }).click()
  assert.equal(await page.locator('pre').textContent(), input.text)
  assert.equal(await page.locator('input:checked').count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByLabel('仅自己可见').check()
  await page.getByRole('button', { name: '仅授权这一次' }).click()
  await page.getByText('已授权一次，尚未发布').waitFor()
  assert.equal(mobile.request(input), undefined)
  assert.equal(mobile.request(input)?.status, 'confirmation_required')
})
