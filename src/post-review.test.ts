import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { chromium } from 'playwright-core'

const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-inline-review-'))
test.after(() => rm(home, { recursive: true, force: true }))
const { registerPostReview, reviewUri, reviewLifetime } = await import('./adapters/mcp/post-review.js')
const { profiles, expectedAccount } = await import('./core/profiles.js')
const { providers } = await import('./providers/index.js')
const { browserLocation } = await import('./providers/playwright/qzone.js')

test('inline confirmation binds the owner and draft, hides tokens from the model, and publishes once only after a scope choice', async t => {
  const env = { QZONE_MEDIA_DIR: home, QZONE_ALLOW_PUBLISH: '1', QZONE_ACCOUNT: '12345', QZONE_PROFILES: '{"work":"67890"}' }
  const png = (color: string) => sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).png().toBuffer()
  const first = await png('red')
  await writeFile(join(home, 'one.png'), first)
  await writeFile(join(home, 'two.png'), await png('green'))
  let sentFiles: string[] = []
  let sends = 0
  let time = Date.now()
  const connect = async () => {
    const server = new McpServer({ name: 'test', version: '1' })
    const client = new Client({ name: 'test-no-elicitation', version: '1' })
    registerPostReview(server, profiles(env), { env, provider: { ...providers,
      withSession: async run => run({ id: expectedAccount()!, prepare: async () => assert.fail('unexpected editor') }),
      publish: async input => {
        sends++
        assert.equal(expectedAccount(), '67890')
        if (input.taskId === 'images') {
          assert.equal(input.text, '新的正文')
          sentFiles = input.files!
          assert.equal(sentFiles.length, 2)
          assert.equal((await sharp(sentFiles[0]).stats()).dominant.b > 200, true)
          assert.equal((await sharp(sentFiles[1]).stats()).dominant.r > 200, true)
        } else assert.equal(input.text, '完整正文 <script>alert(1)</script>')
        assert.equal(input.visibility, 'private')
        return { status: 'published' }
      }
    } }, () => time)
    const [left, right] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(left), client.connect(right)])
    t.after(() => client.close())
    return client
  }
  const client = await connect()
  const submitClient = await connect()
  const tools = (await client.listTools()).tools
  assert.equal(tools.find(tool => tool.name === 'qzone_post_review')?._meta?.['openai/outputTemplate'], reviewUri)
  assert.deepEqual((tools.find(tool => tool.name === 'qzone_post_review_submit')?._meta?.ui as { visibility: string[] }).visibility, ['app'])
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
  const args = { text: '完整正文 <script>alert(1)</script>', taskId: 'one', visibility: 'private', profile: 'work' }
  const review = await call('qzone_post_review', args)
  const token = (review._meta!.qqPostReview as { token: string }).token
  const status = (value: Awaited<ReturnType<typeof call>>) => (value.structuredContent as { status: string }).status
  const submit = (extra: Record<string, unknown>) => call('qzone_post_review_submit', { token, ...extra })
  assert.equal(status(review), 'confirmation_required')
  assert.equal(review.isError, false)
  assert.equal(sends, 0)
  assert.ok(!JSON.stringify(review.content).includes(token))
  assert.ok(!JSON.stringify(review.structuredContent).includes(token))
  assert.equal(status(await submit({ token: 'a'.repeat(64), action: 'confirm', visibility: 'private' })), 'approval_expired')
  assert.equal(status(await submit({ action: 'confirm' })), 'confirmation_required')
  assert.equal(status(await call('qzone_post_review', { ...args, text: 'changed' })), 'approval_conflict')
  const html = (await client.readResource({ uri: reviewUri })).contents[0]
  assert.ok('text' in html)
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true })
  // A real iframe + the standard UI handshake exercise the same bundled component used in ChatGPT.
  page.setDefaultTimeout(6000)
  await page.exposeFunction('submitReview', async (name: string, input: Record<string, unknown>) =>
    submitClient.callTool({ name, arguments: input }))
  const mount = async (review: Awaited<ReturnType<typeof call>>, loseResponse = false) => {
    await page.goto('about:blank')
    await page.setContent('<iframe title="review" style="width:100%;height:780px;border:0"></iframe>')
    await page.evaluate(({ html, review, loseResponse }) => {
      const frame = document.querySelector('iframe')!
      const rpc = (message: unknown) => frame.contentWindow!.postMessage(message, '*')
      window.addEventListener('message', async event => {
        if (event.source !== frame.contentWindow) return
        const message = event.data
        if (message.method === 'ui/initialize') {
          rpc({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion,
            hostInfo: { name: 'test-host', version: '1' }, hostCapabilities: { serverTools: {} }, hostContext: { theme: 'light', displayMode: 'inline' } } })
        } else if (message.method === 'ui/notifications/initialized') {
          rpc({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review })
        } else if (message.method === 'tools/call') {
          const result = await (window as unknown as { submitReview: (name: string, input: unknown) => Promise<unknown> }).submitReview(message.params.name, message.params.arguments)
          if (loseResponse && message.params.name === 'qzone_post_review_submit') {
            rpc({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'response lost' } })
          } else rpc({ jsonrpc: '2.0', id: message.id, result })
        }
      })
      frame.srcdoc = html
    }, { html: String(html.text), review, loseResponse })
  }
  await mount(review)
  const card = page.frameLocator('iframe')
  await card.getByText(args.text, { exact: true }).waitFor()
  assert.equal(await card.locator('input:checked').count(), 0)
  assert.equal(await card.locator('#confirm').isDisabled(), true)
  assert.ok(await card.locator('main').evaluate(el => {
    const box = el.getBoundingClientRect()
    return el.querySelector('header')!.getBoundingClientRect().top - box.top >= 20 &&
      box.bottom - el.querySelector('footer')!.getBoundingClientRect().bottom >= 24
  }))
  assert.equal(await card.locator('body').evaluate(el => el.scrollWidth <= innerWidth), true)
  assert.equal(sends, 0)
  await card.getByLabel('仅自己可见').check()
  await card.getByRole('button', { name: '确认发布' }).click()
  await card.getByText(/发布成功。回执：published/).waitFor()
  assert.equal(sends, 1)
  assert.equal(status(await submit({ action: 'confirm', visibility: 'private' })), 'published')
  assert.equal(status(await submit({ action: 'confirm', visibility: 'public' })), 'approval_conflict')
  assert.equal(sends, 1)
  const cancelled = await call('qzone_post_review', { ...args, taskId: 'cancel' })
  const cancelledToken = (cancelled._meta!.qqPostReview as { token: string }).token
  assert.equal(status(await submit({ token: cancelledToken, action: 'cancel' })), 'cancelled')
  assert.equal(status(await submit({ token: cancelledToken, action: 'confirm', visibility: 'private' })), 'approval_conflict')
  const query = (taskId: string, profile = 'work') => call('qzone_post_receipt', { taskId, profile })
  assert.equal(status(await query('one')), 'published')
  assert.equal(status(await query('one', 'default')), 'no_receipt')
  assert.equal(status(await query('cancel')), 'cancelled')
  const imageArgs = { ...args, taskId: 'images', photos: ['one.png'], photoChoices: ['two.png'] }
  const imageReview = await call('qzone_post_review', imageArgs)
  assert.equal(status(imageReview), 'confirmation_required')
  assert.ok(!JSON.stringify(imageReview.structuredContent).includes('one.png'))
  assert.ok(!JSON.stringify(imageReview.content).includes('base64'))
  const imageToken = (imageReview._meta!.qqPostReview as { token: string }).token
  await mount(imageReview, true)
  await card.locator('#grid img').first().waitFor()
  await card.getByRole('button', { name: '编辑图文', disabled: false }).click()
  assert.equal(await card.locator('#grid img').count(), 1)
  assert.ok(await card.locator('.mark').evaluate(el => el.clientHeight > 0 && el.clientHeight <= 44))
  assert.ok(await card.locator('#choices button').evaluate(el => el.clientWidth > 0 && el.clientWidth <= innerWidth / 3 && Math.abs(el.clientWidth - el.clientHeight) <= 1))
  await card.getByAltText('添加图片 2').click()
  assert.equal(await card.locator('#grid img').count(), 2)
  await card.getByLabel('说说正文').fill('新的正文')
  assert.equal(await card.locator('form').isVisible(), false)
  await card.locator('input[type=file]').setInputFiles({ name: 'blue.png', mimeType: 'image/png', buffer: await png('blue') })
  await card.getByText(/照片已加入/).waitFor()
  await card.getByRole('button', { name: '前移' }).click()
  await card.getByRole('button', { name: '前移' }).click()
  await card.getByAltText('配图 3').click()
  await card.getByRole('button', { name: '删除' }).click()
  await card.getByRole('button', { name: '预览说说' }).click()
  assert.equal(await card.locator('#grid img').count(), 2)
  assert.equal(await card.locator('#text').textContent(), '新的正文')
  assert.equal(await card.locator('#selection').textContent(), '已编辑 · 已选 2 张图片')
  await card.getByAltText('配图 1').click()
  assert.equal(await card.locator('#large').isVisible(), true)
  await card.getByRole('button', { name: '关闭大图' }).click()
  await card.getByLabel('公开').check()
  await card.getByRole('button', { name: '编辑图文' }).click()
  await card.getByRole('button', { name: '预览说说' }).click()
  assert.equal(await card.locator('input:checked').count(), 0)
  await card.getByLabel('仅自己可见').check()
  await card.getByRole('button', { name: '确认发布' }).click()
  await card.getByText(/未取得回执/).waitFor()
  assert.equal(await card.locator('#confirm').isDisabled(), true)
  await card.getByRole('button', { name: '查询回执' }).click()
  await card.getByText(/发布成功。回执：published/).waitFor()
  assert.equal(sends, 2)
  assert.equal(sentFiles.length, 2)
  assert.ok(sentFiles.every(file => !existsSync(file)))
  assert.equal(status(await submit({ token: imageToken, action: 'confirm', visibility: 'private', text: 'changed' })), 'approval_conflict')
  await mount(imageReview)
  await card.getByText(/发布成功。回执：published/).waitFor()
  assert.equal(await card.locator('#confirm').isDisabled(), true)
  assert.equal(await card.locator('#text').isVisible(), false)
  const changed = await call('qzone_post_review', { ...imageArgs, taskId: 'changed' })
  await writeFile(join(home, 'one.png'), await png('white'))
  assert.equal(status(await submit({ token: (changed._meta!.qqPostReview as { token: string }).token,
    action: 'confirm', visibility: 'private' })), 'invalid_media')
  const { receipt } = await import('./core/receipt.js')
  const saved = await receipt(join(home, '.qq-mcp'), '67890', 'saved')
  await saved.commit(async () => {})
  assert.equal(status(await query('saved')), 'already_published')
  assert.equal(status(await call('qzone_post_review', { ...args, taskId: 'saved' })), 'already_published')
  const unknown = await receipt(join(home, '.qq-mcp'), '67890', 'uncertain')
  await unknown.commit(async () => { throw Error('interrupted') })
  assert.equal(status(await query('uncertain')), 'unknown')
  const expired = await call('qzone_post_review', { ...args, taskId: 'expiry' })
  time += reviewLifetime + 1
  assert.equal(status(await submit({ token: (expired._meta!.qqPostReview as { token: string }).token,
    action: 'confirm', visibility: 'private' })), 'approval_expired')
  assert.equal(sends, 2)
})
