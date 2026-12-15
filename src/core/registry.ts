import { z } from 'zod'
import type { Result } from './contracts.js'

export interface Confirmation {
  supported(): boolean
  choose(message: string, choices: string[]): Promise<string | undefined>
}
export const noConfirmation: Confirmation = { supported: () => false, choose: async () => undefined }

interface Definition {
  description: string
  inputSchema: z.ZodRawShape | z.ZodObject
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean }
}
export type Handler<T> = (input: T) => Promise<Result>
export type Bind = <T>(handler: Handler<T>) => Handler<T>

export interface Capability extends Definition {
  name: string
  schema: z.ZodObject
  execute(input: unknown): Promise<Result>
}

const success = new Set(['liked', 'already_liked', 'already_processed', 'created', 'authorized', 'revoked',
  'ready', 'preview', 'published', 'already_published', 'prepared', 'already_prepared'])
export const succeeded = (result: Result) => success.has(result.status)

// A registry is built for one trusted entry point. Callers cannot select a different policy via input.
export class Registry {
  private readonly entries = new Map<string, Capability>()
  constructor(readonly confirmation: Confirmation = noConfirmation) {}

  define<T>(name: string, definition: Definition, handler: Handler<T>) {
    if (this.entries.has(name)) throw Error('Duplicate capability: ' + name)
    const input = definition.inputSchema
    const schema = input instanceof z.ZodObject ? input : z.object(input)
    this.entries.set(name, { name, ...definition, schema, async execute(raw) {
      try {
        const parsed = await schema.safeParseAsync(raw)
        if (!parsed.success) return { status: 'invalid_arguments' }
        return await handler(parsed.data as T)
      } catch {
        return { status: 'unavailable', message: '请检查 Chrome、登录状态、网络、草稿、网页结构和本地目录权限。' }
      }
    } })
  }

  list() { return [...this.entries.values()] }
  get(name: string) { return this.entries.get(name) }
  async execute(name: string, input: unknown): Promise<Result> {
    return this.get(name)?.execute(input) ?? { status: 'disabled' }
  }
}
