import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, errors } from 'playwright-core'
import { browserLocation, prepare } from './providers/playwright/qzone.js'
import { postedCards, postKeys } from './providers/playwright/post-receipt.js'

test('fresh receipt excludes old, foreign, hidden and different text cards', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  const card = (owner: string, stamp: number, body: string, style = '') =>
    `<div class="f-single" id="fct_${owner}_311_0_${stamp}_0_1" style="${style}"><div class="f-info">${body}</div></div>`
  await page.setContent(card('123', 98, 'hello') + card('123', 100, 'hello') +
    card('999', 103, 'hello') + card('123', 104, 'other') + card('123', 105, 'hello', 'display:none'))
  const before = await page.evaluate(postKeys)
  const query = { owner: '123', text: 'hello', since: 99, before }
  assert.equal(await page.evaluate(postedCards, query), false)
  await page.locator('[id$="100_0_1"]').evaluate(el => el.id = 'fct_123_311_0_100_1_2')
  assert.equal(await page.evaluate(postedCards, query), false)
  await page.locator('body').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<div class="f-single" id="fct_123_311_0_106_0_1"><div class="f-info">hello</div></div>'))
  assert.deepEqual(await page.evaluate(postedCards, query), ['fct_123_311_0_106_0_1'])
})

test('post timeout reloads once and verifies fresh card without a second click', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  let sent = false
  let clicks = 0
  await page.exposeFunction('sendOnce', () => { sent = true; clicks++ })
  await page.route('https://user.qzone.qq.com/123', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    `<div id="QM_Mood_Poster_Inner"><div contenteditable="true"></div>
    <a class="audience">所有人可见</a>
    <span class="sync-nuts"><a class="sync-qq evt_click"><i class="icon icon-qq"></i></a></span>
    <a class="btn-post" onclick="window.sendOnce()">发表</a></div>
    ${sent ? '<div class="f-single" id="fct_123_311_0_' + Math.floor(Date.now()/1000) + '_0_1"><div class="f-info">hello</div></div>' : ''}` }))
  await page.goto('https://user.qzone.qq.com/123')
  const send = await prepare(page, 'hello')
  const wait = page.waitForFunction.bind(page)
  let first = true
  page.waitForFunction = ((...args: Parameters<typeof wait>) => {
    if (first) { first = false; return Promise.reject(new errors.TimeoutError('immediate feed missed post')) }
    return wait(...args)
  }) as typeof page.waitForFunction
  await send()
  assert.equal(clicks, 1)
})

for (const missed of [0, 1]) test('private audience waits for the hover menu after missed events: ' + missed, async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(`<div id="QM_Mood_Poster_Inner">
    <div contenteditable="true"></div>
    <a class="audience" onmouseenter="if ((window.enters=(window.enters||0)+1)<=${missed}) return;window.timer=setTimeout(()=>{document.querySelector('.menu').style.display='block'},200)"
      onclick="clearTimeout(window.timer);document.querySelector('.menu').style.display='none'">所有人可见</a>
    <div class="menu" style="display:none"><span class="icon-txt"
      onclick="document.querySelector('.audience').innerText=this.innerText">仅自己可见</span></div>
    <span class="sync-nuts"><a class="sync-qq evt_click"><i class="icon icon-qq"></i></a></span>
    <a class="btn-post">发表</a></div>`)
  await prepare(page, 'asynchronous menu', { visibility: 'private' })
  assert.equal(await page.locator('a.audience').innerText(), '仅自己可见')
  await prepare(page, 'asynchronous menu', { visibility: 'private' })
  await assert.rejects(prepare(page, 'different', { visibility: 'private' }), /existing draft/)
  await page.locator('[contenteditable]').evaluate(el => el.innerHTML = '<a>asynchronous menu</a>')
  await assert.rejects(prepare(page, 'asynchronous menu', { visibility: 'private' }), /existing draft/)
})
