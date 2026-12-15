import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

export const home = join(homedir(), '.qq-mcp')
interface Profile { name: string; id?: string }
const context = new AsyncLocalStorage<Profile>()
export const profileName = () => context.getStore()?.name ?? 'default'
export const expectedAccount = () => context.getStore()?.id ?? process.env.QZONE_ACCOUNT

export function browserRoot() {
  const active = context.getStore()
  if (!active || active.name === 'default') return home
  if (!active.id) throw Error('Missing account')
  return join(home, 'profiles', createHash('sha256').update(active.id).digest('hex'))
}

function localProfiles() {
  try {
    return readFileSync(join(home, 'profiles.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

// Only the operator supplies account numbers. MCP callers choose an alias,
// never a filesystem path or a process-wide "current" account.
export function profiles(env = process.env, local = false) {
  const raw = env.QZONE_PROFILES || (local ? localProfiles() : undefined)
  const entries = new Map<string, string | undefined>([['default', env.QZONE_ACCOUNT || undefined]])
  if (raw) {
    try {
      const data = JSON.parse(raw)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
      for (const [name, id] of Object.entries(data)) {
        if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || name === 'default' ||
            typeof id !== 'string' || !/^[1-9]\d{4,19}$/.test(id) || [...entries.values()].includes(id)) throw Error()
        entries.set(name, id)
      }
    } catch {
      throw Error('Invalid profile configuration. Use unique aliases and QQ account strings.')
    }
  }
  const names = [...entries.keys()]
  const multiple = names.length > 1
  const fields = { profile: multiple ? z.enum(names).describe('选择本次 QQ 账号别名，使用 qzone_accounts 查看。')
    : z.literal('default').optional() }
  function run<T>(name: string | undefined, fn: () => T): T {
    const key = name ?? (multiple ? '' : 'default')
    if (!entries.has(key)) throw Error('Missing or unknown QQ profile')
    return context.run({ name: key, id: entries.get(key) }, fn)
  }
  function register(server: McpServer, includeSingle = false) {
    if (!multiple && !includeSingle) return
    server.registerTool('qzone_accounts', {
      description: '列出可用 QQ 别名和尾号。仅表示已配置，登录状态请用 qzone_status 检查。',
      inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false }
    }, async () => ({ content: [{ type: 'text', text: JSON.stringify({
      status: 'ready', accounts: names.map(profile => ({ profile, suffix: entries.get(profile)?.slice(-4) }))
    }) }] }))
  }
  return { fields, multiple, names, run, register, config: raw ?? '' }
}
export type Profiles = ReturnType<typeof profiles>
