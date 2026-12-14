export const scopes = { public: '公开', friends: 'QQ好友可见', private: '仅自己可见' }
export const names = { qzone_post: '发表说说', qzone_blog: '发表日志', qzone_template_blog: '发表模板日志', qzone_journal: '写入手机手帐，停在确认页' }

export async function authorize(server, tool, args, scheduled, action) {
  if (scheduled) {
    if (!await args.stillAuthorized?.()) return { status: 'schedule_unauthorized' }
    return action(args)
  }
  const attachments = args.photos || (args.video ? [args.video] : [])
  const summary = JSON.stringify({ title: args.title, text: args.text?.slice(0, 180), attachments, taskId: args.taskId })
  const choice = await chooseVisibility(server, names[tool] + '。请确认本次可见范围。建议值为' + scopes[args.visibility] + '。\n' + summary)
  if (!choice.visibility) return choice
  return { ...await action({ ...args, ...choice }), ...choice }
}

export async function chooseVisibility(server, message) {
  const required = { status: 'confirmation_required', message: '需要支持 MCP 表单的客户端，由用户选择可见范围。' }
  if (!server.server.getClientCapabilities()?.elicitation?.form) return required
  let response
  try {
    response = await server.server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: {
        type: 'object',
        properties: {
          visibility: { type: 'string', title: '谁可以看见', enum: Object.values(scopes) }
        },
        required: ['visibility']
      }
    }, { timeout: 90000 })
  } catch {
    return required
  }
  if (response.action !== 'accept') return { status: 'cancelled' }
  const visibility = Object.keys(scopes).find(key => scopes[key] === response.content?.visibility)
  if (!visibility) return required
  return { visibility }
}
