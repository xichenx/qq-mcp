import { expectedAccount } from './profiles.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { draft } from './post.js'
import { home } from './qzone.js'
import type { Task } from './contracts.js'

const dir = join(home, 'post-consent')
const validity = 10 * 60 * 1000
const schema = draft.extend({ account: z.string().regex(/^\d+$/) }).strict()
const filename = (key: string) => join(dir, key + '.json')
function digest(data: z.infer<typeof schema>) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

// Only the operator CLI can issue a grant. No MCP tool can write this file.
export async function allowPost(input: unknown) {
  const data = schema.parse(input)
  const key = digest(data)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const expires = Date.now() + validity
  const temp = join(dir, randomUUID())
  await writeFile(temp, JSON.stringify({ key, expires }), { flag: 'wx', mode: 0o600 })
  await rename(temp, filename(key))
  return { expires, suffix: data.account.slice(-4), visibility: data.visibility }
}

export async function takePostConsent(args: Task, account = expectedAccount()) {
  if (args.video || args.photos || args.scheduleId) return false
  const parsed = schema.safeParse({ account, taskId: args.taskId,
    text: args.text, visibility: args.visibility })
  if (!parsed.success) return false
  const key = digest(parsed.data)
  const path = filename(key)
  const claimed = join(dir, randomUUID())
  try {
    await rename(path, claimed)
    const grant = JSON.parse(await readFile(claimed, 'utf8'))
    if (grant.key !== key || !Number.isSafeInteger(grant.expires)) return false
    return grant.expires > Date.now() && grant.expires <= Date.now() + validity
  } catch {
    return false
  } finally {
    await unlink(claimed).catch(() => {})
  }
}
