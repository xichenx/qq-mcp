import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { isScheduledCommand, routes } from './adapters/cli/commands.js'
import { succeeded } from './core/registry.js'
import { localRegistry } from './modules/qzone/local.js'
import { profiles } from './core/profiles.js'
import { loadOwner } from './providers/playwright/scan.js'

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
  posts | stdio | private | http | remote | scheduled | scheduled-http
  approve-schedule  （可信终端从标准输入确认每日任务的持久授权）
  approvals  （运行手机单次发布确认服务，需配置）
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

// The shared schema owns the fields and validation. Only verbs can select write mode.
function parse(inputSchema: z.core.JSONSchema.BaseSchema, argv: string[]) {
  const options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }> = {}
  const keys = new Map<string, string>()
  for (const [key, schema] of Object.entries(inputSchema.properties ?? {})) {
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
  const scheduled = isScheduledCommand(command)
  const registry = localRegistry({
    scheduled, accounts, includeSingle: true,
    confirmation: prompt ? {
      supported: () => true,
      choose: (message, choices) => prompt(message, AbortSignal.timeout(90000), choices)
    } : undefined
  })
  if (!route) return { code: 0, data: { status: 'ready', tools: registry.list().map(t => t.name) } }
  const [name, action] = route
  const tool = registry.get(name)
  if (!tool) return { code: 1, data: { status: 'disabled', tool: name } }
  const inputSchema = z.toJSONSchema(tool.schema, { io: 'input', unrepresentable: 'any' })
  const rest = argv.slice(command.split(' ').length)
  if (rest.length === 1 && rest[0] === '--help') {
    const required = new Set(inputSchema.required)
    if (scheduled) required.add('scheduleId')
    const flags = Object.keys(inputSchema.properties ?? {}).filter(key => !reserved.has(key))
      .map(key => '--' + flag(key) + (required.has(key) ? '*' : ''))
    return { code: 0, data: { status: 'ready', command, tool: name, description: tool.description, flags, note: '* 必填' } }
  }
  let args
  try { args = parse(inputSchema, rest) } catch {
    return { code: 2, data: { status: 'invalid_arguments', command, message: '请用该命令的 --help 查看参数。' } }
  }
  if (scheduled && !args.scheduleId) return { code: 2, data: { status: 'invalid_arguments', message: '需要 --schedule-id' } }
  if (action) args[action] = true
  const result = await registry.execute(name, args)
  if (result.status === 'invalid_arguments') return {
    code: 2, data: { status: result.status, command, message: '请核对必填参数、账号别名和取值范围。' }
  }
  // Match the JSON boundary used by shell callers (omit undefined fields).
  const data = JSON.parse(JSON.stringify(result)) as Record<string, unknown> & { status: string }
  return { code: succeeded(result) ? 0 : 1, data }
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
