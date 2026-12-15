import { readResult, type Task } from './core/contracts.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { authorize } from './approval.js'

test('schedule grants persist, require confirmation on edits, and fail closed', async t => {
  const home = await mkdtemp(join(tmpdir(), 'qq-schedules-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  let prompts = 0
  let answer: string | null = '仅自己可见'
  async function connect(mode: string, account = '1234') {
    const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
    client.setRequestHandler(ElicitRequestSchema, req => {
      prompts++
      assert.match(req.params.message, /早安/)
      return answer ? { action: 'accept', content: { visibility: answer } } : { action: 'cancel' }
    })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ['server.js', mode],
      env: { HOME: home, QZONE_ACCOUNT: account, QZONE_ALLOW_PUBLISH: '0', QZONE_SCHEDULE_VISIBILITY: 'public' }
    }))
    t.after(() => client.close())
    if (mode === 'scheduled') assert.equal((await client.listTools()).tools.length, 5)
    return async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      return readResult(result)
    }
  }
  const reg = await connect('stdio')
  const execute = await connect('scheduled')
  const config = { tool: 'qzone_post', description: '每天 9 点早安' }
  const call = { taskId: 'day1', text: '早安' }
  const grant = 'qzone_schedule_authorize'
  const post = 'qzone_post'
  assert.equal((await execute(post, { ...call, publish: true })).status, 'schedule_unauthorized')
  const created = await reg(grant, config)
  assert.equal(created.status, 'authorized')
  assert.equal(created.visibility, 'private')
  const { scheduleId } = created
  assert(typeof scheduleId === 'string')
  assert.deepEqual(await reg('qzone_schedule_grants', {}), {
    status: 'ready', grants: [{ ...config, scheduleId, visibility: 'private', grantRevision: created.grantRevision }]
  })
  const otherAccount = await connect('stdio', '9999')
  assert.deepEqual((await otherAccount('qzone_schedule_grants', {})).grants, [])
  const task = { ...call, scheduleId }
  assert.equal((await execute(post, task)).visibility, 'private')
  assert.equal((await execute(post, { ...task, publish: true })).status, 'disabled')
  assert.equal((await execute(post, { ...task, visibility: 'public' })).status, 'schedule_visibility_mismatch')
  assert.equal((await execute('qzone_blog', { ...task, title: '标题' })).status, 'schedule_unauthorized')
  const other = await connect('scheduled', '9999')
  assert.equal((await other(post, task)).status, 'schedule_unauthorized')
  const restart = await connect('scheduled')
  assert.equal((await restart(post, { ...task, taskId: 'day2' })).visibility, 'private')
  assert.equal(prompts, 1)
  answer = null
  const update = { ...config, scheduleId, visibility: 'friends' }
  assert.equal((await reg(grant, update)).status, 'cancelled')
  assert.equal((await execute(post, task)).visibility, 'private')
  answer = 'QQ好友可见'
  assert.equal((await reg(grant, update)).visibility, 'friends')
  assert.equal((await execute(post, task)).visibility, 'friends')
  assert.equal((await execute(post, { ...task, visibility: 'private' })).status, 'schedule_visibility_mismatch')
  assert.equal(prompts, 3)
  assert.equal((await reg('qzone_schedule_revoke', { scheduleId })).status, 'revoked')
  assert.equal((await execute(post, task)).status, 'schedule_unauthorized')
  await writeFile(join(home, '.qq-mcp', 'schedules', scheduleId + '.json'), '{}')
  assert.equal((await execute(post, task)).status, 'schedule_unauthorized')
})

test('scheduled write checks grant again without prompting', async () => {
  let writes = 0
  const server = new McpServer({ name: 'test', version: '1' })
  const action = async (args: Task) => { writes++; return { status: args.visibility ?? 'missing' } }
  const args: Task = { taskId: 'daily', visibility: 'private', stillAuthorized: async () => true }
  assert.deepEqual(await authorize(server, 'qzone_post', args, true, action), { status: 'private' })
  args.stillAuthorized = async () => false
  assert.equal((await authorize(server, 'qzone_post', args, true, action)).status, 'schedule_unauthorized')
  assert.equal(writes, 1)
})
