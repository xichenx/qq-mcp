import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { browserLocation } from './providers/playwright/qzone.js'
import { inspectAlbums, createInput } from './providers/playwright/albums.js'

test('album navigation checks owner, duplicate names, metadata boundaries and creation settings', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(2000)
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await page.goto('https://user.qzone.qq.com/12345/photo')
  await page.setContent('<iframe id="tphoto" src="https://photo.qzone.qq.com/list?hostUin=12345"></iframe>')
  const frame = page.frames()[1]
  const read = (query: Parameters<typeof inspectAlbums>[2]) => inspectAlbums(frame, '12345', query)
  const card = '<div class="album-item"><button class="album-name" onclick="document.querySelector(\'.album-detail\').hidden=false">旅行</button><span class="photo-count">2张</span></div>'
  await frame.setContent(card + card)
  assert.equal((await inspectAlbums(frame, '67890', { limit: 1 })).status, 'account_mismatch')
  assert.equal((await read({ album: '旅行', limit: 1 })).status, 'ambiguous_album')
  await frame.setContent(card + `<div class="album-detail" hidden><h1>旅行</h1>
    <div class="photo-item"><img alt="风景" src="https://example.org/secret"></div>
    <div class="photo-item">private</div></div>`)
  assert.deepEqual(await read({ keyword: '旅', limit: 1 }), {
    status: 'ready', scope: 'loaded', albums: [{ name: '旅行', count: 2 }]
  })
  assert.deepEqual(await read({ album: '旅行', limit: 1 }), {
    status: 'ready', scope: 'loaded', album: '旅行', photos: [{ position: 1, name: '风景' }]
  })
  const query = createInput.parse({ name: '旅行', visibility: 'private', taskId: 'one', create: true })
  assert.equal((await read(query)).status, 'album_exists')
  await frame.setContent(`<button onclick="document.querySelector('[role=dialog]').hidden=false">创建相册</button>
    <p>暂无相册</p><div role="dialog" hidden><h2>创建相册</h2>
    <input name="albumName"><label><input type="radio" name="v" checked>公开</label>
    <label><input type="radio" name="v">仅自己可见</label><input type="checkbox" checked>
    <button onclick="this.parentElement.hidden=true;document.querySelector('.album-item').hidden=false">确定</button></div>
    <div class="album-item" hidden><span class="album-name">旅行</span></div>`)
  assert.equal((await read(query)).status, 'settings_unverified')
  assert.ok(await frame.getByRole('radio', { name: '仅自己可见' }).isChecked())
  await frame.locator('input[type=checkbox]').uncheck()
  await frame.locator('[role=dialog]').evaluate(el => el.setAttribute('hidden', ''))
  assert.deepEqual(await read(query), { status: 'created', name: '旅行', visibility: 'private' })
  await frame.goto('https://photo.qzone.qq.com/list?hostUin=67890')
  assert.equal((await read(query)).status, 'account_mismatch')
})

test('album writes need an interactive choice and never appear in scheduled mode', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { ElicitRequestSchema } = await import('@modelcontextprotocol/sdk/types.js')
  const { readResult } = await import('./core/contracts.js')
  for (const mode of ['scheduled', 'stdio']) {
    const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
    let asks = 0
    client.setRequestHandler(ElicitRequestSchema, request => {
      asks++
      assert.match(request.params.message, /旅行/)
      return { action: 'cancel' as const }
    })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js', mode],
      env: { QZONE_ALLOW_ALBUMS: '1', QZONE_ALLOW_ALBUM_CREATE: '1', QZONE_ACCOUNT: '12345' } }))
    t.after(() => client.close())
    const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith('qzone_album'))
    assert.equal(tools.length, mode === 'scheduled' ? 0 : 3)
    if (mode === 'scheduled') continue
    const call = (create: boolean) => client.callTool({ name: 'qzone_album_create',
      arguments: { name: '旅行', taskId: 'test', visibility: 'private', create } })
    assert.equal(readResult(await call(false)).status, 'preview')
    assert.equal(asks, 0)
    assert.equal(readResult(await call(true)).status, 'cancelled')
    assert.equal(asks, 1)
  }
})
