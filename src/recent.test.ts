import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import { collectRecent, readRecent, recentInput } from './providers/playwright/recent.js'

test('recent posts require the owner and only return bounded matching text', async t => {
  assert.equal((await readRecent({ limit: 2 })).status, 'account_required')
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  const url = 'https://user.qzone.qq.com/12345'
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await page.goto(url)
  const query = recentInput.parse({ keyword: ' mcp ', limit: 1 })
  assert.equal((await collectRecent(page, '98765', query)).status, 'account_mismatch')
  const card = (id: string, text: string, app = '311') =>
    `<div class="f-single" data-appid="${app}">
      <div class="f-nick"><a href="https://user.qzone.qq.com/${id}">name</a></div>
      <div class="f-info">${text}</div><div class="f-time">今天</div>
      <div class="f-comments">评论</div></div>`
  await page.setContent(card('123456', 'MCP friend') + card('12345', 'MCP blog', '2'))
  assert.equal((await collectRecent(page, '12345', query)).status, 'no_verified_posts')
  await page.setContent(card('98765', 'MCP friend') + card('12345', 'other') +
    card('12345', 'MCP 第一条') + card('12345', 'mcp 第二条'))
  assert.deepEqual(await collectRecent(page, '12345', query), {
    status: 'ready', scope: 'loaded_feed', checked: 2,
    posts: [{ text: 'MCP 第一条', time: '今天', truncated: false }]
  })
  const result = await collectRecent(page, '12345', { ...query, keyword: '评论' })
  assert.ok('posts' in result)
  assert.deepEqual(result.posts, [])
})
