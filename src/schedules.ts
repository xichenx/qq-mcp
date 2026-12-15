import { expectedAccount } from './profiles.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Task, Result } from './contracts.js'
import type { Tool } from './approval.js'
import { range } from './contracts.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { home } from './qzone.js'
import { chooseVisibility, names, scopes } from './approval.js'

const dir = join(home, 'schedules')
const id = z.string().uuid()
const visibility = range
const record = z.object({
  scheduleId: id,
  tool: z.enum(Object.keys(names) as Tool[]),
  description: z.string().trim().min(1).max(300),
  target: z.string().regex(/^[a-f0-9]{64}$/),
  visibility,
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

export async function scheduledInput<T extends Task>(tool: Tool, args: T): Promise<Result | T> {
  if (!args.scheduleId) return denied
  const item = await load(args.scheduleId)
  if (!item || item.tool !== tool) return denied
  if (args.visibility !== undefined && args.visibility !== item.visibility) {
    return { status: 'schedule_visibility_mismatch', message: '请在普通入口重新确认权限。' }
  }
  return {
    ...args, visibility: item.visibility,
    taskId: item.scheduleId + '/' + args.taskId,
    stillAuthorized: async () => (await load(item.scheduleId))?.revision === item.revision
  }
}

export function registerSchedules(server: McpServer, wrap: typeof import('./tools.js').wrap, fields: z.ZodRawShape = {}) {
  server.registerTool('qzone_schedule_grants', {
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
      const { scheduleId, tool, description, visibility } = item
      grants.push({ scheduleId, tool, description, visibility })
    }
    return { status: 'ready', grants }
  }))
  server.registerTool('qzone_schedule_authorize', {
    description: '创建定时任务时先调用，用户确认后将返回的 scheduleId 交给调度器。修改可见范围时传原 scheduleId 重新确认。仅管理授权，不创建计时器。',
    inputSchema: {
      ...fields, tool: record.shape.tool, description: record.shape.description,
      visibility: visibility.optional(), scheduleId: id.optional()
    }
  }, wrap(async (args: Pick<z.infer<typeof record>, 'tool' | 'description'> & Pick<Task, 'visibility' | 'scheduleId'>) => {
    const owner = target(args.tool)
    if (!owner) return { status: 'account_required' }
    const prior = args.scheduleId ? await load(args.scheduleId) : undefined
    if (args.scheduleId && (!prior || prior.tool !== args.tool || prior.description !== args.description)) return denied
    const message = [
      prior ? '修改定时授权，原权限为' + scopes[prior.visibility] : '创建定时授权',
      owner.label, names[args.tool], JSON.stringify(args.description),
      '后续执行将自动使用所选范围，不再逐次询问。建议值为' + scopes[args.visibility ?? prior?.visibility ?? 'public']
    ].join('\n')
    const choice = await chooseVisibility(server, message)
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
      return { status: 'authorized', scheduleId: item.scheduleId, visibility: item.visibility, tool: item.tool }
    })
  }))

  server.registerTool('qzone_schedule_revoke', {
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
