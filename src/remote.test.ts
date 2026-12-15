import test from 'node:test'
import assert from 'node:assert/strict'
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
  const start = async (enabled: string) => {
    const listener = remoteApp({ ...env, QZONE_ALLOW_PUBLISH: enabled }, keys, async (input, opts) => {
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
})
