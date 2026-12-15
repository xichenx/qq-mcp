import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readResult } from './core/contracts.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const root = process.env.HOME = await mkdtemp(join(tmpdir(), 'qq-profiles-'))
test.after(() => rm(root, { recursive: true, force: true }))
const { profiles, browserRoot, home, expectedAccount } = await import('./core/profiles.js')
const { openBrowser, sessionPage } = await import('./providers/playwright/qzone.js')
const { currentLogin } = await import('./providers/playwright/scan.js')
const { allowPost, takePostConsent } = await import('./core/consent.js')
const { publish } = await import('./publish.js')
const env = { HOME: root, QZONE_ACCOUNT: '123456', QZONE_PROFILES: '{"work":"987654"}' }
const accounts = profiles(env)
const data = { taskId: 'same', text: 'test', visibility: 'private' as const }

test('profile names are allowlisted, parallel operations never switch each other’s account', async () => {
  for (const raw of ['{"../test":"23456"}', '{"default":"98765"}', '{"a":"123456"}', '{"a":"abc"}', '[]']) {
    assert.throws(() => profiles({ ...env, QZONE_PROFILES: raw }))
  }
  assert.throws(() => accounts.run(undefined, expectedAccount))
  assert.throws(() => accounts.run('unknown', expectedAccount))
  assert.equal(accounts.run('default', browserRoot), home)
  assert.notEqual(accounts.run('work', browserRoot), home)
  assert.notEqual(accounts.run('work', currentLogin), accounts.run('default', currentLogin))
  await allowPost({ ...data, account: '987654' })
  assert.equal(await accounts.run('default', () => takePostConsent(data)), false)
  assert.equal(await accounts.run('work', () => takePostConsent(data)), true)
  const clicks: string[] = []
  await Promise.all(accounts.names.map(name => accounts.run(name, async () => {
    const id = name === 'work' ? '987654' : '123456'
    const send = () => publish(data, { session: fn => fn({ id, prepare: async () => async () => {
      assert.equal(expectedAccount(), id)
      clicks.push(id)
    } }) })
    assert.equal((await send()).status, 'published')
    assert.equal((await send()).status, 'already_published')
  })))
  assert.deepEqual(clicks.sort(), ['123456', '987654'])
})

test('private MCP discovers masked accounts, validates selection, isolates schedule grants', async t => {
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'profiles.json'), env.QZONE_PROFILES)
  const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept', content: { visibility: '仅自己可见' } }))
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js', 'private'],
    env: { ...env, QZONE_PROFILES: '' } }))
  t.after(() => client.close())
  const call = (name: string, args = {}) => client.callTool({ name, arguments: args })
  const list = readResult(await call('qzone_accounts'))
  assert.deepEqual(list.accounts, [{ profile: 'default', suffix: '3456' }, { profile: 'work', suffix: '7654' }])
  assert.ok((await call('qzone_post', data)).isError)
  assert.ok((await call('qzone_post', { ...data, profile: 'typo' })).isError)
  assert.equal(readResult(await call('qzone_post', { ...data, profile: 'work' })).profile, 'work')
  assert.equal(readResult(await call('qzone_login_status', { profile: 'work' })).status, 'not_started')
  const grant = readResult(await call('qzone_schedule_authorize', { tool: 'qzone_post', description: 'sample', profile: 'work' }))
  assert.equal(grant.status, 'authorized')
  for (const profile of accounts.names) {
    const revoked = readResult(await call('qzone_schedule_revoke', { profile, scheduleId: grant.scheduleId }))
    assert.equal(revoked.status, profile === 'work' ? 'revoked' : 'schedule_unauthorized')
  }
})

test('isolated Chromium profiles restore tab state after a full restart without exporting credentials', async t => {
  const server = createServer((_, res) => res.end('<title>offline fixture</title>')).listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const url = 'http://127.0.0.1:' + addr.port + '/'
  const visit = (name: string, set: boolean) => accounts.run(name, async () => {
    const browser = await openBrowser(true)
    try {
      const page = await sessionPage(browser, url)
      await page.goto(url)
      const before = await page.evaluate(() => [localStorage.getItem('label'), sessionStorage.getItem('label')])
      if (set) await page.evaluate(value => {
        localStorage.setItem('label', value)
        sessionStorage.setItem('label', value)
      }, name)
      return before
    } finally { await browser.close() }
  })
  for (const name of accounts.names) assert.deepEqual(await visit(name, true), [null, null])
  for (const name of accounts.names) assert.deepEqual(await visit(name, false), [name, name])
})
