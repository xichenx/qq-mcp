import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { isScheduledCommand, routes } from '../dist/adapters/cli/commands.js'
import { switches } from '../dist/core/policy.js'
import { localRegistry } from '../dist/modules/qzone/local.js'

// Build the catalog without reading the operator's profiles or opening a session.
const env = Object.fromEntries(Object.values(switches).filter(Boolean).map(key => [key, '1']))
const lines = [
  '# 本地能力与 CLI 对照',
  '',
  '由 `npm run docs:tools` 生成。按单账号、全部可选功能开启列出。多账号操作还需选择 profile。单账号的 qzone_accounts 仅在 CLI 列出。登录、远程管理及插件专用工具见[接入指南](agent-integration.md)。',
  '',
  '表中为校验前的输入字段。CLI 参数格式和写入动词见[命令行说明](cli.md)。实际授权和执行时仍会检查账号、开关和权限。'
]
const missing = new Set(routes.keys())
for (const scheduled of [false, true]) {
  const registry = localRegistry({ env, scheduled, includeSingle: true })
  lines.push('', scheduled ? '## 定时执行' : '## 普通调用', '',
    '| 工具 | CLI | 必填字段 | 可选字段 |', '| --- | --- | --- | --- |')
  for (const tool of registry.list()) {
    const { required = [], properties } = z.toJSONSchema(tool.schema, { io: 'input', unrepresentable: 'any' })
    const commands = []
    for (const [command, [name, action]] of routes) {
      if (name !== tool.name || scheduled !== isScheduledCommand(command)) continue
      if (action && !(action in properties)) throw Error(command + ' has no ' + action)
      commands.push(command)
      missing.delete(command)
    }
    const optional = Object.keys(properties).filter(key => !required.includes(key))
    const cell = values => values.map(value => '`' + value + '`').join('、') || '—'
    lines.push('| ' + [[tool.name], commands, required, optional].map(cell).join(' | ') + ' |')
  }
}
if (missing.size) throw Error('Unmapped CLI commands: ' + [...missing].join(', '))
await writeFile(new URL('../docs/capabilities.md', import.meta.url), lines.join('\n') + '\n')
