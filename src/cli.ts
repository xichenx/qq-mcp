import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { compose } from './modules.js'
import { registerQzone } from './tools.js'
import { profiles } from './profiles.js'
import { loadOwner } from './scan.js'
import { readResult } from './contracts.js'

const routes = new Map<string, [string, ('publish' | 'prepare' | 'create' | 'like')?]>([
  ['accounts', ['qzone_accounts']], ['status', ['qzone_status']],
  ['post list', ['qzone_recent_posts']], ['post preview', ['qzone_post']], ['post send', ['qzone_post', 'publish']],
  ['blog preview', ['qzone_blog']], ['blog send', ['qzone_blog', 'publish']],
  ['template preview', ['qzone_template_blog']], ['template send', ['qzone_template_blog', 'publish']],
  ['journal preview', ['qzone_journal']], ['journal prepare', ['qzone_journal', 'prepare']],
  ['feed list', ['qzone_friend_feed']], ['feed preview', ['qzone_feed_like']], ['feed like', ['qzone_feed_like', 'like']],
  ['feed comments', ['qzone_feed_comments']],
  ['feed comment-preview', ['qzone_feed_comment']], ['feed comment', ['qzone_feed_comment', 'publish']],
  ['feed repost-preview', ['qzone_feed_repost']], ['feed repost', ['qzone_feed_repost', 'publish']],
  ['board list', ['qzone_board_list']], ['board preview', ['qzone_board_send']], ['board send', ['qzone_board_send', 'publish']],
  ['comment list', ['qzone_comment_list']], ['comment preview', ['qzone_comment_send']], ['comment send', ['qzone_comment_send', 'publish']],
  ['album list', ['qzone_album_list']], ['album photos', ['qzone_album_photos']],
  ['album preview', ['qzone_album_create']], ['album create', ['qzone_album_create', 'create']],
  ['schedule list', ['qzone_schedule_grants']], ['schedule authorize', ['qzone_schedule_authorize']],
  ['schedule revoke', ['qzone_schedule_revoke']],
  ['schedule preview', ['qzone_post']], ['schedule run', ['qzone_post', 'publish']]
])

const help = `qq-mcp <命令> [选项]    node server.js <命令> [选项]
  accounts | status | tools
  login [别名] | login-headless [别名] | check [别名]
  post list | post preview | post send
  blog preview | blog send | template preview | template send
  journal preview | journal prepare
  feed list | feed preview | feed like
  feed comments | feed comment-preview | feed comment | feed repost-preview | feed repost
  board list | board preview | board send
  comment list | comment preview | comment send
  album list | album photos | album preview | album create
  schedule list | schedule authorize | schedule revoke  （本地授权）
  schedule preview | schedule run  （按已有授权预览或执行一次说说）
  stdio | private | http | remote | scheduled | scheduled-http
用 <命令> --help 查看当前 MCP 参数。多账号需 --profile，照片可重复 --photo。
例：node server.js post preview --text "早安" --task-id demo --visibility private
普通写入需在终端选择权限。命令结果为 JSON。不带命令启动 stdio MCP。`

async function ask(message: string, signal: AbortSignal, choices: string[]) {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const prompt = message.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    const answer = await rl.question(prompt + '\n' + choices.map((s, i) => (i + 1) + '. ' + s).join('  ') +
      '\n选择编号，其他输入取消 > ', { signal })
    return choices.find((_, i) => String(i + 1) === answer.trim())
  } finally { rl.close() }
}

const reserved = new Set(['publish', 'create', 'prepare', 'like'])
const flag = (name: string) => name === 'photos' ? 'photo' : name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())

// The MCP schema owns the fields and validation. Only verbs can select write mode.
function parse(tool: Tool, argv: string[]) {
  const options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }> = {}
  const keys = new Map<string, string>()
  for (const [key, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
    if (reserved.has(key)) continue
    const name = flag(key)
    keys.set(name, key)
    options[name] = { type: (schema as { type?: string }).type === 'boolean' ? 'boolean' : 'string', multiple: key === 'photos' }
  }
  const { values, tokens } = parseArgs({ args: argv, options, strict: true, allowPositionals: false, tokens: true })
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option' || (seen.has(token.name) && token.name !== 'photo')) throw Error()
    seen.add(token.name)
  }
  const args: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(values)) {
    const key = keys.get(name)
    if (!key) throw Error()
    args[key] = key === 'limit' ? Number(value) : key === 'sections' ? JSON.parse(String(value)) : value
  }
  return args
}

export async function invoke(argv: string[], prompt?: typeof ask) {
  const command = routes.has(argv[0]) ? argv[0] : argv.slice(0, 2).join(' ')
  const route = routes.get(command)
  if (!route && command !== 'tools') return { code: 2, data: { status: 'invalid_command', message: '请用 --help 查看命令。' } }
  await loadOwner()
  const accounts = profiles(process.env, true)
  const scheduled = command === 'schedule preview' || command === 'schedule run'
  const server = compose([{ name: 'qzone', register(s) {
    registerQzone(s, scheduled, false, accounts)
    if (!accounts.multiple) accounts.register(s, true)
  } }])
  const client = new Client({ name: 'qq-cli', version: '0.2.0' },
    { capabilities: prompt ? { elicitation: { form: {} } } : {} })
  if (prompt) client.setRequestHandler(ElicitRequestSchema, async ({ params }, extra) => {
    if (!('requestedSchema' in params) || !params.requestedSchema.properties.visibility) return { action: 'cancel' }
    const field = params.requestedSchema.properties.visibility
    if (!('enum' in field) || !Array.isArray(field.enum)) return { action: 'cancel' }
    const visibility = await prompt(params.message, extra.signal, field.enum)
    if (!visibility) return { action: 'cancel' }
    return { action: 'accept', content: { visibility } }
  })
  const [local, peer] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(peer)
    await client.connect(local)
    const { tools } = await client.listTools()
    if (!route) return { code: 0, data: { status: 'ready', tools: tools.map(t => t.name) } }
    const [name, action] = route
    const tool = tools.find(t => t.name === name)
    if (!tool) return { code: 1, data: { status: 'disabled', tool: name } }
    const rest = argv.slice(command.split(' ').length)
    if (rest.length === 1 && rest[0] === '--help') {
      const required = new Set(tool.inputSchema.required)
      if (scheduled) required.add('scheduleId')
      const flags = Object.keys(tool.inputSchema.properties ?? {}).filter(key => !reserved.has(key))
        .map(key => '--' + flag(key) + (required.has(key) ? '*' : ''))
      return { code: 0, data: { status: 'ready', command, tool: name, description: tool.description, flags, note: '* 必填' } }
    }
    let args
    try { args = parse(tool, rest) } catch {
      return { code: 2, data: { status: 'invalid_arguments', command, message: '请用该命令的 --help 查看参数。' } }
    }
    if (scheduled && !args.scheduleId) return { code: 2, data: { status: 'invalid_arguments', message: '需要 --schedule-id' } }
    if (action) args[action] = true
    const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 })
    try {
      return { code: response.isError ? 1 : 0, data: readResult(response) }
    } catch {
      return { code: 2, data: { status: 'invalid_arguments', command, message: '请核对必填参数、账号别名和取值范围。' } }
    }
  } finally {
    await client.close()
    await server.close()
  }
}

export async function main(argv: string[]) {
  if (['--help', '-h', 'help'].includes(argv[0])) {
    console.log(help)
    return 0
  }
  try {
    const result = await invoke(argv, process.stdin.isTTY && process.stderr.isTTY ? ask : undefined)
    console.log(JSON.stringify(result.data))
    return result.code
  } catch {
    console.log(JSON.stringify({ status: 'unavailable', message: '调用未完成，请检查配置。写入结果需人工核对。' }))
    return 1
  }
}
