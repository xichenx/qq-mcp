import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { chromium } from 'playwright-core'

const temp = await mkdtemp(join(tmpdir(), 'qq-phone-confirm-'))
process.env.HOME = temp
const { approvalApp, approvalClient, approvalConfig } = await import('./adapters/web/approval-service.js')
const { localRegistry } = await import('./modules/qzone/local.js')
const { providers } = await import('./providers/index.js')
const { browserLocation } = await import('./providers/playwright/qzone.js')
test.after(() => rm(temp, { recursive: true, force: true }))

test('status reports native form capability independently of an expired or pending QQ login', async () => {
  for (const supported of [true, false]) {
    for (const pending of [true, false]) {
      const registry = localRegistry({ privateHost: true, env: { QZONE_ACCOUNT: '12345' },
        confirmation: { supported: () => supported, choose: async () => assert.fail('status cannot request confirmation') },
        provider: { ...providers,
          pendingLogin: () => pending ? { status: 'waiting_for_scan' } : undefined,
          withSession: async () => { assert.equal(pending, false); return { status: 'login_required' } },
          publish: async () => assert.fail('status cannot publish')
        }
      })
      assert.deepEqual(await registry.execute('qzone_status', {}), {
        status: pending ? 'waiting_for_scan' : 'login_required', formSupported: supported
      })
    }
  }
})

test('native confirmation precedes web fallback; cancellation and publish failures do not request web approval', async () => {
  const env = { QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1' }
  const args = { text: '原生确认完整正文' + '内容'.repeat(100), taskId: 'native-first', visibility: 'public', publish: true }
  let sends = 0
  let fallbacks = 0
  let forms = 0
  let choice: string | undefined = '仅自己可见'
  let supported = true
  let fail = false
  let publishStatus = 'published'
  const registry = localRegistry({ env, privateHost: true,
    confirmation: { supported: () => supported, choose: async (message, choices) => {
      forms++
      assert.ok(message.includes(args.text))
      assert.match(message, /2345/)
      assert.match(message, /native-first/)
      assert.deepEqual(choices, ['公开', 'QQ好友可见', '仅自己可见'])
      if (fail) throw Error('unsupported mobile form')
      return choice
    } },
    postApproval: async () => { fallbacks++; return { status: 'confirmation_required' } },
    provider: { ...providers, publish: async input => {
      sends++
      assert.equal(input.visibility, 'private')
      assert.equal(input.text, args.text)
      return { status: publishStatus }
    } }
  })
  assert.equal((await registry.execute('qzone_post', { ...args, publish: false })).status, 'preview')
  assert.equal(forms, 0)
  assert.deepEqual(await registry.execute('qzone_post', args), { status: 'published', visibility: 'private' })
  assert.equal(sends, 1)
  assert.equal(fallbacks, 0)
  choice = undefined
  assert.equal((await registry.execute('qzone_post', args)).status, 'cancelled')
  assert.equal(fallbacks, 0)
  assert.equal(sends, 1)
  fail = true
  assert.equal((await registry.execute('qzone_post', args)).status, 'confirmation_required')
  assert.equal(fallbacks, 1)
  supported = false
  assert.equal((await registry.execute('qzone_post', args)).status, 'confirmation_required')
  assert.equal(forms, 3)
  assert.equal(fallbacks, 2)
  assert.equal(sends, 1)
  supported = true
  fail = false
  choice = '仅自己可见'
  publishStatus = 'unknown'
  assert.equal((await registry.execute('qzone_post', args)).status, 'unknown')
  assert.equal(fallbacks, 2)
  assert.equal(sends, 2)
})

test('phone confirmation authenticates owner, binds draft, and grants exactly one private MCP publish', async t => {
  const app = express()
  const listener = app.listen(0, '127.0.0.1')
  t.after(() => listener.close())
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const ownerKey = randomBytes(32).toString('hex')
  const token = randomBytes(32).toString('hex')
  const env = { QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1',
    QZONE_APPROVAL_SERVICE_URL: origin, QZONE_APPROVAL_SERVICE_TOKEN: token,
    QZONE_APPROVAL_PUBLIC_URL: origin,
    QQ_MCP_APPROVAL_SHA256: createHash('sha256').update(ownerKey).digest('hex') }
  app.use(approvalApp(env))
  let sends = 0
  let forms = 0
  const registry = localRegistry({ env, privateHost: true, postApproval: approvalClient(env),
    confirmation: { supported: () => true, choose: async () => { forms++; throw Error('broken host form') } },
    provider: { ...providers, publish: async () => { sends++; return { status: 'published' } } }
  })
  const args = { text: '手机确认 <script>test</script>', taskId: 'phone-test', visibility: 'private', publish: true }
  const run = (input = args) => registry.execute('qzone_post', input) as unknown as Promise<Record<string, unknown>>
  const pending = await run()
  assert.equal(pending.status, 'confirmation_required')
  assert.equal(sends, 0)
  assert.doesNotMatch(JSON.stringify(pending), new RegExp(ownerKey + '|' + token))
  const url = String(pending.approvalUrl)
  const view = await (await fetch(url)).text()
  assert.match(view, /确认密钥/)
  assert.ok(!view.includes(args.text))
  const post = (fields: Record<string, string>, cookie = '', source = origin) => fetch(url, {
    method: 'POST', headers: { origin: source, cookie }, body: new URLSearchParams(fields)
  })
  assert.equal((await post({ secret: ownerKey }, '', 'https://evil.example')).status, 403)
  assert.equal((await post({ secret: 'wrong' })).status, 403)
  const login = await post({ secret: ownerKey })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  assert.match(login.headers.get('set-cookie')!, /HttpOnly/i)
  const details = await login.text()
  assert.match(details, /&lt;script&gt;test/)
  assert.match(details, /4706|2345/)
  const nonce = details.match(/name="nonce" value="([^"]+)"/)![1]
  assert.equal((await post({ nonce, action: 'allow', choice: 'private' })).status, 403)
  assert.equal((await post({ nonce, action: 'allow', choice: 'public' }, cookie)).status, 400)
  assert.equal((await post({ nonce, action: 'allow', choice: 'private' }, cookie)).status, 200)
  assert.equal((await run({ ...args, text: 'changed' })).status, 'approval_conflict')
  assert.equal((await run()).status, 'published')
  assert.equal(sends, 1)
  assert.equal(forms, 3)
  const again = await run()
  assert.equal(again.status, 'confirmation_required')
  assert.notEqual(again.approvalUrl, url)
  assert.equal((await fetch(url, { headers: { cookie } })).status, 410)
  const remembered = await (await fetch(String(again.approvalUrl), { headers: { cookie } })).text()
  assert.match(remembered, /核对说说/)
  assert.doesNotMatch(remembered, /name="secret"/)
  assert.equal(sends, 1)
  assert.equal((await fetch(origin + '/internal/requests', { method: 'POST' })).status, 403)
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true })
  const mobileArgs = { ...args, taskId: 'phone-browser' }
  const mobileRequest = await run(mobileArgs)
  await page.goto(String(mobileRequest.approvalUrl))
  await page.locator('input[name=secret]').fill(ownerKey)
  await page.getByRole('button', { name: '查看详情' }).click()
  assert.equal(await page.locator('pre').textContent(), args.text)
  assert.equal(await page.locator('input:checked').count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.getByLabel('仅自己可见').check()
  await page.getByRole('button', { name: '仅授权这一次' }).click()
  await page.getByText('已授权一次，尚未发布').waitFor()
  assert.equal(sends, 1)
  assert.equal((await run(mobileArgs)).status, 'published')
  assert.equal(sends, 2)
})

test('approval configuration fails closed and rejects remote internal endpoints', async () => {
  assert.equal(approvalClient({}), undefined)
  assert.throws(() => approvalConfig({ QZONE_APPROVAL_SERVICE_URL: 'https://external.example',
    QZONE_APPROVAL_SERVICE_TOKEN: 'x'.repeat(32) }))
  assert.throws(() => approvalClient({ QZONE_APPROVAL_SERVICE_TOKEN: 'short' }))
  assert.throws(() => approvalApp({ QZONE_APPROVAL_SERVICE_TOKEN: 'x'.repeat(32),
    QZONE_APPROVAL_PUBLIC_URL: 'http://public.example' }))
  const client = approvalClient({ QZONE_APPROVAL_SERVICE_TOKEN: 'x'.repeat(32),
    QZONE_APPROVAL_SERVICE_URL: 'http://127.0.0.1:1' })!
  assert.equal((await client({ text: 'test', taskId: 'missing', visibility: 'private' }))?.status, 'approval_unavailable')
})
