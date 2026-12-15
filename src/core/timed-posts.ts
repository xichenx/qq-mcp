import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { postText } from '../modules/qzone/post.js'
import { range, type Result } from './contracts.js'
import { expectedAccount, home, type Profiles } from './profiles.js'
import type { Task } from './contracts.js'

const day = 86400000
const grace = 5 * 60000
export const localTime = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16)
const timestamp = (s: string) => Date.parse(s + ':00+08:00')
export const pattern = z.enum(['once', 'daily', 'weekly'])
export const startTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/).refine(s =>
  Number.isFinite(timestamp(s)) && localTime(timestamp(s)) === s)
export const plan = z.object({
  profile: z.string(), visibility: range, text: postText, repeat: pattern, start: startTime
}).strict()
const record = plan.extend({
  id: z.uuid(), version: z.uuid(), binding: z.string().regex(/^[a-f0-9]{64}$/),
  suffix: z.string(), next: z.number().int().positive(),
  state: z.enum(['active', 'running', 'paused', 'finished', 'cancelled']),
  last: z.object({ at: z.number(), status: z.string() }).optional()
})
export type Job = z.infer<typeof record>
import type { Exclusive } from './context.js'
export type { Exclusive } from './context.js'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

// Single writer per volume. No await between revision check and atomic replacement.
export function timedPosts(accounts: Profiles, owner: string, exclusive: Exclusive, send: (task: Task, options?: { expected?: string }) => Promise<Result>,
  now = Date.now, root = home) {
  const dir = join(root, 'timed-posts')
  const file = join(dir, hash(owner) + '.json')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let jobs: Job[] = []
  let stored: string | undefined
  try {
    stored = readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  if (stored !== undefined) {
    const parsed = z.array(record).safeParse(JSON.parse(stored))
    if (!parsed.success) throw Error('Invalid schedule store')
    jobs = parsed.data
  }
  const find = (id: string) => jobs.find(j => j.id === id)
  function replace(job: Job) {
    const next = jobs.filter(j => j.id !== job.id).concat(job)
    const temp = file + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
    renameSync(temp, file)
    jobs = next
  }
  function finish(job: Job, status: string) {
    if (find(job.id)?.version !== job.version) return
    const interval = job.repeat === 'daily' ? day : job.repeat === 'weekly' ? 7 * day : 0
    const advance = ['published', 'already_published', 'missed'].includes(status)
    const steps = interval ? Math.max(1, Math.floor((now() - job.next) / interval) + 1) : 0
    replace({ ...job, version: randomUUID(), last: { at: job.next, status },
      state: !advance ? 'paused' : interval ? 'active' : 'finished',
      next: job.next + steps * interval })
  }
  // A crash between claiming a slot and recording the response must never cause a resend.
  for (const job of jobs) if (job.state === 'running') finish(job, 'unknown')

  function save(input: unknown, previous?: Pick<Job, 'id' | 'version'>) {
    const parsed = plan.safeParse(input)
    if (!parsed.success || !accounts.names.includes(parsed.data.profile) || timestamp(parsed.data.start) <= now()) {
      return false
    }
    const prior = previous && find(previous.id)
    if (previous && (!prior || prior.version !== previous.version || !['active', 'paused'].includes(prior.state))) return false
    const data = parsed.data
    const account = accounts.run(data.profile, expectedAccount)
    if (!account) return false
    replace({ ...data, id: prior?.id ?? randomUUID(), version: randomUUID(),
      state: 'active', next: timestamp(data.start), binding: hash(account), suffix: account.slice(-4) })
    return true
  }
  function stop(id: string, version: string, state: 'paused' | 'cancelled') {
    const job = find(id)
    if (!job || job.version !== version || !['active', 'running', 'paused'].includes(job.state)) return false
    replace({ ...job, state, version: randomUUID(),
      last: job.state === 'running' ? { at: job.next, status: 'unknown' } : job.last })
    return true
  }
  let ticking = false
  async function tick() {
    if (ticking) return
    ticking = true
    try {
      for (const job of jobs.filter(j => j.state === 'active').sort((a, b) => a.next - b.next)) {
        if (find(job.id)?.version !== job.version || job.next > now()) continue
        if (!accounts.names.includes(job.profile)) { finish(job, 'account_mismatch'); continue }
        if (now() - job.next >= grace) { finish(job, 'missed'); continue }
        await exclusive(job.profile, async account => {
          if (hash(account) !== job.binding) {
            finish(job, 'account_mismatch')
            return { status: 'account_mismatch' }
          }
          const running: Job = { ...job, state: 'running' }
          replace(running)
          const stillAuthorized = async () => {
            const current = find(job.id)
            return current?.version === job.version && current.state === 'running' &&
              now() >= job.next && now() - job.next < grace
          }
          let result: Result
          try {
            result = await send({ text: job.text, visibility: job.visibility,
              taskId: 'remote/' + job.id + '/' + job.next, stillAuthorized }, { expected: account })
          } catch {
            result = { status: 'unknown' }
          }
          finish(job, result.status)
          return result
        })
      }
    } finally { ticking = false }
  }
  function start(intervalMs = 10000) {
    const poll = () => void tick().catch(() => console.error('Timed post check failed'))
    const timer = setInterval(poll, intervalMs)
    poll()
    return () => clearInterval(timer)
  }
  return { start, list: () => jobs.map(({ binding, ...job }) => ({ ...job })), save, stop, tick }
}
export type TimedPosts = ReturnType<typeof timedPosts>
