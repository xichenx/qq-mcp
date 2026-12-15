import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { Registry } from './core/registry.js'
import { policy } from './core/policy.js'
import { readResult } from './core/contracts.js'
import { accountContext } from './core/context.js'
import { expectedAccount, profiles } from './core/profiles.js'
import { localRegistry } from './modules/qzone/local.js'
import { providers } from './providers/index.js'
import { routes } from './adapters/cli/commands.js'

const env = { QZONE_ACCOUNT: '12345', QZONE_PROFILES: '{"work":"67890"}', QZONE_ALLOW_PUBLISH: '1' }

test('core validates inputs, rejects duplicate registrations and keeps errors private', async () => {
  const registry = new Registry()
  const config = { description: 'test', inputSchema: { n: z.number() } }
  let calls = 0
  registry.define('sample', config, async () => { calls++; throw Error('secret') })
  assert.throws(() => registry.define('sample', config, async () => ({ status: 'ready' })), /Duplicate/)
  assert.equal((await registry.execute('unknown', {})).status, 'disabled')
  assert.equal((await registry.execute('sample', {})).status, 'invalid_arguments')
  assert.equal(calls, 0)
  const result = await registry.execute('sample', { n: 1 })
  assert.equal(result.status, 'unavailable')
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('shared account lock isolates profiles and releases after an exception', async () => {
  const first = accountContext(profiles(env))
  const second = accountContext(profiles(env))
  await assert.rejects(first.exclusive('work', async () => {
    assert.equal(expectedAccount(), '67890')
    const blocked = await second.exclusive('work', async () => assert.fail('must not run'))
    assert.equal(blocked.status, 'busy')
    await second.exclusive('default', async id => {
      assert.equal(id, '12345')
      return { status: 'ready' }
    })
    assert.equal(expectedAccount(), '67890')
    throw Error('released')
  }), /released/)
  assert.equal((await second.exclusive('work', async () => ({ status: 'ready' }))).status, 'ready')
})

test('provider replacement preserves confirmation and scheduled authorization without a browser', async () => {
  let sends = 0
  const provider = { ...providers, publish: async (task: import('./core/contracts.js').Task) => {
    assert.equal(task.visibility, 'private')
    assert.equal(expectedAccount(), '67890')
    sends++
    return { status: 'published' }
  } }
  const args = { text: 'test', taskId: 'one', profile: 'work', publish: true }
  const normal = localRegistry({ env, provider })
  const scheduled = localRegistry({ env, provider, scheduled: true })
  assert.equal((await normal.execute('qzone_post', args)).status, 'confirmation_required')
  assert.equal((await scheduled.execute('qzone_post', args)).status, 'schedule_unauthorized')
  assert.equal(sends, 0)
  const confirmed = localRegistry({ env, provider, confirmation: {
    supported: () => true, choose: async () => '仅自己可见'
  } })
  assert.equal((await confirmed.execute('qzone_post', args)).status, 'published')
  assert.equal(sends, 1)
})

test('CLI routes resolve and scheduled tools stay allowlisted under all switches', () => {
  const all = { ...env, ...Object.fromEntries(Object.keys(process.env).filter(k => k.startsWith('QZONE_ALLOW_')).map(k => [k, '1'])),
    QZONE_ALLOW_FRIEND_FEED: '1', QZONE_ALLOW_LIKES: '1', QZONE_ALLOW_FEED_COMMENTS: '1',
    QZONE_ALLOW_FEED_COMMENT_WRITE: '1', QZONE_ALLOW_REPOSTS: '1', QZONE_ALLOW_READ_POSTS: '1',
    QZONE_ALLOW_INTERACTIONS: '1', QZONE_ALLOW_INTERACTION_WRITE: '1', QZONE_ALLOW_ALBUMS: '1',
    QZONE_ALLOW_ALBUM_CREATE: '1' }
  const normal = localRegistry({ env: all })
  const scheduled = localRegistry({ env: all, scheduled: true })
  assert.deepEqual(scheduled.list().map(t => t.name).sort(),
    ['qzone_accounts', 'qzone_blog', 'qzone_journal', 'qzone_post', 'qzone_status', 'qzone_template_blog'])
  for (const [command, [name, action]] of routes) {
    const tool = (command === 'schedule run' || command === 'schedule preview' ? scheduled : normal).get(name)
    assert.ok(tool, command)
    if (action) assert.ok(action in tool.schema.shape)
  }
  assert.ok(!policy(all, ['qzone.feed.comments.write', 'qzone.feed']).allows('qzone.feed.comments.write'))
  assert.ok(!policy({}, ['qzone.feed']).allows('qzone.feed'))
})

test('posts mode exposes only login, status and post even if unrelated features are enabled', async t => {
  const home = await mkdtemp(join(tmpdir(), 'qq-posts-mode-'))
  const client = new Client({ name: 'post-only', version: '1' })
  t.after(async () => { await client.close(); await rm(home, { recursive: true, force: true }) })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js', 'posts'],
    env: { HOME: home, QZONE_ACCOUNT: '12345', QZONE_ALLOW_FRIEND_FEED: '1', QZONE_ALLOW_ALBUMS: '1' } }))
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(),
    ['qzone_login', 'qzone_login_status', 'qzone_post', 'qzone_status'])
  const post = (publish: boolean) => client.callTool({ name: 'qzone_post',
    arguments: { text: 'preview', taskId: 'one', visibility: 'private', publish } })
  assert.equal(readResult(await post(false)).status, 'preview')
  assert.equal(readResult(await post(true)).status, 'disabled')
})
