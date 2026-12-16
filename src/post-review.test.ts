import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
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
  const env = { QZONE_ALLOW_PUBLISH: '1', QZONE_ACCOUNT: '12345', QZONE_PROFILES: '{"work":"67890"}' }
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
        assert.equal(input.text, '完整正文 <script>alert(1)</script>')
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
  await page.exposeFunction('submitReview', async (input: Record<string, unknown>) => submitClient.callTool({ name: 'qzone_post_review_submit', arguments: input }))
  await page.setContent('<iframe title="review" style="width:100%;height:780px;border:0"></iframe>')
  await page.evaluate(({ html, review }) => {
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
        const result = await (window as unknown as { submitReview: (input: unknown) => Promise<unknown> }).submitReview(message.params.arguments)
        rpc({ jsonrpc: '2.0', id: message.id, result })
      }
    })
    frame.srcdoc = html
  }, { html: String(html.text), review })
  const card = page.frameLocator('iframe')
  await card.getByText(args.text, { exact: true }).waitFor()
  assert.equal(await card.locator('input:checked').count(), 0)
  assert.equal(await card.getByRole('button', { name: '确认并发布一次' }).isDisabled(), true)
  assert.equal(await card.locator('body').evaluate(el => el.scrollWidth <= innerWidth), true)
  assert.equal(sends, 0)
  await card.getByLabel('仅自己可见', { exact: true }).check()
  await card.getByRole('button', { name: '确认并发布一次' }).click()
  await card.getByText(/发布成功。回执：published/).waitFor()
  assert.equal(sends, 1)
  assert.equal(status(await submit({ action: 'confirm', visibility: 'private' })), 'published')
  assert.equal(status(await submit({ action: 'confirm', visibility: 'public' })), 'approval_conflict')
  assert.equal(sends, 1)
  const cancelled = await call('qzone_post_review', { ...args, taskId: 'cancel' })
  const cancelledToken = (cancelled._meta!.qqPostReview as { token: string }).token
  assert.equal(status(await submit({ token: cancelledToken, action: 'cancel' })), 'cancelled')
  assert.equal(status(await submit({ token: cancelledToken, action: 'confirm', visibility: 'private' })), 'approval_conflict')
  const expired = await call('qzone_post_review', { ...args, taskId: 'expiry' })
  time += reviewLifetime + 1
  assert.equal(status(await submit({ token: (expired._meta!.qqPostReview as { token: string }).token,
    action: 'confirm', visibility: 'private' })), 'approval_expired')
  assert.equal(sends, 1)
})
