import { expectedAccount } from './core/profiles.js'
import type { Task, Result, SessionHandler } from './core/contracts.js'
import { receipt } from './core/receipt.js'
import { home, withSession } from './providers/playwright/qzone.js'

export async function publish({ text, taskId, ...settings }: Task, {
  root = home, session = withSession, expected = expectedAccount()
}: { root?: string; session?: (run: SessionHandler) => Promise<Result>; expected?: string } = {}) {
  if (!expected || !/^\d+$/.test(expected)) return { status: 'account_required' }
  const record = await receipt(root, expected, taskId)
  const found = await record.previous()
  if (found) return found
  return session(async ({ id, prepare }) => {
    if (id !== expected) return { status: 'account_mismatch' }
    const send = await prepare(text ?? '', settings)
    return record.commit(send)
  })
}
