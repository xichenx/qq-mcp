import { readResult } from './core/contracts.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { generateKeyPair, SignJWT } from 'jose'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { oauthConfig, previewApp } from './adapters/mcp/oauth.js'
import { compose } from './adapters/mcp/modules.js'
import { postPreview } from './adapters/mcp/preview-module.js'

const input = { text: 'ChatGPT 定时发布测试', taskId: 'preview-test', visibility: 'private' }
async function verify(client: Client) {
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['qzone_post_preview'])
  const call = (args: Record<string, unknown>) => client.callTool({ name: 'qzone_post_preview', arguments: args })
  const result = readResult(await call(input))
  assert.equal(result?.published, false)
  assert.equal(result?.visibility, 'private')
  assert.match(String(result?.receipt), /^[0-9a-f-]{36}$/)
  assert.equal((await call({ ...input, visibility: undefined })).isError, true)
  assert.equal((await call({ ...input, publish: true })).isError, true)
}

test('isolated stdio only offers explicit previews', async t => {
  assert.throws(() => compose([postPreview, postPreview]), /Duplicate/)
  const client = new Client({ name: 'test', version: '1' })
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('./preview.js', import.meta.url))],
    env: { QZONE_ALLOW_PUBLISH: '1', QZONE_ALLOW_ANDROID: '1' } }))
  await verify(client)
})

test('OAuth discovery, JWT access checks and isolated HTTP MCP', async t => {
  const env = { QQ_MCP_RESOURCE: 'https://qq.example/mcp', QQ_MCP_ISSUER: 'https://issuer.example',
    QQ_MCP_JWKS: 'https://issuer.example/keys' }
  assert.throws(() => oauthConfig({ ...env, QQ_MCP_RESOURCE: 'http://qq.example/mcp' }))
  const config = oauthConfig(env)
  const pair = await generateKeyPair('ES256')
  const listener = previewApp(config, async () => pair.publicKey).listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => { listener.close() })
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const url = new URL('http://127.0.0.1:' + address.port + '/mcp')
  const challenge = await fetch(url)
  assert.equal(challenge.status, 401)
  assert.match(challenge.headers.get('www-authenticate')!, /resource_metadata=/)
  const meta = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', url))
  assert.deepEqual(await meta.json(), { resource: env.QQ_MCP_RESOURCE,
    authorization_servers: [env.QQ_MCP_ISSUER], scopes_supported: ['qzone.preview'] })
  const headers = async (claims = {}) => ({ Authorization: 'Bearer ' + await new SignJWT({
    aud: env.QQ_MCP_RESOURCE, iss: env.QQ_MCP_ISSUER, sub: 'test', client_id: 'test',
    scope: 'qzone.preview', exp: Math.floor(Date.now() / 1000) + 120, ...claims
  }).setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' }).sign(pair.privateKey) })
  for (const claims of [{ aud: 'different' }, { exp: 1 }, { iss: 'wrong' }]) {
    assert.equal((await fetch(url, { headers: await headers(claims) })).status, 401)
  }
  assert.equal((await fetch(url, { headers: await headers({ scope: 'other' }) })).status, 403)
  const client = new Client({ name: 'test', version: '1' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: await headers() } }))
  await verify(client)
})
