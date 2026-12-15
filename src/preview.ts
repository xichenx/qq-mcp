import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createPreviewServer } from './adapters/mcp/preview-module.js'
await createPreviewServer().connect(new StdioServerTransport())
