import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readResult, type Result } from './core/contracts.js'

const home = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-private-'))
process.env.QZONE_ACCOUNT = '12345'
const { loginController, ensureLogin } = await import('./providers/playwright/scan.js')
const { allowPost, takePostConsent } = await import('./core/consent.js')
test.after(() => rm(home, { recursive: true, force: true }))

test('only matching one-time private text consent takes precedence over a form', async () => {
  const { localRegistry } = await import('./modules/qzone/local.js')
  const { providers } = await import('./providers/index.js')
  const env = { QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1' }
  const args = { text: '文案✨', taskId: 'private-form', visibility: 'public', publish: true }
  let forms = 0
  let sends = 0
  const options = {
    env, confirmation: { supported: () => true, choose: async () => { forms++; return undefined } },
    provider: { ...providers, publish: async () => { sends++; return { status: 'published' } } }
  }
  const registry = localRegistry({ ...options, privateHost: true })
  await allowPost({ account: '12345', text: args.text, taskId: args.taskId, visibility: args.visibility })
  assert.equal((await localRegistry(options).execute('qzone_post', args)).status, 'cancelled')
  for (const change of [{ text: 'other' }, { visibility: 'private' }, { taskId: 'other' }]) {
    assert.equal((await registry.execute('qzone_post', { ...args, ...change })).status, 'cancelled')
  }
  assert.equal((await registry.execute('qzone_post', { ...args, publish: false })).status, 'preview')
  assert.equal((await registry.execute('qzone_post', args)).status, 'published')
  assert.equal((await registry.execute('qzone_post', args)).status, 'cancelled')
  assert.equal(forms, 5)
  assert.equal(sends, 1)
})

test('login requests share a running scan, complete or fail without exposing secrets', async () => {
  let finish!: (result: Result) => void
  let calls = 0
  const login = loginController(() => {
    calls++
    return new Promise(resolve => { finish = resolve })
  })
  assert.equal(login.status().status, 'not_started')
  assert.equal(login.start().status, 'checking_session')
  login.start()
  assert.equal(calls, 1)
  finish({ status: 'ready' })
  await setImmediate()
  assert.equal(login.pending, false)
  assert.equal(login.status().status, 'ready')
  const broken = loginController(async () => { throw Error('secret') })
  broken.start()
  await setImmediate()
  assert.equal(broken.status().status, 'login_failed')
  assert.doesNotMatch(JSON.stringify(broken.status()), /secret/)
})

test('operator confirmation binds all text fields, account and visibility and can be consumed only once', async () => {
  const args = { taskId: 'unique', text: 'test', visibility: 'private' } as const
  await allowPost({ ...args, account: '12345' })
  process.env.QZONE_ACCOUNT = '99999'
  assert.equal(await takePostConsent(args), false)
  process.env.QZONE_ACCOUNT = '12345'
  for (const change of [{ text: 'new' }, { visibility: 'public' as const }, { taskId: 'new' }, { photos: ['photo'] }, { video: 'file' } ]) {
    assert.equal(await takePostConsent({ ...args, ...change }), false)
  }
  const results = await Promise.all([takePostConsent(args), takePostConsent(args)])
  assert.equal(results.filter(Boolean).length, 1)
  assert.equal(await takePostConsent(args), false)
})

test('private MCP exposes login and actions but rejects unconfirmed writes', async t => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js', 'private'],
    env: { HOME: home, QZONE_ALLOW_PUBLISH: '1', QZONE_ACCOUNT: '12345' } }))
  t.after(() => client.close())
  const tools = (await client.listTools()).tools.map(tool => tool.name)
  for (const name of ['qzone_login', 'qzone_login_status', 'qzone_post', 'qzone_post_preview', 'qzone_schedule_authorize']) assert.ok(tools.includes(name))
  const call = async (name: string, args = {}) => readResult(await client.callTool({ name, arguments: args }))
  assert.equal((await call('qzone_login_status')).status, 'not_started')
  assert.equal((await call('qzone_post', { text: 'test', taskId: 'no', visibility: 'private', publish: true, confirmed: true })).status, 'confirmation_required')
})

test('only an explicit login challenge requests a scan, with concurrent requests coalesced', async () => {
  let opened = 0
  const open = async () => {
    opened++
    return { status: 'ready' }
  }
  for (const status of ['ready', 'account_mismatch', 'composer_missing', 'account_required']) {
    const result = await ensureLogin(() => assert.fail('unexpected QR'), undefined, async () => ({ status }), open)
    assert.equal(result.status, status)
  }
  assert.equal(opened, 0)
  let finish!: (value: Result) => void
  const controller = loginController(onScan => ensureLogin(onScan, undefined,
    async () => ({ status: 'login_required' }), async () => {
      opened++
      return new Promise(resolve => { finish = resolve })
    }))
  assert.equal(controller.start().status, 'checking_session')
  await setImmediate()
  assert.equal(controller.start().status, 'waiting_for_scan')
  assert.equal(opened, 1)
  finish({ status: 'ready' })
  await setImmediate()
  assert.equal(controller.status().status, 'ready')
})
