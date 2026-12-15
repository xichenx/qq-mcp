import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readResult } from './core/contracts.js'

const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-cli-'))
test.after(() => rm(home, { force: true, recursive: true }))
const env = { HOME: home, QZONE_ACCOUNT: '123456', QZONE_PROFILES: '{"work":"987654"}',
  QZONE_ALLOW_PUBLISH: '1', QZONE_ALLOW_ALBUMS: '1', QZONE_ALLOW_ALBUM_CREATE: '1' }
Object.assign(process.env, env)
const { invoke } = await import('./cli.js')

test('CLI and stdio MCP return identical previews and masked profiles', async t => {
  const client = new Client({ name: 'cli-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js'], env }))
  t.after(() => client.close())
  const profile = 'work'
  const shared = { taskId: 'one', visibility: 'private', profile }
  const flags = ['--task-id', 'one', '--visibility', 'private', '--profile', profile]
  for (const [command, name, args] of [
    [['accounts'], 'qzone_accounts', {}],
    [['post', 'preview', ...flags, '--text', '  hello  '], 'qzone_post', { ...shared, text: '  hello  ' }],
    [['album', 'preview', ...flags, '--name', '旅行'], 'qzone_album_create', { ...shared, name: '旅行' }],
    [['blog', 'preview', ...flags, '--title', '旅行', '--text', 'test', '--allow-repost'], 'qzone_blog',
      { ...shared, title: '旅行', text: 'test', allowRepost: true }]
  ] as const) {
    const result = await invoke([...command])
    assert.equal(result.code, 0)
    assert.deepEqual(result.data, readResult(await client.callTool({ name, arguments: args })))
    assert.ok(!JSON.stringify(result.data).includes(env.QZONE_ACCOUNT))
  }
})

test('reject ambiguous flags, missing profiles and noninteractive writes', async () => {
  const flags = ['--task-id', 'one', '--text', 'test', '--visibility', 'private']
  const post = ['post', 'preview', ...flags, '--profile', 'work']
  for (const args of [[...post, '--publish'], [...post, '--text', 'again'], [...post, '--confirmed'],
    ['post', 'preview', ...flags], ['post', 'preview', ...flags, '--profile', 'unknown']]) {
    assert.equal((await invoke(args)).code, 2)
  }
  const run = spawnSync(process.execPath, ['server.js', 'post', 'send', ...flags, '--profile', 'work'],
    { input: '3\n', encoding: 'utf8', timeout: 10000 })
  assert.equal(run.status, 1)
  assert.equal(JSON.parse(run.stdout).status, 'confirmation_required')
  assert.equal((await invoke(['post', 'send', ...flags, '--profile', 'work'], async () => undefined)).data.status, 'cancelled')
})

test('CLI uses MCP schedule consent and account-scoped grants', async () => {
  const work = ['--profile', 'work']
  const args = ['schedule', 'authorize', '--tool', 'qzone_post', '--description', 'test', ...work]
  assert.equal((await invoke(args)).data.status, 'confirmation_required')
  const grant = await invoke(args, async () => '仅自己可见')
  assert.equal(grant.data.status, 'authorized')
  assert.equal(grant.data.visibility, 'private')
  const id = String(grant.data.scheduleId)
  const list = ['schedule', 'list']
  assert.deepEqual((await invoke([...list, '--profile', 'default'])).data.grants, [])
  assert.deepEqual((await invoke([...list, ...work])).data.grants, [
    { scheduleId: id, tool: 'qzone_post', description: 'test', visibility: 'private', grantRevision: grant.data.grantRevision }
  ])
  const payload = [...work, '--task-id', 'slot1', '--text', 'test', '--schedule-id', id]
  const preview = await invoke(['schedule', 'preview', ...payload])
  assert.equal(preview.data.status, 'preview')
  assert.equal(preview.data.visibility, 'private')
  assert.equal((await invoke(['schedule', 'run', ...payload, '--visibility', 'public'])).data.status, 'schedule_visibility_mismatch')
  assert.equal((await invoke(['schedule', 'revoke', ...work, '--schedule-id', id])).data.status, 'revoked')
  assert.deepEqual((await invoke([...list, ...work])).data.grants, [])
  assert.equal((await invoke(['schedule', 'run', ...payload])).data.status, 'schedule_unauthorized')
})

test('feed CLI separates reading from likes, requires a profile and keeps preview read-only', async () => {
  const original = process.env.QZONE_ALLOW_FRIEND_FEED
  const originalLikes = process.env.QZONE_ALLOW_LIKES
  try {
    process.env.QZONE_ALLOW_FRIEND_FEED = '1'
    process.env.QZONE_ALLOW_LIKES = '0'
    assert.equal((await invoke(['feed', 'list', '--help'])).code, 0)
    assert.equal((await invoke(['feed', 'like', '--help'])).data.status, 'disabled')
    process.env.QZONE_ALLOW_LIKES = '1'
    const help = await invoke(['feed', 'preview', '--help'])
    assert.equal(help.data.tool, 'qzone_feed_like')
    assert.equal((await invoke(['feed', 'preview', '--like'])).code, 2)
    assert.equal((await invoke(['feed', 'like', '--feed-ref', 'a'.repeat(64), '--task-id', 'one'])).code, 2)
    assert.equal((await invoke(['feed', 'list', '--limit', '21', '--profile', 'work'])).code, 2)
  } finally {
    if (original === undefined) delete process.env.QZONE_ALLOW_FRIEND_FEED
    else process.env.QZONE_ALLOW_FRIEND_FEED = original
    if (originalLikes === undefined) delete process.env.QZONE_ALLOW_LIKES
    else process.env.QZONE_ALLOW_LIKES = originalLikes
  }
})

test('friend feed CLI gates comment and repost verbs and cannot promote previews to writes', async () => {
  const flags = { QZONE_ALLOW_FRIEND_FEED: '1', QZONE_ALLOW_FEED_COMMENTS: '1',
    QZONE_ALLOW_FEED_COMMENT_WRITE: '0', QZONE_ALLOW_REPOSTS: '0' }
  const original = Object.keys(flags).map(key => [key, process.env[key]] as const)
  try {
    Object.assign(process.env, flags)
    const info = async (verb: string) => (await invoke(['feed', verb, '--help'])).data
    assert.equal((await info('comments')).tool, 'qzone_feed_comments')
    assert.equal((await info('comment')).status, 'disabled')
    assert.equal((await info('repost')).status, 'disabled')
    process.env.QZONE_ALLOW_FEED_COMMENT_WRITE = '1'
    process.env.QZONE_ALLOW_REPOSTS = '1'
    assert.equal((await info('comment-preview')).tool, 'qzone_feed_comment')
    assert.equal((await info('repost-preview')).tool, 'qzone_feed_repost')
    for (const verb of ['comment-preview', 'repost-preview']) {
      assert.equal((await invoke(['feed', verb, '--publish'])).code, 2)
    }
    const args = ['--profile', 'work', '--feed-ref', 'a'.repeat(64), '--task-id', 'one']
    assert.equal((await invoke(['feed', 'repost', ...args])).code, 2)
    assert.equal((await invoke(['feed', 'comment', ...args, '--text', 'ok', '--visibility', 'private'])).code, 2)
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
