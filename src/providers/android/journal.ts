import type { Task, Result } from '../../core/contracts.js'
import { z } from 'zod'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

let busy = false

export async function journal({ text, taskId, visibility, prepare }: Task & { text: string; prepare: boolean }) {
  if (!prepare) return { status: 'preview', text, taskId, visibility }
  if (process.env.QZONE_ALLOW_ANDROID !== '1' || !process.env.QZONE_ANDROID_SERIAL) {
    return { status: 'disabled' }
  }
  if (busy) return { status: 'busy' }
  busy = true
  try {
    return await new Promise<Result>(resolve => {
      const child = execFile('python3', [fileURLToPath(new URL('../../../android/journal.py', import.meta.url))],
        { timeout: 155000 }, (err, output) => {
          try {
            resolve(err ? { status: 'unknown' } : z.object({ status: z.enum(['prepared', 'already_prepared', 'unknown']) }).parse(JSON.parse(output)))
          } catch {
            resolve({ status: 'unknown' })
          }
        })
      if (!child.stdin) return resolve({ status: 'unknown' })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify({ text, taskId, visibility }))
    })
  } finally {
    busy = false
  }
}
