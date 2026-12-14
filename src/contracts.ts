import type { Page } from 'playwright-core'
import { z } from 'zod'

export const range = z.enum(['public', 'friends', 'private'])
export type Visibility = z.infer<typeof range>
export interface Result {
  status: string
  taskId?: string
  message?: string
}
export interface Options {
  visibility?: Visibility
  stillAuthorized?: () => Promise<boolean>
  photos?: string[]
  files?: string[]
  video?: string
  title?: string
  sections?: { heading: string; text: string }[]
  allowRepost?: boolean
}
export interface Task extends Options {
  taskId: string
  scheduleId?: string
  text?: string
}
export type Prepare = (page: Page, text: string, settings: Options) => Promise<() => Promise<void>>
export type SessionHandler = (session: {
  id: string
  prepare: (text: string, settings: Options) => ReturnType<Prepare>
}) => Promise<Result>

const response = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1) })
const data = z.object({ status: z.string() }).passthrough()
export function readResult(result: unknown) {
  return data.parse(JSON.parse(response.parse(result).content[0].text))
}
