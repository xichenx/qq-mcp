import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import { visitFeed } from './providers/playwright/feed.js'

test('feed filters untrusted cards and likes only the single reviewed post', async t => {
  const root = await mkdtemp(join(tmpdir(), 'feed-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  const id = '12345'
  await page.goto('https://user.qzone.qq.com/' + id)
  const card = (key: string, author = '67890', content = 'MCP 旅行') => `
    <div class="f-single" data-uin="${author}" data-appid="311" data-tid="${key}">
      <div class="f-nick"><a href="https://user.qzone.qq.com/${author}">阿辰</a></div>
      <div class="f-info">${content}</div><div class="f-time">今天</div>
      <div class="f-comments"><button class="qz_like_btn" onclick="throw Error()">赞</button>评论正文</div>
      <button class="qz_like_btn" aria-pressed="false"
        onclick="this.setAttribute('aria-pressed',this.getAttribute('aria-pressed')==='true'?'false':'true');this.dataset.clicked='1'">赞</button>
    </div>`
  const target = card('one')
  await page.setContent(card('self', id) + target + card('two', '78901', '其他') +
    card('ad').replace('data-tid', 'data-ad="1" data-tid') +
    card('bad').replace('user.qzone.qq.com', 'example.org'))
  const list = await visitFeed(page, id, { author: '阿辰', keyword: 'mcp', limit: 10 })
  assert.ok('items' in list && list.items)
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].liked, false)
  assert.doesNotMatch(JSON.stringify(list), /67890|评论正文|https:/)
  const feedRef = list.items[0].feedRef
  const input = { feedRef, taskId: 'one', like: true }
  const allow = async () => undefined
  assert.equal((await visitFeed(page, '54321', input)).status, 'account_mismatch')
  assert.equal((await visitFeed(page, id, { ...input, like: false })).status, 'preview')
  assert.equal((await visitFeed(page, id, input)).status, 'confirmation_required')
  assert.equal((await visitFeed(page, id, input, async () => ({ status: 'cancelled' }), root)).status, 'cancelled')
  assert.equal(await page.locator('[data-clicked]').count(), 0)
  const result = await visitFeed(page, id, input, async summary => {
    assert.match(summary, /阿辰/)
    assert.match(summary, /旅行/)
    await page.setContent(card('other') + target)
    return undefined
  }, root)
  assert.equal(result.status, 'liked')
  assert.equal(await page.locator('[data-tid=one] [data-clicked]').count(), 1)
  assert.equal((await visitFeed(page, id, input, allow, root)).status, 'already_liked')
  assert.equal(await page.locator('[aria-pressed=true]').count(), 1)
  await page.setContent(target)
  assert.equal((await visitFeed(page, id, input, allow, root)).status, 'already_processed')
  const next = { ...input, taskId: 'two' }
  const changed = await visitFeed(page, id, next, async () => {
    await page.setContent(card('one', '67890', 'edited'))
    return undefined
  }, root)
  assert.equal(changed.status, 'target_unavailable')
  await page.setContent(target + target)
  assert.equal((await visitFeed(page, id, next, allow, root)).status, 'target_unavailable')
  await page.setContent(target.replace('aria-pressed="false"', 'disabled'))
  assert.equal((await visitFeed(page, id, next, allow, root)).status, 'like_state_unknown')
  await page.setContent(target)
  assert.equal((await visitFeed(page, id, next, async () => {
    await page.locator('[aria-pressed]').evaluate(el => el.setAttribute('aria-pressed', 'true'))
    return undefined
  }, root)).status, 'already_liked')
  assert.equal(await page.locator('[data-clicked]').count(), 0)
})
