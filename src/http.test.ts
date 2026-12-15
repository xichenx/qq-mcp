import { readResult } from './core/contracts.js'
import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-http-test-'))
process.env.QZONE_ACCOUNT = '12345'
process.env.QZONE_ALLOW_PUBLISH = '1'
const { listen, portOf } = await import('./adapters/mcp/http.js')

test('HTTP auth, discovery and cross-platform previews', async t => {
  t.after(() => rm(home, { recursive: true, force: true }))
  const token = randomBytes(32).toString('hex')
  assert.throws(() => listen('', 0))
  const app = listen(token, 0)
  await once(app, 'listening')
  const url = new URL('http://127.0.0.1:' + portOf(app) + '/mcp')
  const client = new Client({ name: 'scheduler', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  let accept = false
  client.setRequestHandler(ElicitRequestSchema, () => accept
    ? { action: 'accept', content: { visibility: '仅自己可见' } } : { action: 'decline' })
  t.after(async () => { await client.close(); app.close() })
  assert.equal((await fetch(url, { method: 'POST' })).status, 401)
  const headers = { Authorization: 'Bearer ' + token }
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://example.org' } })).status, 403)
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
  assert.equal((await client.listTools()).tools.length, 8)
  const payload = { text: '早安', taskId: 'morning-01' }
  const denied = await client.callTool({ name: 'qzone_post', arguments: { ...payload, publish: true } })
  assert.equal(readResult(denied).status, 'cancelled')
  const grantRequest = { name: 'qzone_schedule_authorize', arguments: { tool: 'qzone_post', description: '每天早安' } }
  const read = async (c: Client, req: CallToolRequest['params']) => readResult(await c.callTool(req))
  assert.equal((await read(client, grantRequest)).status, 'cancelled')
  accept = true
  const { scheduleId } = await read(client, grantRequest)
  const key = randomBytes(32).toString('hex')
  const runner = listen(key, 0, { scheduled: true })
  await once(runner, 'listening')
  const job = new Client({ name: 'runner', version: '1' })
  t.after(async () => { await job.close(); runner.close() })
  const endpoint = new URL('http://127.0.0.1:' + portOf(runner) + '/mcp')
  await job.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: 'Bearer ' + key } }
  }))
  const run = (extra: Record<string, unknown>) => read(job, { name: 'qzone_post', arguments: { ...payload, ...extra } })
  assert.equal((await run({ publish: true })).status, 'schedule_unauthorized')
  assert.equal((await run({ scheduleId })).visibility, 'private')
  assert.equal((await run({ scheduleId, visibility: 'public', publish: true })).status, 'schedule_visibility_mismatch')
  const sections = Array(3).fill({ heading: '标题', text: '正文' })
  for (const [name, args] of [
    ['qzone_post', payload], ['qzone_journal', payload],
    ['qzone_blog', { ...payload, title: '标题' }],
    ['qzone_template_blog', { taskId: 'test', title: '标题', sections }]
  ] as const) {
    for (const visibility of [undefined, 'private', 'friends']) {
      const result = await client.callTool({ name, arguments: { ...args, visibility } })
      const data = readResult(result)
      assert.equal(data.status, 'preview')
      assert.equal(data.visibility, visibility ?? 'public')
    }
  }
  for (const [name, args] of [['qzone_journal', { ...payload, publish: true }],
    ['qzone_template_blog', { ...payload, title: '标题', sections: [] }]] as const) {
    assert.equal((await client.callTool({ name, arguments: args })).isError, true)
  }
})
