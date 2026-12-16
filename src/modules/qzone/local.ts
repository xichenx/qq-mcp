import { range, type Task, type Result } from '../../core/contracts.js'
import type { Tool } from '../../core/permission.js'
import { registerSchedules, scheduledInput } from '../../core/schedules.js'
import { profiles, expectedAccount } from '../../core/profiles.js'
import { takePostConsent } from '../../core/consent.js'
import { accountContext, withAccountLock } from '../../core/context.js'
import { authorize, confirmPublication } from '../../core/permission.js'
import { postText, previewPost } from './post.js'
import { z } from 'zod'
import { mediaFiles } from './media.js'
import { Registry, type Handler, type Confirmation } from '../../core/registry.js'
import { policy } from '../../core/policy.js'
import { providers, type Providers } from '../../providers/index.js'
import { registerOptional } from './social.js'

export interface LocalOptions {
  accounts?: ReturnType<typeof profiles>
  env?: NodeJS.ProcessEnv
  privateHost?: boolean
  scheduled?: boolean
  includeSingle?: boolean
  postsOnly?: boolean
  provider?: Providers
  confirmation?: Confirmation
  postApproval?: (task: Task) => Promise<Result | undefined>
}

export function localRegistry(options: LocalOptions = {}) {
  const { env = process.env, accounts = profiles(env), privateHost = false, scheduled = false, provider = providers } = options
  const registry = new Registry(options.confirmation)
  const accessPolicy = policy(env)
  const enabled = accessPolicy.allows('qzone.publish')
  accounts.register(registry)
  const pending = () => privateHost ? provider.pendingLogin() : undefined
  const { selected, exclusive } = accountContext(accounts, pending)
  if (!scheduled && !options.postsOnly) registerOptional(registry, accounts, exclusive, provider, accessPolicy, {},
    () => registerSchedules(registry, selected, accounts.fields))
  const mode = scheduled ? '定时执行必须传已授权的 scheduleId，省略 visibility 沿用授权范围。' : '写入前必须由用户在 MCP 表单中选择权限。'
  const access: z.ZodRawShape = scheduled
    ? { scheduleId: z.string().uuid().optional(), grantRevision: z.string().uuid().optional(), visibility: range.optional() }
    : { visibility: range.default('public') }
  function contentTool<T extends Task>(name: Tool, handler: (args: T) => Promise<Result>) {
    const handle = name === 'qzone_journal' ? (run: Handler<T>) => run : selected<T>
    return handle(async args => {
      const execute = (input: T) => name !== 'qzone_journal' && (input as Task & { publish?: boolean }).publish
        ? withAccountLock(() => handler(input)) : handler(input)
      const login = pending()
      if (login) return login
      if (!scheduled) return execute(args)
      const input = await scheduledInput(name, args)
      if ('status' in input) return input
      const result = await execute(input)
      if (result.status === 'preview') result.taskId = args.taskId
      return result
    })
  }
  registry.define('qzone_status', {
    description: '打开 QQ 空间检查发表框及账号。返回账号尾号、发布开关和客户端原生权限表单能力 formSupported；登录失效时仍报告表单能力。',
    inputSchema: accounts.fields, annotations: { readOnlyHint: true }
  }, selected(async () => {
    const result = await (pending() ?? withAccountLock(() => provider.withSession(async ({ id }) => ({
      status: !expectedAccount() ? 'account_required'
        : id === expectedAccount() ? 'ready' : 'account_mismatch',
      suffix: id.slice(-4), publishEnabled: enabled
    }))))
    return { ...result, formSupported: !!registry.confirmation.supported() }
  }))

  registry.define('qzone_post', {
    description: mode + '默认仅本地预览。用户已授权时才传 publish=true，预览建议公开。可选 photos 或 video，选入后文件可能立即上传。禁止同步签名。每次计划使用固定唯一 taskId，重试沿用原值。unknown 必须人工核对，不得换 ID 重发。' +
      (options.postApproval ? '优先在客户端原生权限表单中确认，取消即停止；客户端不支持或表单失败才返回备用 approvalUrl，展示为链接，等待用户在手机浏览器确认后按完全相同的参数继续一次。禁止索取确认密钥或自行打开链接代替用户确认。' : ''),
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
      files = await mediaFiles(args, env.QZONE_MEDIA_DIR)
    } catch {
      return { status: 'invalid_media', message: '检查 QZONE_MEDIA_DIR、文件格式和数量，照片和视频不能混发。' }
    }
    if (!args.publish) return previewPost({
      text: args.text, taskId: args.taskId, visibility: args.visibility ?? 'public'
    }, args.photos?.length, !!args.video)
    if (privateHost && !scheduled) {
      if (await takePostConsent(args)) {
        return { ...await provider.publish({ ...args, files }), visibility: args.visibility }
      }
      const choice = await confirmPublication(registry.confirmation, 'qzone_post', args)
      if ('visibility' in choice) {
        return { ...await provider.publish({ ...args, ...choice, files }), ...choice }
      }
      // A rejected/cancelled native confirmation must never open another approval path.
      if (choice.status !== 'confirmation_required') return choice
      if (options.postApproval) {
        const review = await options.postApproval(args)
        if (review) return review
        return { ...await provider.publish({ ...args, files }), visibility: args.visibility }
      }
      return {
        status: 'confirmation_required',
        message: '当前客户端不支持权限表单。执行端可启用手机确认页，或核对账号、正文、taskId 和可见范围后运行 approve-post，随后原样重试。'
      }
    }
    return authorize(registry.confirmation, 'qzone_post', args, scheduled, input => provider.publish({ ...input, files }))
  }))

  if (options.postsOnly) return registry
  if (privateHost && !scheduled) {
    const executor = localRegistry({ ...options, scheduled: true, postsOnly: true })
    const post = executor.get('qzone_post')!
    registry.define('qzone_scheduled_post', {
      description: 'WorkBuddy 等调度器的持久授权发布入口。每天执行时传已确认的 scheduleId、grantRevision、visibility、text 和 taskId。不弹权限表单，不使用 approve-post 的十分钟授权。缺失、撤销、账号或权限不符时禁止发布。每日任务仅在授权时刻后的十分钟内执行，同一日固定回执防重复。',
      inputSchema: post.schema.extend({ scheduleId: z.uuid(), grantRevision: z.uuid(), visibility: range }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, input => executor.execute('qzone_post', input))
  }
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
    registry.define(name, {
      description: mode + (template ? '写网页模板日志，使用新年模板的三个章节，保留模板配图。不是手机原生手帐。' : '写 QQ 空间普通日志，正文为纯文本。') +
        '默认本地预览、禁止转载。获授权才传 publish=true，编辑器可能自动保存草稿。unknown 时人工核对，沿用原任务 ID。',
      inputSchema: { ...blogFields, ...content },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, contentTool<Task & { title: string; publish: boolean }>(name, async args => {
      if (!args.publish) return { status: 'preview', tool: name, ...args }
      if (!enabled) return { status: 'disabled' }
      return authorize(registry.confirmation, name, args, scheduled, input =>
        provider.publishBlog({ ...input, taskId: name + '/' + args.taskId }))
    }))
  }

  registry.define('qzone_journal', {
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
    if (!args.prepare) return provider.journal(args)
    if (env.QZONE_ALLOW_ANDROID !== '1') return { status: 'disabled' }
    return authorize(registry.confirmation, 'qzone_journal', args, scheduled, provider.journal)
  }))
  if (options.includeSingle && !accounts.multiple) accounts.register(registry, true)
  return registry
}
