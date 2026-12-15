import { range, type Task, type Result } from './contracts.js'
import type { Tool } from './approval.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { registerSchedules, scheduledInput } from './schedules.js'
import { profiles, expectedAccount } from './profiles.js'
import { currentLogin } from './scan.js'
import { takePostConsent } from './consent.js'
import { authorize } from './approval.js'
import { compose } from './modules.js'
import { postText, previewPost } from './post.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { journal } from './journal.js'
import { z } from 'zod'
import { recentInput, readRecent, recentDescription } from './recent.js'
import { withSession } from './qzone.js'
import { mediaFiles } from './media.js'
import { prepareBlog } from './blog.js'
import { publish } from './publish.js'

const enabled = process.env.QZONE_ALLOW_PUBLISH === '1'
export function wrap<T>(fn: (args: T) => Promise<Result>) {
  return async (args: T): Promise<CallToolResult> => {
    let data
    try {
      data = await fn(args)
    } catch {
      data = { status: 'unavailable', message: '请检查 Chrome、登录状态、网络、草稿、网页结构和本地目录权限。' }
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(data) }],
      isError: !['authorized', 'revoked', 'ready', 'preview', 'published', 'already_published', 'prepared', 'already_prepared'].includes(data.status)
    }
  }
}

export function createServer({ scheduled = false } = {}) {
  return compose([{ name: 'qzone', register: server => registerQzone(server, scheduled) }])
}

export function registerQzone(server: McpServer, scheduled: boolean, privateHost = false, accounts = profiles()) {
  accounts.register(server)
  function selected<T>(fn: (args: T) => Promise<Result>) {
    return wrap<T>(args => {
      const { profile, ...rest } = args as T & { profile?: string }
      return accounts.run(profile, async () => {
        const result = await fn(rest as T)
        return accounts.multiple ? { ...result, profile } : result
      })
    })
  }
  if (!scheduled) registerSchedules(server, selected, accounts.fields)
  if (!scheduled && process.env.QZONE_ALLOW_READ_POSTS === '1') {
    server.registerTool('qzone_recent_posts', {
      description: recentDescription, inputSchema: recentInput.extend(accounts.fields),
      annotations: { readOnlyHint: true, openWorldHint: true }
    }, selected(async (input: z.infer<typeof recentInput>) =>
      privateHost && currentLogin().pending ? currentLogin().status() : readRecent(input, expectedAccount())))
  }
  const mode = scheduled ? '定时执行必须传已授权的 scheduleId，省略 visibility 沿用授权范围。' : '写入前必须由用户在 MCP 表单中选择权限。'
  const access: z.ZodRawShape = scheduled
    ? { scheduleId: z.string().uuid().optional(), visibility: range.optional() }
    : { visibility: range.default('public') }
  function contentTool<T extends Task>(name: Tool, handler: (args: T) => Promise<Result>) {
    const handle = name === 'qzone_journal' ? wrap<T> : selected<T>
    return handle(async args => {
      if (privateHost && currentLogin().pending) return currentLogin().status()
      if (!scheduled) return handler(args)
      const input = await scheduledInput(name, args)
      if ('status' in input) return input
      const result = await handler(input)
      if (result.status === 'preview') result.taskId = args.taskId
      return result
    })
  }
  server.registerTool('qzone_status', {
    description: '打开 QQ 空间检查发表框及账号。返回账号尾号和发布开关。',
    inputSchema: accounts.fields, annotations: { readOnlyHint: true }
  }, selected(async () => privateHost && currentLogin().pending ? currentLogin().status() : withSession(async ({ id }) => ({
    status: !expectedAccount() ? 'account_required'
      : id === expectedAccount() ? 'ready' : 'account_mismatch',
    suffix: id.slice(-4), publishEnabled: enabled, formSupported: !!server.server.getClientCapabilities()?.elicitation?.form
  }))))

  server.registerTool('qzone_post', {
    description: mode + '默认仅本地预览。用户已授权时才传 publish=true，预览建议公开。可选 photos 或 video，选入后文件可能立即上传。禁止同步签名。每次计划使用固定唯一 taskId，重试沿用原值。unknown 必须人工核对，不得换 ID 重发。',
    inputSchema: {
      ...accounts.fields,
      text: postText,
      taskId: z.string().trim().min(1).max(160).describe('任务名和计划时间，如 daily-20261214-0900'),
      ...access,
      photos: z.array(z.string().min(1)).min(1).max(9).optional(),
      video: z.string().min(1).optional(),
      publish: z.boolean().default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  }, contentTool<Task & { text: string; publish: boolean }>('qzone_post', async args => {
    if (args.publish && !enabled) return { status: 'disabled' }
    let files
    try {
      files = await mediaFiles(args)
    } catch {
      return { status: 'invalid_media', message: '检查 QZONE_MEDIA_DIR、文件格式和数量，照片和视频不能混发。' }
    }
    if (!args.publish) return previewPost({
      text: args.text, taskId: args.taskId, visibility: args.visibility ?? 'public'
    }, args.photos?.length, !!args.video)
    if (privateHost && !scheduled && !server.server.getClientCapabilities()?.elicitation?.form) {
      if (!await takePostConsent(args)) return {
        status: 'confirmation_required',
        message: '当前客户端不支持权限表单。纯文字说说可由执行端用户确认账号、正文、taskId 和可见范围后运行 approve-post，随后原样重试。'
      }
      return { ...await publish({ ...args, files }), visibility: args.visibility }
    }
    return authorize(server, 'qzone_post', args, scheduled, input => publish({ ...input, files }))
  }))

  const line = z.string().trim().min(1).max(128).regex(/^[^\r\n]+$/)
  const body = z.string().trim().min(1).transform(value => value.replace(/\r\n?/g, '\n'))
  const blogFields = {
    ...accounts.fields,
    taskId: z.string().trim().min(1).max(160),
    title: line,
    ...access,
    allowRepost: z.boolean().default(false),
    publish: z.boolean().default(false)
  }

  for (const template of [false, true]) {
    const name = template ? 'qzone_template_blog' : 'qzone_blog'
    const content: z.ZodRawShape = template
      ? { sections: z.array(z.object({ heading: line, text: body })).length(3) }
      : { text: body }
    server.registerTool(name, {
      description: mode + (template ? '写网页模板日志，使用新年模板的三个章节，保留模板配图。不是手机原生手帐。' : '写 QQ 空间普通日志，正文为纯文本。') +
        '默认本地预览、禁止转载。获授权才传 publish=true，编辑器可能自动保存草稿。unknown 时人工核对，沿用原任务 ID。',
      inputSchema: { ...blogFields, ...content },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, contentTool<Task & { title: string; publish: boolean }>(name, async args => {
      if (!args.publish) return { status: 'preview', tool: name, ...args }
      if (!enabled) return { status: 'disabled' }
      return authorize(server, name, args, scheduled, input => publish({ ...input, taskId: name + '/' + args.taskId }, {
        session: run => withSession(run, prepareBlog)
      }))
    }))
  }

  server.registerTool('qzone_journal', {
    description: mode + '手机 QQ 原生手帐。默认只预览。授权后 prepare=true 从手机日志列表开始，使用空白模板写一个文字块，可能自动保存。预览建议公开，可指定 private 或 friends，停在手机确认页，不自动发表。不要重复执行 unknown 任务。',
    inputSchema: {
      taskId: blogFields.taskId,
      text: z.string().trim().min(1).max(1000),
      ...access,
      prepare: z.boolean().default(false),
      publish: z.literal(false).default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  }, contentTool<Task & { text: string; prepare: boolean }>('qzone_journal', async args => {
    if (!args.prepare) return journal(args)
    if (process.env.QZONE_ALLOW_ANDROID !== '1') return { status: 'disabled' }
    return authorize(server, 'qzone_journal', args, scheduled, journal)
  }))
}
