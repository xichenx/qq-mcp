import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

export interface QQModule {
  name: string
  register(server: McpServer): void
}

// Only compose modules selected by the operator. Never load paths from tool inputs.
export function compose(modules: readonly QQModule[]) {
  const server = new McpServer({ name: 'qq-mcp', version: '0.2.0' })
  const names = new Set<string>()
  for (const module of modules) {
    if (names.has(module.name)) throw Error('Duplicate QQ module: ' + module.name)
    names.add(module.name)
    module.register(server)
  }
  return server
}
