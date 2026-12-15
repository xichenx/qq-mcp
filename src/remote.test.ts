import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPair, SignJWT } from 'jose'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readResult } from './core/contracts.js'

const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-remote-'))
test.after(() => rm(home, { recursive: true, force: true }))
const { remoteApp } = await import('./adapters/mcp/remote.js')
const { allowPost } = await import('./core/consent.js')
const env = { QQ_MCP_RESOURCE: 'https://qq.example/mcp', QQ_MCP_ISSUER: 'https://issuer.example',
  QQ_MCP_JWKS: 'https://issuer.example/keys', QQ_MCP_CLIENT_ID: 'agent', QQ_MCP_SUBJECT: 'owner',
  QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1' }

test('remote owner, scope, exact consent and one delivery across HTTP sessions', async t => {
  const pair = await generateKeyPair('ES256')
  const keys = async () => pair.publicKey
  assert.throws(() => remoteApp({ ...env, QQ_MCP_SUBJECT: '' }, keys))
  let sends = 0
  const args = { taskId: 'one', text: 'test', visibility: 'private' }
  const start = async (enabled: string, digest = '', aliases = '', scheduling = '0', reading = '0', albums = '0', interactions = '0', feed = '0') => {
    const listener = remoteApp({ ...env, QZONE_ALLOW_FEED_COMMENTS: feed, QZONE_ALLOW_FEED_COMMENT_WRITE: feed,
      QZONE_ALLOW_REPOSTS: feed, QZONE_ALLOW_FRIEND_FEED: feed, QZONE_ALLOW_LIKES: feed, QZONE_ALLOW_INTERACTIONS: interactions,
      QZONE_ALLOW_INTERACTION_WRITE: interactions, QZONE_ALLOW_ALBUMS: albums, QZONE_ALLOW_ALBUM_CREATE: albums, QZONE_ALLOW_READ_POSTS: reading, QZONE_ENABLE_SCHEDULES: scheduling, QZONE_PROFILES: aliases, QZONE_ALLOW_PUBLISH: enabled, QQ_MCP_APPROVAL_SHA256: digest }, keys, async (input, opts) => {
      sends++
      assert.deepEqual(input, args)
      assert.equal(opts?.expected, env.QZONE_ACCOUNT)
      return { status: 'published' }
    }).listen(0, '127.0.0.1')
    await once(listener, 'listening')
    t.after(() => { listener.close() })
    const address = listener.address()
    assert.ok(address && typeof address !== 'string')
    return new URL('http://127.0.0.1:' + address.port + '/mcp')
  }
  const url = await start('1')
  const headers = async (claims = {}) => ({ Authorization: 'Bearer ' + await new SignJWT({
    aud: env.QQ_MCP_RESOURCE, iss: env.QQ_MCP_ISSUER, sub: 'owner', client_id: 'agent',
    scope: 'qzone.preview qzone.publish', exp: Math.floor(Date.now() / 1000) + 120, ...claims
  }).setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' }).sign(pair.privateKey) })
  for (const claims of [{ sub: 'other' }, { client_id: 'other' }, { aud: 'other' }]) {
    assert.equal((await fetch(url, { headers: await headers(claims) })).status, 401)
  }
  assert.equal((await fetch(url, { headers: await headers({ scope: 'qzone.publish' }) })).status, 403)
  const client = async (target: URL, claims = {}) => {
    const c = new Client({ name: 'test', version: '1' })
    t.after(() => c.close())
    await c.connect(new StreamableHTTPClientTransport(target, { requestInit: { headers: await headers(claims) } }))
    return c
  }
  const readUrl = await start('0', '', '{"work":"98765"}', '0', '1')
  const readScopes = { scope: 'qzone.preview qzone.read' }
  const reader = await client(readUrl, readScopes)
  assert.deepEqual((await reader.listTools()).tools.map(t => t.name).sort(),
    ['qzone_accounts', 'qzone_post_preview', 'qzone_recent_posts'])
  for (const args of [{}, { profile: 'unknown' }, { profile: 'work', limit: 21 }]) {
    assert.ok((await reader.callTool({ name: 'qzone_recent_posts', arguments: args })).isError)
  }
  for (const c of [await client(readUrl), await client(url, readScopes)]) {
    assert.ok(!(await c.listTools()).tools.some(t => t.name === 'qzone_recent_posts'))
  }
  const both = await client(await start('1', '', '{"work":"98765"}', '0', '1'),
    { scope: 'qzone.preview qzone.read qzone.publish' })
  const names = (await both.listTools()).tools.map(t => t.name)
  assert.ok(names.includes('qzone_recent_posts') && names.includes('qzone_post'))
  assert.equal(names.filter(n => n === 'qzone_accounts').length, 1)
  for (const c of [await client(url, { scope: 'qzone.preview' }), await client(await start('0'))]) {
    assert.deepEqual((await c.listTools()).tools.map(tool => tool.name), ['qzone_post_preview'])
    assert.ok((await c.callTool({ name: 'qzone_post', arguments: { ...args, publish: true } })).isError)
  }
  const c = await client(url)
  const call = async (overrides = {}) => c.callTool({ name: 'qzone_post', arguments: { ...args, publish: true, ...overrides } })
  assert.equal(readResult(await call({ publish: false })).status, 'preview')
  assert.equal(readResult(await call()).status, 'confirmation_required')
  await allowPost({ ...args, account: env.QZONE_ACCOUNT })
  assert.ok((await call({ visibility: undefined })).isError)
  assert.ok((await call({ scheduleId: 'fake' })).isError)
  for (const change of [{ visibility: 'public' }, { text: 'other' }, { taskId: 'other' }]) {
    assert.equal(readResult(await call(change)).status, 'confirmation_required')
  }
  assert.equal(sends, 0)
  assert.equal(readResult(await call()).status, 'published')
  assert.equal(readResult(await call()).status, 'confirmation_required')
  assert.equal(sends, 1)
  const secret = randomBytes(32).toString('hex')
  const digest = createHash('sha256').update(secret).digest('hex')
  const feedUrl = await start('0', digest, '{"work":"98765"}', '0', '0', '0', '0', '1')
  const feedTools = async (scope: string) => (await (await client(feedUrl, {
    scope: 'qzone.preview ' + scope
  })).listTools()).tools.map(tool => tool.name).sort()
  assert.deepEqual(await feedTools('qzone.read qzone.interactions qzone.feed.like'), ['qzone_post_preview'])
  assert.deepEqual(await feedTools('qzone.feed'), ['qzone_accounts', 'qzone_friend_feed', 'qzone_post_preview'])
  assert.deepEqual(await feedTools('qzone.feed qzone.feed.like'),
    ['qzone_accounts', 'qzone_feed_like', 'qzone_friend_feed', 'qzone_post_preview'])
  assert.deepEqual(await feedTools('qzone.feed.comments qzone.feed.comments.write qzone.feed.repost'), ['qzone_post_preview'])
  const social = async (extra: string) => (await feedTools('qzone.feed ' + extra)).filter(n => n.startsWith('qzone_feed_'))
  assert.deepEqual(await social('qzone.feed.comments.write'), [])
  assert.deepEqual(await social('qzone.feed.comments'), ['qzone_feed_comments'])
  assert.deepEqual(await social('qzone.feed.comments qzone.feed.comments.write'), ['qzone_feed_comment', 'qzone_feed_comments'])
  assert.deepEqual(await social('qzone.feed.repost'), ['qzone_feed_repost'])
  assert.throws(() => remoteApp({ ...env, QZONE_ALLOW_FRIEND_FEED: '1', QZONE_ALLOW_LIKES: '1' }, keys), /mobile approval/)
  const socialUrl = await start('0', digest, '{"work":"98765"}', '0', '1', '0', '1')
  const socialTools = async (scope: string) =>
    (await (await client(socialUrl, { scope: 'qzone.preview ' + scope })).listTools()).tools
      .map(t => t.name).filter(name => /^qzone_(board|comment)_/.test(name)).sort()
  assert.deepEqual(await socialTools('qzone.read qzone.interactions.write'), [])
  assert.deepEqual(await socialTools('qzone.interactions'), ['qzone_board_list'])
  assert.deepEqual(await socialTools('qzone.interactions qzone.read'), ['qzone_board_list', 'qzone_comment_list'])
  assert.deepEqual(await socialTools('qzone.interactions qzone.read qzone.interactions.write'),
    ['qzone_board_list', 'qzone_board_send', 'qzone_comment_list', 'qzone_comment_send'])
  const albumUrl = await start('0', digest, '{"work":"98765"}', '0', '1', '1')
  const albumReader = await client(albumUrl, { scope: 'qzone.preview qzone.albums' })
  assert.deepEqual((await albumReader.listTools()).tools.map(t => t.name).sort(),
    ['qzone_accounts', 'qzone_album_list', 'qzone_album_photos', 'qzone_post_preview'])
  assert.ok(!(await (await client(albumUrl, readScopes)).listTools()).tools.some(t => t.name.startsWith('qzone_album')))
  const manager = await client(albumUrl, { scope: 'qzone.preview qzone.albums qzone.albums.create qzone.read' })
  const createAlbum = async (extra = {}) => readResult(await manager.callTool({ name: 'qzone_album_create', arguments: {
    profile: 'work', name: '旅行', visibility: 'private', taskId: 'one', ...extra
  } }))
  assert.equal((await createAlbum()).status, 'preview')
  const pending = await createAlbum({ create: true })
  assert.equal(pending.status, 'confirmation_required')
  assert.equal((await createAlbum({ create: true, name: '其他' })).status, 'approval_conflict')
  assert.equal((await createAlbum({ create: true, visibility: 'public' })).status, 'approval_conflict')
  const albumPath = new URL(String(pending.approvalUrl)).pathname
  assert.match(albumPath, /^\/approve-album\/work\//)
  const reviewAlbum = await fetch(new URL(albumPath, albumUrl), {
    method: 'POST', headers: { origin: 'https://qq.example' }, body: new URLSearchParams({ secret })
  })
  assert.match(await reviewAlbum.text(), /核对新建相册名称.*旅行/s)

  const mobileUrl = await start('1', digest)
  const phone = await client(mobileUrl)
  const submit = async (extra = {}) => readResult(await phone.callTool({
    name: 'qzone_post', arguments: { ...args, publish: true, ...extra }
  }))
  await allowPost({ ...args, account: env.QZONE_ACCOUNT })
  const review = await submit()
  assert.equal(review.status, 'confirmation_required')
  assert.equal((await submit()).approvalUrl, review.approvalUrl)
  assert.equal((await submit({ visibility: 'public' })).status, 'approval_conflict')
  const link = new URL(String(review.approvalUrl))
  assert.equal(link.origin, 'https://qq.example')
  const path = new URL(link.pathname, mobileUrl)
  assert.equal((await fetch(new URL(link.pathname, url))).status, 404)
  const page = await fetch(path)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.ok(!(await page.text()).includes('12345'))
  const post = (fields: Record<string, string>, origin = link.origin) => fetch(path, {
    method: 'POST', headers: { origin }, body: new URLSearchParams(fields)
  })
  assert.equal((await post({ secret }, 'https://other.example')).status, 403)
  assert.equal((await post({ secret: randomBytes(32).toString('hex') })).status, 403)
  assert.equal((await post({ action: 'allow', choice: 'private' })).status, 403)
  const form = await (await post({ secret })).text()
  assert.match(form, /仅自己可见/)
  assert.ok(!form.includes(secret) && !form.includes('checked'))
  const nonce = form.match(/name="nonce" value="([^"]+)"/)?.[1]
  assert.ok(nonce)
  assert.equal((await post({ nonce, action: 'allow', choice: 'public' })).status, 400)
  assert.equal((await submit()).status, 'confirmation_required')
  const approve = { nonce, action: 'allow', choice: 'private' }
  assert.equal((await post(approve)).status, 200)
  assert.equal((await post(approve)).status, 410)
  assert.equal(sends, 1)
  assert.equal((await submit({ text: 'changed' })).status, 'approval_conflict')
  assert.equal((await submit()).status, 'published')
  assert.equal(sends, 2)
  assert.equal((await submit()).status, 'confirmation_required')

  const multiUrl = await start('1', digest, '{"work":"98765"}')
  const multi = await client(multiUrl)
  const invoke = (profile?: string) => multi.callTool({ name: 'qzone_post',
    arguments: { ...args, profile, publish: true } })
  assert.ok((await invoke()).isError)
  assert.ok((await invoke('unknown')).isError)
  const work = readResult(await invoke('work'))
  const base = readResult(await invoke('default'))
  assert.notEqual(work.approvalUrl, base.approvalUrl)
  const workUrl = new URL(new URL(String(work.approvalUrl)).pathname, multiUrl)
  const unlock = await fetch(workUrl, { method: 'POST', headers: { origin: link.origin },
    body: new URLSearchParams({ secret }) })
  const html = await unlock.text()
  assert.match(html, /work.*8765/)
  const proof = html.match(/name="nonce" value="([^"]+)"/)?.[1]
  assert.ok(proof)
  const wrongUrl = new URL(new URL(String(base.approvalUrl)).pathname, multiUrl)
  assert.equal((await fetch(wrongUrl, { method: 'POST', headers: { origin: link.origin },
    body: new URLSearchParams({ ...approve, nonce: proof }) })).status, 403)
  assert.equal(sends, 2)

  assert.throws(() => remoteApp({ ...env, QZONE_ENABLE_SCHEDULES: '1' }, keys), /mobile approval/)
  const timedUrl = await start('1', digest, '{"work":"98765"}', '1')
  const basic = await client(timedUrl)
  assert.ok(!(await basic.listTools()).tools.some(tool => tool.name.startsWith('qzone_schedule')))
  const timed = await client(timedUrl, { scope: 'qzone.preview qzone.publish qzone.schedule' })
  const tools = (await timed.listTools()).tools.map(tool => tool.name)
  assert.ok(tools.includes('qzone_schedule_create') && tools.includes('qzone_schedule_list'))
  const draft = { text: '测试定时任务', repeat: 'once', start: '2099-01-02T08:15' }
  const create = (extra = {}) => timed.callTool({ name: 'qzone_schedule_create', arguments: { ...draft, ...extra } })
  const list = async () => readResult(await timed.callTool({ name: 'qzone_schedule_list', arguments: {} })).schedules
  assert.ok((await create({ approved: true })).isError)
  const invitation = readResult(await create())
  assert.equal(invitation.scheduled, false)
  const request = new URL(new URL(String(invitation.approvalUrl)).pathname, timedUrl)
  assert.deepEqual(await list(), [])
  const postForm = (target: URL, fields: Record<string, string>, origin = 'https://qq.example') => fetch(target, {
    method: 'POST', headers: { origin }, body: new URLSearchParams(fields)
  })
  assert.equal((await postForm(request, { secret }, 'https://wrong.example')).status, 403)
  assert.equal((await postForm(request, { secret: 'invalid' })).status, 403)
  const pageHtml = await (await postForm(request, { secret })).text()
  assert.match(pageHtml, /测试定时任务/)
  const token = pageHtml.match(/name="nonce" value="([^"]+)"/)?.[1]
  assert.ok(token)
  const dashboard = new URL('/schedules', timedUrl)
  const save = { ...draft, action: 'save', nonce: token, profile: 'work', visibility: 'private' }
  assert.equal((await postForm(dashboard, { ...save, visibility: '' })).status, 400)
  assert.equal((await postForm(dashboard, { ...save, profile: 'invalid' })).status, 400)
  assert.deepEqual(await list(), [])
  assert.equal((await postForm(dashboard, save)).status, 200)
  assert.equal((await postForm(dashboard, save)).status, 403)
  assert.equal((await postForm(request, { secret })).status, 409)
  const saved = await list()
  assert.ok(Array.isArray(saved))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].state, 'active')
  assert.equal(saved[0].profile, 'work')
  assert.equal(saved[0].nextRun, draft.start + '+08:00')
  assert.equal(sends, 2)
})
