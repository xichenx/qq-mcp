import { expectedAccount } from './profiles.js'
import type { Bind, Registry } from './registry.js'
import type { Task, Result } from './contracts.js'
import type { Tool } from './permission.js'
import { range } from './contracts.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { home } from './profiles.js'
import { chooseVisibility, names, scopes } from './permission.js'

const dir = join(home, 'schedules')
const id = z.string().uuid()
const visibility = range
const record = z.object({
  scheduleId: id,
  tool: z.enum(Object.keys(names) as Tool[]),
  description: z.string().trim().min(1).max(300),
  target: z.string().regex(/^[a-f0-9]{64}$/),
  visibility,
  dailyAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  revision: id
}).strict()

function target(tool: Tool) {
  const mobile = tool === 'qzone_journal'
  const value = mobile ? process.env.QZONE_ANDROID_SERIAL : expectedAccount()
  if (!value || (!mobile && !/^\d+$/.test(value))) return null
  return {
    hash: createHash('sha256').update(value).digest('hex'),
    label: (mobile ? 'Android 设备尾号 ' : 'QQ 账号尾号 ') + value.slice(-4)
  }
}

function file(key: string) {
  return join(dir, id.parse(key) + '.json')
}

async function load(key: string) {
  try {
    const item = record.parse(JSON.parse(await readFile(file(key), 'utf8')))
    if (item.scheduleId === key && item.target === target(item.tool)?.hash) return item
  } catch {
    // Missing, incomplete or invalid records never grant access.
  }
}

const denied = { status: 'schedule_unauthorized', message: '请先在普通 MCP 入口创建定时授权。' }

// Do not hold a lock while a human is reading the form. Reject stale
// confirmations if another process updated or revoked the grant meanwhile.
async function mutate(key: string, previous: z.infer<typeof record> | undefined, change: (path: string) => Promise<Result>) {
  const lock = file(key) + '.lock'
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return { status: 'schedule_conflict' }
    throw error
  }
  try {
    if (previous && (await load(key))?.revision !== previous.revision) {
      return { status: 'schedule_conflict' }
    }
    return await change(file(key))
  } finally {
    await rmdir(lock)
  }
}

export async function scheduledInput<T extends Task>(tool: Tool, args: T, now = Date.now()): Promise<Result | T> {
  if (!args.scheduleId) return denied
  const item = await load(args.scheduleId)
  if (!item || item.tool !== tool) return denied
  if ((args.grantRevision && args.grantRevision !== item.revision) || (item.dailyAt && !args.grantRevision)) return denied
  if (args.visibility !== undefined && args.visibility !== item.visibility) {
    return { status: 'schedule_visibility_mismatch', message: '请在普通入口重新确认权限。' }
  }
  const local = new Date(now + 8 * 3600000).toISOString()
  if (item.dailyAt) {
    const due = Date.parse(local.slice(0, 10) + 'T' + item.dailyAt + ':00+08:00')
    if (now < due || now >= due + 10 * 60000) return { status: 'schedule_not_due' }
  }
  return {
    ...args, visibility: item.visibility,
    taskId: item.scheduleId + '/' + (item.dailyAt ? local.slice(0, 10) : args.taskId),
    stillAuthorized: async () => (await load(item.scheduleId))?.revision === item.revision &&
      (!item.dailyAt || (new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) === local.slice(0, 10) &&
        Date.now() >= Date.parse(local.slice(0, 10) + 'T' + item.dailyAt + ':00+08:00') &&
        Date.now() < Date.parse(local.slice(0, 10) + 'T' + item.dailyAt + ':00+08:00') + 10 * 60000))
  }
}

export function registerSchedules(registry: Registry, wrap: Bind, fields: z.ZodRawShape = {}) {
  registry.define('qzone_schedule_grants', {
    description: '列出当前账号的本地定时授权，不包含远程计时器或其他账号。手帐按 Android 设备绑定。',
    inputSchema: fields, annotations: { readOnlyHint: true, openWorldHint: false }
  }, wrap(async () => {
    const grants = []
    const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const filename of files.sort()) {
      if (!filename.endsWith('.json')) continue
      const key = id.safeParse(filename.slice(0, -5))
      if (!key.success) continue
      const item = await load(key.data)
      if (!item) continue
      const { scheduleId, tool, description, visibility, revision, dailyAt } = item
      grants.push({ scheduleId, tool, description, visibility, grantRevision: revision, ...(dailyAt ? { dailyAt, timezone: 'Asia/Shanghai' } : {}) })
    }
    return { status: 'ready', grants }
  }))
  registry.define('qzone_schedule_authorize', {
    description: '创建定时任务时确认一次，授权持久保存，无十分钟有效期。每天发布传 dailyAt（北京时间 HH:mm）。将 scheduleId、grantRevision 和 visibility 交给 WorkBuddy 调度器，用 qzone_scheduled_post 执行。修改范围或时间传原 ID 重新确认，修改账号须在新账号创建新授权并撤销旧授权。仅管理授权，不创建计时器。',
    inputSchema: {
      ...fields, tool: record.shape.tool, description: record.shape.description,
      visibility: visibility.optional(), scheduleId: id.optional(), dailyAt: record.shape.dailyAt
    }
  }, wrap(async (args: Pick<z.infer<typeof record>, 'tool' | 'description' | 'dailyAt'> & Pick<Task, 'visibility' | 'scheduleId'>) => {
    const owner = target(args.tool)
    if (!owner) return { status: 'account_required' }
    const prior = args.scheduleId ? await load(args.scheduleId) : undefined
    if (args.scheduleId && (!prior || prior.tool !== args.tool || prior.description !== args.description)) return denied
    const message = [
      prior ? '修改定时授权，原权限为' + scopes[prior.visibility] : '创建定时授权',
      owner.label, names[args.tool], JSON.stringify(args.description),
      args.dailyAt ? '每天北京时间 ' + args.dailyAt + ' 执行，授权持续有效直到撤销。' : '授权持续有效直到撤销。',
      '后续执行将自动使用所选范围，不再逐次询问。建议值为' + scopes[args.visibility ?? prior?.visibility ?? 'public']
    ].join('\n')
    const choice = await chooseVisibility(registry.confirmation, message)
    if (!('visibility' in choice)) return choice
    const item = record.parse({
      ...args, scheduleId: args.scheduleId ?? randomUUID(), target: owner.hash,
      visibility: choice.visibility, revision: randomUUID()
    })
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return mutate(item.scheduleId, prior, async path => {
      const temp = path + '.' + item.revision
      await writeFile(temp, JSON.stringify(item), { flag: 'wx', mode: 0o600 })
      await rename(temp, path)
      return { status: 'authorized', scheduleId: item.scheduleId, grantRevision: item.revision,
        visibility: item.visibility, tool: item.tool, ...(item.dailyAt ? { dailyAt: item.dailyAt, timezone: 'Asia/Shanghai' } : {}) }
    })
  }))

  registry.define('qzone_schedule_revoke', {
    description: '撤销指定定时任务授权。后续执行将被拦截。',
    inputSchema: { ...fields, scheduleId: id }
  }, wrap(async ({ scheduleId }: { scheduleId: string }) => {
    const previous = await load(scheduleId)
    if (!previous) return denied
    return mutate(scheduleId, previous, async path => {
      await unlink(path)
      return { status: 'revoked' }
    })
  }))
}
