import { z } from 'zod'
import { profiles, expectedAccount } from './profiles.js'
import { Registry } from './registry.js'
import { scopes } from './permission.js'
import { registerSchedules } from './schedules.js'
import { accountContext } from './context.js'

// Trusted operator entry point only. Never register this as an MCP tool.
export async function approveSchedule(input: unknown, accounts = profiles(process.env, true)) {
  const schema = z.object({
    account: z.string().regex(/^\d+$/), ...accounts.fields,
    description: z.string().trim().min(1).max(300),
    visibility: z.enum(['public', 'friends', 'private']),
    dailyAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    scheduleId: z.uuid().optional()
  }).strict()
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { status: 'invalid_arguments' }
  const { account, ...args } = parsed.data
  if (!accounts.run(args.profile, () => expectedAccount() === account)) return { status: 'account_mismatch' }
  const registry = new Registry({
    supported: () => true,
    choose: async () => scopes[args.visibility]
  })
  registerSchedules(registry, accountContext(accounts).selected, accounts.fields)
  return registry.execute('qzone_schedule_authorize', { ...args, tool: 'qzone_post' })
}
