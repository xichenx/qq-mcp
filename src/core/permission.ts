import { expectedAccount, profileName } from './profiles.js'
import type { Confirmation } from './registry.js'
import type { Task, Visibility, Result } from './contracts.js'
import { range } from './contracts.js'
export const audience = '沿用所在页面权限，可能公开并通知对方'
export const scopes = { public: '公开', friends: 'QQ好友可见', private: '仅自己可见' }
export const names = { qzone_post: '发表说说', qzone_blog: '发表日志', qzone_template_blog: '发表模板日志', qzone_journal: '写入手机手帐，停在确认页' }

export type Tool = keyof typeof names

export async function authorize<T extends Task>(
  prompt: Confirmation, tool: Tool, args: T, scheduled: boolean, action: (input: T) => Promise<Result>
) {
  if (scheduled) {
    if (!await args.stillAuthorized?.()) return { status: 'schedule_unauthorized' }
    return action(args)
  }
  const choice = await confirmPublication(prompt, tool, args)
  if (!('visibility' in choice)) return choice
  return { ...await action({ ...args, ...choice }), ...choice }
}

export async function confirmPublication(prompt: Confirmation, tool: Tool, args: Task) {
  const attachments = args.photos || (args.video ? [args.video] : [])
  const target = tool === 'qzone_journal' ? undefined : { profile: profileName(), suffix: expectedAccount()?.slice(-4) }
  const summary = JSON.stringify({ target, title: args.title, text: args.text, attachments, taskId: args.taskId })
  return chooseVisibility(prompt, names[tool] + '。请确认本次可见范围。建议值为' + scopes[args.visibility ?? 'public'] + '。\n' + summary)
}

export async function chooseVisibility(prompt: Confirmation, message: string): Promise<Result | { visibility: Visibility }> {
  const choice = await confirmScope(prompt, message, Object.values(scopes))
  if (typeof choice !== 'string') return choice
  const visibility = range.options.find(key => scopes[key] === choice)
  return visibility ? { visibility } : { status: 'confirmation_required' }
}

export async function confirmScope(prompt: Confirmation, message: string, choices: string[]): Promise<Result | string> {
  const required = { status: 'confirmation_required', message: '需要支持 MCP 表单的客户端，由用户选择可见范围。' }
  if (!prompt.supported()) return required
  try {
    const choice = await prompt.choose(message, choices)
    if (choice === undefined) return { status: 'cancelled' }
    return choices.includes(choice) ? choice : required
  } catch {
    return required
  }
}
