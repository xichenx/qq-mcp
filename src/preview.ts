import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createPreviewServer } from './preview-module.js'
await createPreviewServer().connect(new StdioServerTransport())
