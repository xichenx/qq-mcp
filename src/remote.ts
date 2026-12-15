import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import { oauthConfig, protectedApp } from './oauth.js'
import { compose, type QQModule } from './modules.js'
import { postPreview } from './preview-module.js'
import { draft, previewPost } from './post.js'
import { takePostConsent } from './consent.js'
import { publish } from './publish.js'
import { withSession } from './qzone.js'
import { mobileApproval } from './mobile.js'
import { profiles, expectedAccount, profileName, type Profiles } from './profiles.js'
import { timedPosts, type Exclusive } from './timed-posts.js'
import { schedulePage } from './schedule-page.js'
import { recentInput, readRecent, recentDescription } from './recent.js'
import { registerAlbums, registerFeed, registerInteractions, wrap } from './tools.js'

const preview = 'qzone.preview'
const read = 'qzone.read'
const write = 'qzone.publish'

const schedule = 'qzone.schedule'

function accountLock(accounts: Profiles): Exclusive {
  const busy = new Set<string>()
  function exclusive(profile: string | undefined, run: (account: string) => ReturnType<typeof publish>) {
    return accounts.run(profile, async () => {
      const key = profileName()
      const account = expectedAccount()
      if (!account) return { status: 'account_required' }
      if (busy.has(key)) return { status: 'busy' }
      busy.add(key)
      try {
        const result = await run(account)
        return accounts.multiple ? { ...result, profile: key } : result
      } finally { busy.delete(key) }
    })
  }
  return exclusive
}

function ownerTools(accounts: Profiles, send: typeof publish, reviews: Map<string, ReturnType<typeof mobileApproval>>, exclusive: Exclusive): QQModule {
  return { name: 'qzone.owner', register(server) {
    server.registerTool('qzone_status', {
      description: '检查绑定账号的登录状态和发布开关。',
      inputSchema: accounts.fields, annotations: { readOnlyHint: true }
    }, wrap(async ({ profile }: { profile?: string }) => exclusive(profile, account => withSession(async ({ id }) => ({
      status: id === account ? 'ready' : 'account_mismatch', publishEnabled: true
    })))))
    server.registerTool('qzone_post', {
      description: '仅文字说说，默认预览。用户选定可见范围后才传 publish=true。重试沿用原 taskId，unknown 必须人工核对。' +
        (reviews.size ? '收到 approvalUrl 时展示给用户，等待用户确认后按原参数重试。禁止索取确认密钥。' : '请在执行端 approve-post。'),
      inputSchema: draft.extend({ ...accounts.fields, publish: z.boolean().default(false) }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    }, wrap(async ({ publish: confirmed, profile, ...args }: z.infer<typeof draft> & { publish: boolean; profile?: string }) => {
      return exclusive(profile, async account => {
        if (!confirmed) return previewPost(args)
        const mobile = reviews.get(profileName())
        if (mobile) {
          const pending = mobile.request(args)
          if (pending) return pending
        } else if (!await takePostConsent(args, account)) return {
          status: 'confirmation_required', message: '请在执行端确认账号、正文、taskId 和可见范围后使用 approve-post。'
        }
        return { ...await send(args, { expected: account }), visibility: args.visibility, taskId: args.taskId }
      })
    }))
  } }
}

export function remoteApp(env: NodeJS.ProcessEnv, keys?: JWTVerifyGetKey, send = publish) {
  const config = oauthConfig(env)
  const { QQ_MCP_SUBJECT: subject, QQ_MCP_CLIENT_ID: clientId, QZONE_ACCOUNT: account } = env
  if (!subject?.trim() || !clientId?.trim() || !account || !/^\d+$/.test(account)) {
    throw Error('Set QQ_MCP_SUBJECT, QQ_MCP_CLIENT_ID and numeric QZONE_ACCOUNT')
  }
  const enabled = env.QZONE_ALLOW_PUBLISH === '1'
  const accounts = profiles(env)
  const reviews = new Map<string, ReturnType<typeof mobileApproval>>()
  const digest = env.QQ_MCP_APPROVAL_SHA256
  if (enabled && digest) {
    for (const key of accounts.names) accounts.run(key, () => {
      reviews.set(key, mobileApproval(config.resource, expectedAccount()!, digest, Date.now, key))
    })
  }
  const exclusive = accountLock(accounts)
  const owner = ownerTools(accounts, send, reviews, exclusive)
  const scheduling = env.QZONE_ENABLE_SCHEDULES === '1'
  if (scheduling && (!enabled || !digest)) throw Error('Scheduling requires publishing and mobile approval')
  const jobs = scheduling ? timedPosts(accounts, JSON.stringify([config.resource.href, config.issuer, subject, clientId]),
    exclusive, send) : undefined
  const portal = jobs && digest ? schedulePage(config.resource, digest, accounts, jobs) : undefined
  const reading = env.QZONE_ALLOW_READ_POSTS === '1'
  const albums = env.QZONE_ALLOW_ALBUMS === '1'
  const createAlbum = albums && env.QZONE_ALLOW_ALBUM_CREATE === '1'
  const albumReviews = new Map<string, ReturnType<typeof mobileApproval>>()
  if (createAlbum) {
    if (!digest) throw Error('Album creation requires mobile approval')
    for (const key of accounts.names) accounts.run(key, () => {
      albumReviews.set(key, mobileApproval(config.resource, expectedAccount()!, digest, Date.now, key, 'album'))
    })
  }
  const interactions = env.QZONE_ALLOW_INTERACTIONS === '1'
  const interact = interactions && env.QZONE_ALLOW_INTERACTION_WRITE === '1'
  const feed = env.QZONE_ALLOW_FRIEND_FEED === '1'
  const likes = feed && env.QZONE_ALLOW_LIKES === '1'
  const comments = feed && env.QZONE_ALLOW_FEED_COMMENTS === '1'
  const commentWrite = comments && env.QZONE_ALLOW_FEED_COMMENT_WRITE === '1'
  const reposts = feed && env.QZONE_ALLOW_REPOSTS === '1'
  function socialReviews(enabled: boolean, kind: 'interaction' | 'like' | 'feed-comment' | 'repost') {
    const pending = new Map<string, ReturnType<typeof mobileApproval>>()
    if (!enabled) return pending
    if (!digest) throw Error('Interactions require mobile approval')
    for (const key of accounts.names) accounts.run(key, () => {
      pending.set(key, mobileApproval(config.resource, expectedAccount()!, digest, Date.now, key, kind))
    })
    return pending
  }
  const interactionReviews = socialReviews(interact, 'interaction')
  const likeReviews = socialReviews(likes, 'like')
  const commentReviews = socialReviews(commentWrite, 'feed-comment')
  const repostReviews = socialReviews(reposts, 'repost')
  const app = protectedApp(config, keys ?? createRemoteJWKSet(config.jwks), {
    subject, clientId, scopes: [preview, ...(enabled ? [write] : []), ...(portal ? [schedule] : []), ...(reading ? [read] : []),
      ...(feed ? ['qzone.feed'] : []), ...(likes ? ['qzone.feed.like'] : []),
      ...(comments ? ['qzone.feed.comments'] : []), ...(commentWrite ? ['qzone.feed.comments.write'] : []),
      ...(reposts ? ['qzone.feed.repost'] : []),
      ...(interactions ? ['qzone.interactions'] : []), ...(interact ? ['qzone.interactions.write'] : []),
      ...(albums ? ['qzone.albums'] : []), ...(createAlbum ? ['qzone.albums.create'] : [])],
    create: scopes => {
      const modules = [postPreview]
      const canPost = enabled && scopes.includes(write)
      const canRead = reading && scopes.includes(read)
      const canBrowse = albums && scopes.includes('qzone.albums')
      const canInteract = interactions && scopes.includes('qzone.interactions')
      const canReadFeed = feed && scopes.includes('qzone.feed')
      if (canPost || canRead || canBrowse || canInteract || canReadFeed) modules.push({ name: 'qzone.accounts', register: accounts.register })
      if (canPost) {
        modules.push(owner)
        if (portal && scopes.includes(schedule)) modules.push(portal.tools)
      }
      if (canRead) modules.push({ name: 'qzone.read', register(server) {
        server.registerTool('qzone_recent_posts', {
          description: recentDescription, inputSchema: recentInput.extend(accounts.fields),
          annotations: { readOnlyHint: true, openWorldHint: true }
        }, wrap(async ({ profile, ...input }: z.infer<typeof recentInput> & { profile?: string }) =>
          exclusive(profile, account => readRecent(input, account))))
      } })
      if (canBrowse) modules.push({ name: 'qzone.albums', register(server) {
        registerAlbums(server, accounts, exclusive, createAlbum && scopes.includes('qzone.albums.create'), albumReviews)
      } })
      if (canInteract) modules.push({ name: 'qzone.interactions', register(server) {
        registerInteractions(server, accounts, exclusive, canRead,
          interact && scopes.includes('qzone.interactions.write'), interactionReviews)
      } })
      if (canReadFeed) modules.push({ name: 'qzone.feed', register(server) {
        registerFeed(server, accounts, exclusive, {
          likes: likes && scopes.includes('qzone.feed.like'),
          comments: comments && scopes.includes('qzone.feed.comments'),
          commentWrite: commentWrite && scopes.includes('qzone.feed.comments.write'),
          reposts: reposts && scopes.includes('qzone.feed.repost'),
          likeReviews, commentReviews, repostReviews
        })
      } })
      return compose(modules)
    }
  })
  for (const review of reviews.values()) review.mount(app)
  for (const review of albumReviews.values()) review.mount(app)
  for (const review of interactionReviews.values()) review.mount(app)
  for (const review of likeReviews.values()) review.mount(app)
  for (const review of commentReviews.values()) review.mount(app)
  for (const review of repostReviews.values()) review.mount(app)
  portal?.mount(app)
  return Object.assign(app, { jobs })
}
