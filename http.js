import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createServer } from './tools.js'

export function listen(token, port, { scheduled = false } = {}) {
  if (!token || token.trim().length < 32) throw Error('Set QZONE_MCP_TOKEN to a random secret of at least 32 characters')
  const expected = Buffer.from('Bearer ' + token)
  const app = createMcpExpressApp()
  const sessions = new Map()
  app.all('/mcp', async (req, res) => {
    const auth = Buffer.from(req.headers.authorization || '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      return res.status(401).end()
    }
    if (req.headers.origin && req.headers.origin !== process.env.QZONE_ALLOWED_ORIGIN) {
      return res.status(403).end()
    }
    const id = req.headers['mcp-session-id']
    let session = sessions.get(id)
    if (!session && (id || req.method !== 'POST' || !isInitializeRequest(req.body))) {
      return res.status(id ? 404 : 400).end()
    }
    try {
      if (!session) {
        if (sessions.size >= 64) return res.status(503).end()
        const server = createServer({ scheduled })
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: key => sessions.set(key, session)
        })
        session = { server, transport }
        await server.connect(transport)
        server.server.onclose = () => {
          clearTimeout(session.timer)
          sessions.delete(transport.sessionId)
        }
      }
      clearTimeout(session.timer)
      session.timer = setTimeout(() => session.server.close().catch(() => {}), 1800000)
      session.timer.unref()
      await session.transport.handleRequest(req, res, req.body)
    } catch {
      if (!res.headersSent) res.status(500).end()
    }
  })
  return app.listen(port, '127.0.0.1')
}
