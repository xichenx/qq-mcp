import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose'
import { oauthConfig, protectedApp } from './oauth.js'
import { compose, type QQModule } from './modules.js'
import { postPreview } from './preview-module.js'
import { publish } from '../../publish.js'
import { mobileApproval } from '../web/mobile.js'
import { profiles, expectedAccount } from '../../core/profiles.js'
import { timedPosts } from '../../core/timed-posts.js'
import { schedulePage } from '../web/schedule-page.js'
import { expose } from './registry.js'
import { Registry } from '../../core/registry.js'
import { accountContext } from '../../core/context.js'
import { policy } from '../../core/policy.js'
import { providers } from '../../providers/index.js'
import { registerOptional } from '../../modules/qzone/social.js'
import { registerOwner } from '../../modules/qzone/owner.js'

export function remoteApp(env: NodeJS.ProcessEnv, keys?: JWTVerifyGetKey, send = publish) {
  const provider = { ...providers, publish: send }
  const config = oauthConfig(env)
  // A token may narrow only the capabilities configured when this instance was started.
  const settings = { ...env }
  const { QQ_MCP_SUBJECT: subject, QQ_MCP_CLIENT_ID: clientId, QZONE_ACCOUNT: account } = env
  if (!subject?.trim() || !clientId?.trim() || !account || !/^\d+$/.test(account)) {
    throw Error('Set QQ_MCP_SUBJECT, QQ_MCP_CLIENT_ID and numeric QZONE_ACCOUNT')
  }
  const { allows, scopes } = policy(settings)
  const accounts = profiles(env)
  const { exclusive } = accountContext(accounts)
  const digest = env.QQ_MCP_APPROVAL_SHA256
  const enabled = allows('qzone.publish')
  const scheduling = env.QZONE_ENABLE_SCHEDULES === '1'
  if (scheduling && (!enabled || !digest)) throw Error('Scheduling requires publishing and mobile approval')
  const jobs = scheduling ? timedPosts(accounts, JSON.stringify([config.resource.href, config.issuer, subject, clientId]),
    exclusive, send) : undefined
  const portal = jobs && digest ? schedulePage(config.resource, digest, accounts, jobs) : undefined

  const pages: ReturnType<typeof mobileApproval>[] = []
  function reviews(active: boolean, kind: Parameters<typeof mobileApproval>[5]) {
    const result = new Map<string, ReturnType<typeof mobileApproval>>()
    if (!active) return result
    if (!digest) throw Error('Remote writes require mobile approval')
    for (const key of accounts.names) accounts.run(key, () => {
      const page = mobileApproval(config.resource, expectedAccount()!, digest, Date.now, key, kind)
      result.set(key, page)
      pages.push(page)
    })
    return result
  }
  const postReviews = reviews(enabled && !!digest, 'post')
  const approvals = {
    album: reviews(allows('qzone.albums.create'), 'album'),
    interaction: reviews(allows('qzone.interactions.write'), 'interaction'),
    like: reviews(allows('qzone.feed.like'), 'like'),
    comment: reviews(allows('qzone.feed.comments.write'), 'feed-comment'),
    repost: reviews(allows('qzone.feed.repost'), 'repost')
  }
  const app = protectedApp(config, keys ?? createRemoteJWKSet(config.jwks), {
    subject, clientId, scopes,
    create: granted => {
      const access = policy(settings, granted)
      const registry = new Registry()
      if (access.scopes.some(scope => scope !== 'qzone.preview')) accounts.register(registry)
      if (access.allows('qzone.publish')) registerOwner(registry, accounts, provider, postReviews, exclusive)
      const modules: QQModule[] = [postPreview, { name: 'qzone.owner', register: server => expose(server, registry) }]
      if (portal && access.allows('qzone.schedule')) modules.push(portal.tools)
      const optional = new Registry()
      registerOptional(optional, accounts, exclusive, provider, access, approvals)
      modules.push({ name: 'qzone.optional', register: server => expose(server, optional) })
      return compose(modules)
    }
  })
  for (const page of pages) page.mount(app)
  portal?.mount(app)
  return Object.assign(app, { jobs })
}
