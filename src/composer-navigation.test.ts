import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { browserLocation, ensureComposer } from './providers/playwright/qzone.js'

test('composer recovery uses only the same owner personal-center link and ignores comment editors and hidden posters', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  let centerVisits = 0
  let link = '/12345/infocenter'
  let poster = false
  await page.route('https://user.qzone.qq.com/**', route => {
    if (new URL(route.request().url()).pathname === '/12345/infocenter') {
      centerVisits++
      return route.fulfill({ contentType: 'text/html', body: '<div id="QM_Mood_Poster" style="min-height:40px"><div contenteditable="true"></div></div><div id="QM_Mood_Poster_Inner" hidden></div>' })
    }
    return route.fulfill({ contentType: 'text/html', body: '<a id="aIcenter" href="' + link + '">个人中心</a><div class="comments-box" contenteditable="true"></div>' + (poster ? '<div id="QM_Mood_Poster" style="min-height:40px"></div>' : '') })
  })
  await page.goto('https://user.qzone.qq.com/12345/main')
  assert.equal(await ensureComposer(page, 100), true)
  assert.equal(centerVisits, 1)
  assert.equal(new URL(page.url()).pathname, '/12345/infocenter')
  for (const invalid of ['https://evil.example/12345/infocenter', '/67890/infocenter', '/12345/other']) {
    link = invalid
    await page.goto('https://user.qzone.qq.com/12345/main')
    assert.equal(await ensureComposer(page, 100), false)
    assert.equal(centerVisits, 1)
    assert.equal(new URL(page.url()).pathname, '/12345/main')
  }
  poster = true
  await page.goto('https://user.qzone.qq.com/12345/main')
  assert.equal(await ensureComposer(page, 100), true)
  assert.equal(centerVisits, 1)
})
