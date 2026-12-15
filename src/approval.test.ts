import { readResult } from './core/contracts.js'
import type { TestContext } from 'node:test'
import type { ElicitRequest, ElicitResult } from '@modelcontextprotocol/sdk/types.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'

async function connect(t: TestContext, mode: string, callback?: (req: ElicitRequest) => ElicitResult) {
  const client = new Client({ name: 'test', version: '1' }, {
    capabilities: callback ? { elicitation: { form: {} } } : {}
  })
  if (callback) client.setRequestHandler(ElicitRequestSchema, callback)
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['server.js', mode],
    env: { QZONE_ALLOW_PUBLISH: '1', QZONE_ALLOW_ANDROID: '1', QZONE_ACCOUNT: '' }
  }))
  t.after(() => client.close())
  return async (name: string, extra: Record<string, unknown> = {}) => {
    const args = { taskId: 'job', text: '内容', title: '标题', publish: true, ...extra }
    const result = await client.callTool({ name, arguments: args })
    return readResult(result)
  }
}

test('normal MCP requires a choice per write and ignores claimed schedule flags', async t => {
  const call = await connect(t, 'stdio')
  assert.equal((await call('qzone_post', { scheduled: true, confirmed: true })).status, 'confirmation_required')
  let asks = 0
  const interactive = await connect(t, 'stdio', req => {
    asks++
    assert('requestedSchema' in req.params)
    const field = req.params.requestedSchema.properties.visibility
    assert('enum' in field)
    assert.deepEqual(field.enum, ['公开', 'QQ好友可见', '仅自己可见'])
    return asks === 5 ? { action: 'accept', content: { visibility: '仅自己可见' } } : { action: 'cancel' }
  })
  assert.equal((await interactive('qzone_post', { publish: false })).status, 'preview')
  assert.equal((await interactive('qzone_post')).status, 'cancelled')
  assert.equal((await interactive('qzone_blog')).status, 'cancelled')
  assert.equal((await interactive('qzone_template_blog', { sections: Array(3).fill({ heading: 'x', text: 'y' }) })).status, 'cancelled')
  assert.equal((await interactive('qzone_journal', { prepare: true, publish: false })).status, 'cancelled')
  assert.deepEqual(await interactive('qzone_post'), { status: 'account_required', visibility: 'private' })
  assert.equal(asks, 5)
})
