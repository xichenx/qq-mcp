import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { succeeded, type Confirmation, type Registry } from '../../core/registry.js'

export function mcpConfirmation(server: McpServer): Confirmation {
  return {
    supported: () => !!server.server.getClientCapabilities()?.elicitation?.form,
    async choose(message, choices) {
      const response = await server.server.elicitInput({
        mode: 'form', message, requestedSchema: {
          type: 'object', properties: { visibility: { type: 'string', title: '谁可以看见', enum: choices } },
          required: ['visibility']
        }
      }, { timeout: 90000 })
      if (response.action !== 'accept') return undefined
      return String(response.content?.visibility ?? '')
    }
  }
}

export function expose(server: McpServer, registry: Registry) {
  for (const { name, inputSchema, description, annotations, execute } of registry.list()) {
    server.registerTool(name, { inputSchema, description, annotations }, async (input: unknown) => {
      const data = await execute(input)
      return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], isError: !succeeded(data) }
    })
  }
}
