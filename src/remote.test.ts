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
import { readResult } from './contracts.js'

const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-remote-'))
test.after(() => rm(home, { recursive: true, force: true }))
const { remoteApp } = await import('./remote.js')
const { allowPost } = await import('./consent.js')
const env = { QQ_MCP_RESOURCE: 'https://qq.example/mcp', QQ_MCP_ISSUER: 'https://issuer.example',
  QQ_MCP_JWKS: 'https://issuer.example/keys', QQ_MCP_CLIENT_ID: 'agent', QQ_MCP_SUBJECT: 'owner',
  QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1' }

test('remote owner, scope, exact consent and one delivery across HTTP sessions', async t => {
  const pair = await generateKeyPair('ES256')
  const keys = async () => pair.publicKey
  assert.throws(() => remoteApp({ ...env, QQ_MCP_SUBJECT: '' }, keys))
  let sends = 0
  const args = { taskId: 'one', text: 'test', visibility: 'private' }
  const start = async (enabled: string, digest = '', aliases = '') => {
    const listener = remoteApp({ ...env, QZONE_PROFILES: aliases, QZONE_ALLOW_PUBLISH: enabled, QQ_MCP_APPROVAL_SHA256: digest }, keys, async (input, opts) => {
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
})
