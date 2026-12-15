import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const temp = await mkdtemp(join(tmpdir(), 'qq-recurring-'))
process.env.HOME = temp
process.env.QZONE_ACCOUNT = '12345'
const { approveSchedule } = await import('./core/schedule-consent.js')
const { localRegistry } = await import('./modules/qzone/local.js')
const { providers } = await import('./providers/index.js')
const { profiles } = await import('./core/profiles.js')
const { receipt } = await import('./core/receipt.js')
test.after(() => rm(temp, { recursive: true, force: true }))

test('daily authority survives restarts and days, binds scope/revision/account and deduplicates each day', async () => {
  const realNow = Date.now
  let now = Date.parse('2026-12-15T09:00:00+08:00')
  Date.now = () => now
  try {
    const config = { account: '12345', description: '每天早安', visibility: 'private', dailyAt: '09:00' }
    const result = await approveSchedule(config) as unknown as Record<string, string>
    assert.equal(result.status, 'authorized')
    assert.equal(result.dailyAt, '09:00')
    let sends = 0
    let forms = 0
    const env = { QZONE_ACCOUNT: '12345', QZONE_ALLOW_PUBLISH: '1' }
    function server(account = '12345') {
      return localRegistry({
        env: { ...env, QZONE_ACCOUNT: account }, privateHost: true,
        confirmation: { supported: () => true, choose: async () => { forms++; throw Error('no form during scheduled execution') } },
        provider: { ...providers, publish: async (task) => {
          if (!await task.stillAuthorized?.()) return { status: 'schedule_unauthorized' }
          const record = await receipt(temp, account, task.taskId)
          return await record.previous() ?? record.commit(async () => { sends++ })
        } }
      })
    }
    const args = { text: '早安', taskId: 'agent-can-change-this', scheduleId: result.scheduleId,
      grantRevision: result.grantRevision, visibility: 'private', publish: true }
    const tool = 'qzone_scheduled_post'
    assert.equal((await server().execute(tool, { ...args, grantRevision: undefined })).status, 'invalid_arguments')
    assert.equal((await server().execute(tool, { ...args, visibility: 'public' })).status, 'schedule_visibility_mismatch')
    assert.equal((await server('99999').execute(tool, args)).status, 'schedule_unauthorized')
    assert.equal((await server().execute(tool, args)).status, 'published')
    assert.equal((await server().execute(tool, { ...args, taskId: 'another' })).status, 'already_published')
    now += 86400000 // No ten-minute consent file is used. A fresh server reuses persistent authority.
    assert.equal((await server().execute(tool, args)).status, 'published')
    assert.equal(sends, 2)
    now += 11 * 60000
    assert.equal((await server().execute(tool, args)).status, 'schedule_not_due')
    now -= 11 * 60000
    assert.equal((await approveSchedule({ ...config, visibility: 'public', account: '99999',
      scheduleId: result.scheduleId })).status, 'account_mismatch')
    const updated = await approveSchedule({ ...config, visibility: 'public',
      scheduleId: result.scheduleId }) as unknown as Record<string, string>
    assert.equal(updated.status, 'authorized')
    assert.notEqual(updated.grantRevision, result.grantRevision)
    assert.equal((await server().execute(tool, args)).status, 'schedule_unauthorized')
    // Updating a grant does not allow a second post in the same day.
    assert.equal((await server().execute(tool, { ...args, visibility: 'public',
      grantRevision: updated.grantRevision })).status, 'already_published')
    assert.equal((await server().execute('qzone_schedule_revoke', { scheduleId: result.scheduleId })).status, 'revoked')
    assert.equal((await server().execute(tool, { ...args, visibility: 'public',
      grantRevision: updated.grantRevision })).status, 'schedule_unauthorized')
    assert.equal(forms, 0)
    assert.equal(sends, 2)
  } finally { Date.now = realNow }
})

test('new account requires its own confirmed grant; stale permission forms cannot grant access', async () => {
  const accounts = profiles({ QZONE_ACCOUNT: '12345', QZONE_PROFILES: '{"work":"99999"}' })
  const config = { account: '12345', profile: 'default', description: 'daily', visibility: 'private', dailyAt: '10:30' }
  const created = await approveSchedule(config, accounts) as unknown as Record<string, string>
  assert.equal(created.status, 'authorized')
  assert.equal((await approveSchedule({ ...config, account: '99999', profile: 'work',
    scheduleId: created.scheduleId }, accounts)).status, 'schedule_unauthorized')
  const ownGrant = await approveSchedule({ ...config, account: '99999', profile: 'work' }, accounts) as unknown as Record<string, string>
  assert.equal(ownGrant.status, 'authorized')
  assert.notEqual(ownGrant.scheduleId, created.scheduleId)
  const registry = localRegistry({
    env: { QZONE_ACCOUNT: '12345' },
    confirmation: { supported: () => true, choose: async () => undefined }
  })
  assert.equal((await registry.execute('qzone_schedule_authorize', {
    tool: 'qzone_post', description: config.description, scheduleId: created.scheduleId,
    visibility: 'public', dailyAt: '11:30'
  })).status, 'cancelled')
  const grants = await registry.execute('qzone_schedule_grants', {}) as unknown as { grants: { visibility: string }[] }
  assert.ok(grants.grants.some(g => g.visibility === 'private'))
})
