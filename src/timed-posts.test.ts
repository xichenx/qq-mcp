import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import express from 'express'
import { profiles, expectedAccount } from './core/profiles.js'
import { browserLocation } from './providers/playwright/qzone.js'
import { localTime, timedPosts, type Exclusive } from './core/timed-posts.js'
import { schedulePage } from './adapters/web/schedule-page.js'
import type { Task } from './core/contracts.js'
import { publish } from './publish.js'
import { setTimeout as wait } from 'node:timers/promises'

const config = { QZONE_ACCOUNT: '12345', QZONE_PROFILES: '{"work":"98765"}' }
const accounts = profiles(config)
const lock: Exclusive = (name, run) => accounts.run(name, () => run(expectedAccount()!))
const base = Date.parse('2027-01-01T23:58:00+08:00')
const due = base + 120000
const sample = { profile: 'work', visibility: 'private', repeat: 'daily', text: '测试', start: localTime(due) }
const day = 86400000

test('scheduler persists exact approvals, skips downtime and stops on rebind or uncertain delivery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-jobs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let now = base
  const delivered: Task[] = []
  const create = (env = config, owner = 'owner') => {
    const group = profiles(env)
    return timedPosts(group, owner, (name, run) => group.run(name, () => run(expectedAccount()!)),
      async (input, opts) => {
        assert.equal(opts?.expected, '98765')
        assert.equal(await input.stillAuthorized?.(), true)
        delivered.push(input)
        return { status: delivered.length === 1 ? 'published' : 'unknown' }
      }, () => now, root)
  }
  let store = create()
  for (const bad of [{ profile: 'missing' }, { start: '2027-02-30T12:00' }, { start: localTime(base) },
    { visibility: '' }, { repeat: 'hourly' }]) assert.equal(store.save({ ...sample, ...bad }), false)
  assert.ok(store.save(sample))
  const original = store.list()[0]
  assert.equal(create(config, 'other').list().length, 0)
  store = create()
  await store.tick()
  assert.equal(delivered.length, 0)
  now = due
  await Promise.all([store.tick(), store.tick()])
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].visibility, 'private')
  assert.equal(delivered[0].text, sample.text)
  assert.equal(store.list()[0].next, due + day)
  assert.equal(store.save({ ...sample, start: localTime(due + day) }, original), false)
  now += day * 2 + 600000
  await store.tick()
  assert.equal(store.list()[0].last?.status, 'missed')
  assert.equal(store.list()[0].next, due + 3 * day)
  now = due + day * 3
  await store.tick()
  assert.equal(store.list()[0].state, 'paused')
  assert.equal(store.list()[0].last?.status, 'unknown')
  assert.notEqual(delivered[0].taskId, delivered[1].taskId)
  assert.ok(store.save({ ...sample, start: localTime(now + day) }, store.list()[0]))
  now += day
  const changed = create({ ...config, QZONE_PROFILES: '{"work":"65432"}' })
  await changed.tick()
  assert.equal(changed.list()[0].last?.status, 'account_mismatch')
  assert.equal(delivered.length, 2)
})

test('in-flight cancellation invalidates the pre-click check and interrupted slots never retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-revoke-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let now = base
  let release!: () => void
  let sent = 0
  const store = timedPosts(accounts, 'owner', lock, async task => {
    await new Promise<void>(resolve => { release = resolve })
    if (await task.stillAuthorized?.()) sent++
    return { status: 'unknown' }
  }, () => now, root)
  assert.ok(store.save(sample))
  now = due
  const run = store.tick()
  const job = store.list()[0]
  assert.equal(job.state, 'running')
  assert.ok(store.stop(job.id, job.version, 'cancelled'))
  release()
  await run
  assert.equal(sent, 0)
  assert.equal(store.list()[0].state, 'cancelled')
  assert.ok(store.save({ ...sample, start: localTime(now + day) }))
  now += day
  const interrupted = store.tick()
  const recovered = timedPosts(accounts, 'owner', lock, async () => assert.fail('unexpected retry'), () => now, root)
  assert.equal(recovered.list().find(j => j.state === 'paused')?.last?.status, 'unknown')
  await recovered.tick()
  release()
  await interrupted
})

test('mobile form selects account and visibility, edits with a new approval, runs weekly then cancels', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-phone-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let now = base
  const deliveries: string[] = []
  const store = timedPosts(accounts, 'owner', lock, async (task, opts) => {
    deliveries.push(opts?.expected + '/' + task.visibility)
    return { status: 'published' }
  }, () => now, root)
  const app = express()
  const server = app.listen(0, '127.0.0.1')
  t.after(() => { server.close() })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const origin = 'http://127.0.0.1:' + addr.port
  const secret = randomBytes(32).toString('hex')
  schedulePage(new URL(origin), createHash('sha256').update(secret).digest('hex'), accounts, store, () => now).mount(app)
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true })
  page.setDefaultTimeout(7000)
  await page.goto(origin + '/schedules')
  await page.getByLabel('确认密钥').fill(secret)
  await page.getByText('管理任务').click()
  const choose = async (profile: string, visibility: string) => {
    assert.equal(await page.getByLabel('QQ 账号').inputValue(), '')
    assert.equal(await page.locator('input:checked').count(), 0)
    await page.getByLabel('QQ 账号').selectOption(profile)
    await page.getByLabel(visibility).check()
  }
  await choose('work', '仅自己可见')
  await page.getByLabel('说说正文').fill('<script>test</script>')
  await page.getByLabel('首次发布').fill(sample.start)
  await page.getByLabel('执行频率').selectOption('weekly')
  assert.equal(store.list().length, 0)
  await page.getByText('确认并启用定时发布').click()
  await page.locator('article').waitFor()
  assert.equal(await page.locator('article pre').textContent(), '<script>test</script>')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  now = due
  await store.tick()
  assert.equal(store.list()[0].next, due + 7 * day)
  // Open a fresh session after the first weekly run.
  await page.goto(origin + '/schedules')
  await page.getByLabel('确认密钥').fill(secret)
  await page.getByText('管理任务').click()
  await page.getByText('编辑并重新授权').click()
  await choose('default', 'QQ好友可见')
  assert.equal(store.list()[0].visibility, 'private')
  await page.getByText('确认并启用定时发布').click()
  await page.getByText('取消并撤销授权').click()
  assert.equal(store.list()[0].state, 'cancelled')
  now += 7 * day
  await store.tick()
  assert.deepEqual(deliveries, ['98765/private'])
})

test('background timer executes a confirmed single slot once via the publish receipt path', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qq-clock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let now = base
  let clicks = 0
  const store = timedPosts(accounts, 'clock', lock, (args, opts) => publish(args, {
    ...opts, root, session: run => run({ id: '98765', prepare: async (text, settings) => async () => {
      assert.equal(settings.visibility, 'private')
      assert.equal(await settings.stillAuthorized?.(), true)
      assert.equal(text, sample.text)
      clicks++
    } })
  }), () => now, root)
  const stop = store.start(10)
  t.after(stop)
  assert.ok(store.save({ ...sample, repeat: 'once' }))
  now = due
  for (let i = 0; i < 100 && store.list()[0].state !== 'finished'; i++) await wait(20)
  assert.equal(store.list()[0].last?.status, 'published')
  assert.equal(store.list()[0].state, 'finished')
  now += day
  await wait(40)
  assert.equal(clicks, 1)
})
