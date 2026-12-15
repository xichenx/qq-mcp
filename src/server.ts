#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './tools.js'

switch (process.argv[2] ?? 'stdio') {
  case 'approve-post': {
    const { allowPost } = await import('./consent.js')
    const { readFileSync } = await import('node:fs')
    console.log(await allowPost(JSON.parse(readFileSync(0, 'utf8'))))
    break
  }
  case 'remote': {
    const { remoteApp } = await import('./remote.js')
    const host = process.env.QQ_MCP_BIND || '127.0.0.1'
    remoteApp(process.env).listen(Number(process.env.PORT || 8789), host)
    break
  }
  case 'login-headless': await import('./login-headless.js'); break
  case 'private': await import('./private.js'); break
  case 'scheduled':
    await createServer({ scheduled: true }).connect(new StdioServerTransport())
    break
  case 'stdio': await createServer().connect(new StdioServerTransport()); break
  case 'login': await import('./login.js'); break
  case 'check': await import('./check.js'); break
  case 'scheduled-http':
  case 'http': {
    const { listen, portOf } = await import('./http.js')
    const scheduled = process.argv[2] === 'scheduled-http'
    const token = scheduled ? process.env.QZONE_SCHEDULE_TOKEN : process.env.QZONE_MCP_TOKEN
    if (scheduled && (!token || token === process.env.QZONE_MCP_TOKEN)) throw Error('Set a separate QZONE_SCHEDULE_TOKEN')
    const listener = listen(token, Number(process.env.PORT || (scheduled ? 8788 : 8787)), { scheduled })
    listener.on('listening', () => console.error('QQ MCP http://127.0.0.1:' + portOf(listener) + '/mcp'))
    break
  }
  default: throw Error('Usage: qq-mcp [stdio|private|remote|login-headless|approve-post|scheduled|http|scheduled-http|login|check]')
}
