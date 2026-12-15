import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import { interact } from './providers/playwright/interaction.js'
import { collectRecent } from './providers/playwright/recent.js'
import { mobileApproval } from './adapters/web/mobile.js'
import { createHash, randomBytes } from 'node:crypto'
import express from 'express'
import { once } from 'node:events'

test('owner feed and board bind replies to content and verify before sending', async t => {
  const root = await mkdtemp(join(tmpdir(), 'interaction-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(1800)
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  const id = '12345'
  const url = 'https://user.qzone.qq.com/' + id
  await page.goto(url)
  const post = (owner: string) => `<div class="f-single" data-appid="311" data-tid="tid">
    <div class="f-nick"><a href="https://user.qzone.qq.com/${owner}">user</a></div>
    <div class="f-info">旅行</div><div class="comments-item" data-commentid="a">
    <span class="nickname">a</span><span class="comments-content">你好</span>
    <button onclick="this.nextElementSibling.hidden=false">回复</button>
    <div class="reply-box" hidden><textarea></textarea>
      <button onclick="let p=document.createElement('span');p.className='comments-content';p.innerText=this.previousElementSibling.value;this.parentElement.after(p)">发送</button>
    </div></div></div>`
  await page.setContent(post('67890') + post(id))
  const recent = await collectRecent(page, id, { limit: 5 })
  const postRef = recent.posts?.[0].postRef
  assert.ok(postRef)
  assert.equal(recent.posts?.length, 1)
  const list = await interact(page, id, { postRef, limit: 2 })
  assert.ok('items' in list && list.items)
  const replyRef = list.items[0].replyRef
  assert.ok(replyRef)
  const send = { postRef, replyRef, text: '谢谢', taskId: 'one', publish: true }
  assert.equal((await interact(page, id, { ...send, publish: false })).status, 'preview')
  assert.equal((await interact(page, id, send)).status, 'confirmation_required')
  assert.equal((await interact(page, id, send, async () => ({ status: 'cancelled' }))).status, 'cancelled')
  assert.equal(await page.locator('textarea:visible').count(), 0)
  assert.equal((await interact(page, id, send, async summary => {
    assert.match(summary, /你好/)
    assert.match(summary, /谢谢/)
    return undefined
  }, root)).status, 'published')
  assert.equal((await interact(page, id, send, async () => undefined, root)).status, 'already_published')
  assert.equal(await page.getByText('谢谢', { exact: true }).count(), 1)
  await page.locator('.comments-content').nth(1).evaluate(el => { el.textContent = 'changed' })
  assert.equal((await interact(page, id, send)).status, 'reply_unavailable')
  await page.setContent(post(id))
  await assert.rejects(interact(page, id, { ...send, taskId: 'changed' }, async () => {
    await page.locator('.f-info').evaluate(el => { el.textContent = 'changed' })
    return undefined
  }, root), /target changed/)
  assert.equal(await page.locator('textarea:visible').count(), 0)
  await page.setContent(post(id) + post(id))
  assert.equal((await interact(page, id, send)).status, 'target_unavailable')
  await page.goto(url + '/msgboard')
  await page.setContent('<iframe id="tmsg" src="https://qzone.qq.com/board?hostUin=12345"></iframe>')
  const frame = page.frames()[1]
  await frame.setContent(`<div class="board-item" data-msgid="a"><span class="msg_content">欢迎</span></div>
    <div class="board-editor"><textarea></textarea>
    <button onclick="let p=document.createElement('span');p.className='msg_content';p.innerText=this.previousElementSibling.value;this.parentElement.after(p)">发表</button></div>`)
  const board = await interact(page, id, { limit: 2 })
  assert.ok('items' in board && board.items)
  assert.equal(board.items[0].text, '欢迎')
  const message = { text: '新留言', taskId: 'two', publish: true }
  assert.equal((await interact(page, id, { ...message, replyRef })).status, 'reply_unavailable')
  assert.equal((await interact(page, id, message, async () => undefined, root)).status, 'published')
  const boardRef = board.items[0].replyRef
  assert.ok(boardRef)
  const reply = await interact(page, id, { ...message, taskId: 'reply', replyRef: boardRef, publish: false })
  assert.ok('action' in reply && reply.action === '回复留言')
  await frame.goto('https://qzone.qq.com/board?hostUin=67890')
  assert.equal((await interact(page, id, { limit: 2 })).status, 'target_unavailable')
})

for (const kind of ['interaction', 'like', 'feed-comment', 'repost'] as const) test('mobile ' + kind + ' approval binds the summary, scope and one use', async t => {
  const resource = new URL('https://qq.example/mcp')
  const secret = randomBytes(32).toString('hex')
  const review = mobileApproval(resource, '12345', createHash('sha256').update(secret).digest('hex'), Date.now, 'work', kind)
  const app = express()
  review.mount(app)
  const listener = app.listen(0, '127.0.0.1')
  t.after(() => { listener.close() })
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const input = { text: '<script>test</script>', visibility: kind === 'repost' ? 'private' as const : 'inherited' as const, taskId: 'abc' }
  const link = review.request(input)?.approvalUrl
  assert.ok(link)
  assert.ok(new URL(link).pathname.startsWith('/approve-' + kind + '/work/'))
  const post = (fields: Record<string, string>) => fetch('http://127.0.0.1:' + address.port + new URL(link).pathname,
    { method: 'POST', headers: { origin: resource.origin }, body: new URLSearchParams(fields) })
  const html = await (await post({ secret })).text()
  assert.match(html, kind === 'repost' ? /核对原动态和转发范围/ : /沿用所在页面权限/)
  if (kind === 'like') assert.match(html, /核对点赞的作者和动态/)
  assert.ok(!html.includes('<script>'))
  const nonce = html.match(/name="nonce" value="([^"]+)"/)?.[1]
  assert.ok(nonce)
  assert.equal((await post({ nonce, action: 'allow', choice: 'public' })).status, 400)
  assert.equal((await post({ nonce, action: 'allow', choice: input.visibility })).status, 200)
  assert.equal(review.request({ ...input, text: 'changed' })?.status, 'approval_conflict')
  assert.equal(review.request(input), undefined)
  assert.equal(review.request(input)?.status, 'confirmation_required')
})
