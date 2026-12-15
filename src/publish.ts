import { expectedAccount } from './profiles.js'
import type { Task, Result, SessionHandler } from './contracts.js'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { home, withSession } from './qzone.js'

export async function publish({ text, taskId, ...settings }: Task, {
  root = home, session = withSession, expected = expectedAccount()
}: { root?: string; session?: (run: SessionHandler) => Promise<Result>; expected?: string } = {}) {
  if (!expected || !/^\d+$/.test(expected)) return { status: 'account_required' }
  const dir = join(root, 'receipts')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(expected + '/' + taskId).digest('hex')
  const file = join(dir, key)
  async function previous() {
    try {
      const result = await readFile(file, 'utf8')
      return { status: result === 'published' ? 'already_published' : 'unknown' }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
    }
  }
  const found = await previous()
  if (found) return found
  return session(async ({ id, prepare }) => {
    if (id !== expected) return { status: 'account_mismatch' }
    const send = await prepare(text ?? '', settings)
    // Reserve before clicking. A crash from this point must block retries.
    try {
      await writeFile(file, 'pending', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return await previous() ?? { status: 'unknown' }
      throw error
    }
    try {
      await send()
      await writeFile(file, 'published')
      return { status: 'published' }
    } catch {
      return { status: 'unknown' }
    }
  })
}
