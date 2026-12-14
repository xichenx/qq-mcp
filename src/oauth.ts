import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { createPreviewServer } from './preview-module.js'

function https(value: string | undefined) {
  const url = new URL(value ?? '')
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw Error('Expected an HTTPS endpoint without credentials, query or fragment')
  }
  return url
}

export function oauthConfig(env: NodeJS.ProcessEnv) {
  const resource = https(env.QQ_MCP_RESOURCE)
  if (resource.pathname !== '/mcp') throw Error('QQ_MCP_RESOURCE must end in /mcp')
  const issuer = env.QQ_MCP_ISSUER
  if (!issuer) throw Error('Set QQ_MCP_ISSUER')
  https(issuer)
  return { resource, issuer, jwks: https(env.QQ_MCP_JWKS) }
}

// Resource server only. Login, consent and token issuance belong to the configured provider.
export function previewApp(config: ReturnType<typeof oauthConfig>,
  keys: JWTVerifyGetKey = createRemoteJWKSet(config.jwks)) {
  const app = createMcpExpressApp()
  const { resource, issuer } = config
  const scope = 'qzone.preview'
  const metadata = new URL('/.well-known/oauth-protected-resource/mcp', resource)
  app.get(metadata.pathname, (_, res) => {
    res.json({ resource: resource.href, authorization_servers: [issuer], scopes_supported: [scope] })
  })
  app.use('/mcp', requireBearerAuth({
    requiredScopes: [scope], resourceMetadataUrl: metadata.href, expectedResource: resource,
    verifier: {
      async verifyAccessToken(token) {
        try {
          const { payload } = await jwtVerify(token, keys, {
            issuer, audience: resource.href, algorithms: ['RS256', 'ES256'],
            requiredClaims: ['exp', 'sub', 'client_id', 'scope'], typ: 'at+jwt'
          })
          if (!payload.sub || typeof payload.client_id !== 'string' || !payload.client_id ||
              typeof payload.scope !== 'string') throw Error()
          return { token, clientId: payload.client_id, resource, expiresAt: payload.exp,
            scopes: payload.scope.split(' ') }
        } catch {
          throw new InvalidTokenError('Invalid access token')
        }
      }
    }
  }))
  app.post('/mcp', async (req, res) => {
    if (req.headers.origin && req.headers.origin !== process.env.QZONE_ALLOWED_ORIGIN) {
      return res.status(403).end()
    }
    const server = createPreviewServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.once('close', () => { void server.close().catch(() => {}) })
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  })
  app.all('/mcp', (_, res) => { res.set('Allow', 'POST').status(405).end() })
  return app
}
