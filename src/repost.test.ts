import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import { visitFeed } from './providers/playwright/feed.js'
import { interact } from './providers/playwright/interaction.js'
import { repost, repostInput } from './providers/playwright/repost.js'

test('friend comments and native reposts verify the source, consent, draft and audience', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-repost-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(2000)
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  const id = '12345'
  await page.goto('https://user.qzone.qq.com/' + id)
  const fixture = `<div class="f-single" data-appid="311" data-tid="abc" data-uin="98765">
    <div class="f-nick"><a href="https://user.qzone.qq.com/98765">小李</a></div>
    <div class="f-info">旅行</div>
    <div class="comments-item" data-commentid="one"><span class="comments-content">风景不错</span>
      <button onclick="this.nextElementSibling.hidden=false">回复</button>
      <div class="reply-box" hidden><textarea></textarea><button onclick="sent(this)">发送</button></div>
    </div>
    <div class="comment-box"><textarea></textarea><button onclick="sent(this)">发表评论</button></div>
    <button class="qz_forward_btn" onclick="document.querySelector('[role=dialog]').hidden=false">转发</button>
  </div>
  <div role="dialog" hidden data-tid="abc" data-uin="98765"><h2>转发到我的空间</h2>
    <textarea></textarea><label><input type="radio" name="v" checked>公开</label>
    <label><input type="radio" name="v">仅自己可见</label>
    <input type="checkbox">
    <button onclick="this.parentNode.hidden=true;document.querySelector('output').hidden=false">转发</button>
  </div><output hidden>转发成功</output>
  <script>function sent(btn) {
    const item=document.createElement('span');item.className='comments-content'
    item.textContent=btn.previousElementSibling.value;btn.parentNode.after(item)
  }</script>`
  await page.setContent(fixture)
  const feed = await visitFeed(page, id, { limit: 1 })
  assert.ok('items' in feed && feed.items)
  const { feedRef } = feed.items[0]
  const list = await interact(page, id, { feedRef, limit: 1 })
  assert.ok('items' in list && list.items)
  assert.equal(list.items[0].text, '风景不错')
  const replyRef = list.items[0].replyRef
  assert.ok(replyRef)
  const comment = { feedRef, taskId: 'first', text: '好看', publish: true }
  const allow = async () => undefined
  assert.equal((await interact(page, id, comment, undefined, root)).status, 'confirmation_required')
  assert.equal((await interact(page, id, { ...comment, publish: false }, undefined, root)).status, 'preview')
  assert.equal((await interact(page, id, comment, async summary => {
    assert.match(summary, /小李/)
    assert.match(summary, /好看/)
    return undefined
  }, root)).status, 'published')
  assert.equal((await interact(page, id, { ...comment, replyRef, taskId: 'reply', text: '同意' }, allow, root)).status, 'published')
  assert.equal((await interact(page, id, { postRef: feedRef, limit: 1 })).status, 'target_unavailable')
  assert.equal((await interact(page, id, { ...comment, replyRef: '0'.repeat(64) }, allow, root)).status, 'reply_unavailable')

  const draft = repostInput.parse({ feedRef, taskId: 'trip', visibility: 'private', text: '周末去看看' })
  assert.equal((await repost(page, id, draft)).status, 'preview')
  const send = { ...draft, publish: true }
  assert.equal((await repost(page, '54321', send)).status, 'account_mismatch')
  assert.equal((await repost(page, id, send)).status, 'confirmation_required')
  assert.equal((await repost(page, id, send, async () => ({ status: 'cancelled' }), root)).status, 'cancelled')
  assert.equal(await page.locator('[role=dialog]').isVisible(), false)
  assert.equal((await repost(page, id, send, async () => {
    await page.locator('.f-info').evaluate(el => { el.textContent = 'edited' })
    return undefined
  }, root)).status, 'target_unavailable')
  await page.setContent(fixture.replace('class="qz_forward_btn"', 'disabled class="qz_forward_btn"'))
  assert.equal((await repost(page, id, send, allow, root)).status, 'repost_unavailable')
  await page.setContent(fixture.replace('class="qz_forward_btn"', 'class="qz_forward_btn" data-tid="other"'))
  assert.equal((await repost(page, id, send, allow, root)).status, 'repost_unavailable')
  for (const changed of [
    fixture.replace('hidden data-tid="abc"', 'hidden data-tid="wrong"'),
    fixture.replace('<textarea></textarea><label>', '<textarea>draft</textarea><label>'),
    fixture.replace('type="checkbox"', 'type="checkbox" checked')
  ]) {
    await page.setContent(changed)
    await assert.rejects(repost(page, id, send, allow, root), /unverified original|existing draft|settings changed/)
    assert.equal(await page.locator('output').isVisible(), false)
  }
  await page.setContent(fixture)
  assert.equal((await repost(page, id, send, async (summary, task, visibility) => {
    assert.match(summary, /小李/)
    assert.match(summary, /周末去看看/)
    assert.equal(visibility, 'private')
    return undefined
  }, root)).status, 'published')
  assert.ok(await page.locator('input[name=v]').last().isChecked())
  assert.equal((await repost(page, id, send, allow, root)).status, 'already_published')
})
