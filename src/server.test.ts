import { browserLocation } from './providers/playwright/qzone.js'
import { readResult, type SessionHandler } from './core/contracts.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaFiles } from './modules/qzone/media.js'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright-core'
import { prepare } from './providers/playwright/qzone.js'
import { publish } from './publish.js'

const args = { text: '早安！\n新的一天', taskId: 'morning-1' }

test('stdio discovery, preview, validation and write gate', async t => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['server.js'], env: { QZONE_ALLOW_PUBLISH: '0' }
  }))
  t.after(() => client.close())
  assert.deepEqual((await client.listTools()).tools.map(x => x.name).sort(), ['qzone_blog', 'qzone_journal', 'qzone_post', 'qzone_schedule_authorize', 'qzone_schedule_grants', 'qzone_schedule_revoke', 'qzone_status', 'qzone_template_blog'])
  const post = (extra: Record<string, unknown>) => client.callTool({ name: 'qzone_post', arguments: { ...args, ...extra } })
  assert.deepEqual(readResult(await post({})), { status: 'preview', ...args, visibility: 'public', photos: 0, video: false })
  assert.equal((await post({ visibility: 'invalid' })).isError, true)
  assert.equal((await post({ photos: ['x.png'], video: 'y.mp4' })).isError, true)
  assert.equal((await post({ photos: Array(10).fill('x.png') })).isError, true)
  assert.equal((await post({ text: '  ' })).isError, true)
  assert.equal(readResult(await post({ publish: true })).status, 'disabled')
})

test('account guard, concurrent delivery, lost acknowledgment', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let clicks = 0
  const options = { root, expected: '123', session: (run: SessionHandler) => run({
    id: '123', prepare: async () => async () => {
      if (++clicks > 1) throw Error('timeout')
    }
  }) }
  assert.equal((await publish(args, { ...options, expected: '999' })).status, 'account_mismatch')
  await Promise.all([publish(args, options), publish(args, options)])
  assert.equal(clicks, 1)
  assert.equal((await publish(args, options)).status, 'already_published')
  for (let i = 0; i < 2; i++) {
    assert.equal((await publish({ ...args, taskId: 'next' }, options)).status, 'unknown')
  }
  assert.equal(clicks, 2)
})

test('offline Chrome composer, multiline and draft protection', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(`<div id="QM_Mood_Poster_Inner">
    <div contenteditable="true"></div>
    <a class="audience">所有人可见</a>
    <span class="icon-txt" onclick="document.querySelector('.audience').innerText=this.innerText">仅自己可见</span>
    <span class="sync-nuts"><a class="sync-qq evt_click"><i class="icon icon-qq"></i></a></span>
    <a class="btn-post" onclick="document.querySelector('.f-single').style.display='block';document.querySelector('.f-info').innerText=document.querySelector('[contenteditable]').innerText">发表</a>
  </div><div class="f-single" style="display:none"><div class="f-info"></div><i title="仅自己可见"></i></div>`)
  const send = await prepare(page, args.text, { visibility: 'private' })
  assert.equal(await page.locator('a.audience').innerText(), '仅自己可见')
  await page.locator('a.audience').evaluate(e => e.textContent = '所有人可见')
  await assert.rejects(send(), /visibility mismatch/)
  await page.locator('.icon-txt').click()
  await send()
  await assert.rejects(prepare(page, 'new'), /existing draft/)
})

test('media paths are scoped and mixed posts are refused', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-media-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'a.jpg'), 'sample')
  await writeFile(join(root, 'b.mp4'), 'sample')
  await symlink(join(process.cwd(), 'package.json'), join(root, 'outside.jpg'))
  assert.equal((await mediaFiles({ photos: ['a.jpg'] }, root)).length, 1)
  assert.equal((await mediaFiles({ video: 'b.mp4' }, root)).length, 1)
  for (const request of [{ photos: ['outside.jpg'] }, { video: 'a.jpg' },
    { photos: ['a.jpg', 'a.jpg'] }, { photos: ['a.jpg'], video: 'b.mp4' }]) {
    await assert.rejects(mediaFiles(request, root))
  }
})
