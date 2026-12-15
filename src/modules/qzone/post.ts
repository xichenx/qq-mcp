import { z } from 'zod'
import { range } from '../../core/contracts.js'

export const postText = z.string().trim().min(1).max(2000).transform(s => s.replace(/\r\n?/g, '\n'))
export const taskId = z.string().trim().min(1).max(160)
export const draft = z.object({ text: postText, taskId, visibility: range }).strict()
export function previewPost(input: z.infer<typeof draft>, photos = 0, video = false) {
  return { status: 'preview', ...draft.parse(input), photos, video }
}
