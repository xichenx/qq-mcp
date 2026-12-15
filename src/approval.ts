// Compatibility entry for callers using the original MCP approval helper.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Task, Result } from './core/contracts.js'
import { authorize as apply, type Tool } from './core/permission.js'
import { mcpConfirmation } from './adapters/mcp/registry.js'
export * from './core/permission.js'
export function authorize<T extends Task>(server: McpServer, tool: Tool, args: T, scheduled: boolean, action: (input: T) => Promise<Result>) {
  return apply(mcpConfirmation(server), tool, args, scheduled, action)
}
