import type { Result } from './contracts.js'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

function receiptPath(root: string, expected: string, taskId: string) {
  const key = createHash('sha256').update(expected + '/' + taskId).digest('hex')
  return join(root, 'receipts', key)
}

export async function readReceipt(root: string, expected: string, taskId: string) {
  const file = receiptPath(root, expected, taskId)
  try {
    const result = await readFile(file, 'utf8')
    return { status: result === 'published' ? 'already_published' : 'unknown' }
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
  }
}

export async function receipt(root: string, expected: string, taskId: string) {
  await mkdir(join(root, 'receipts'), { recursive: true, mode: 0o700 })
  const file = receiptPath(root, expected, taskId)
  const previous = () => readReceipt(root, expected, taskId)
  async function commit(send: () => Promise<void>): Promise<Result> {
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
  }
  return { previous, commit }
}
