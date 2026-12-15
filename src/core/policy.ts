// Environment switches are the upper bound. OAuth can only narrow them.
export const switches = {
  'qzone.preview': '',
  'qzone.publish': 'QZONE_ALLOW_PUBLISH',
  'qzone.schedule': 'QZONE_ENABLE_SCHEDULES',
  'qzone.read': 'QZONE_ALLOW_READ_POSTS',
  'qzone.feed': 'QZONE_ALLOW_FRIEND_FEED',
  'qzone.feed.like': 'QZONE_ALLOW_LIKES',
  'qzone.feed.comments': 'QZONE_ALLOW_FEED_COMMENTS',
  'qzone.feed.comments.write': 'QZONE_ALLOW_FEED_COMMENT_WRITE',
  'qzone.feed.repost': 'QZONE_ALLOW_REPOSTS',
  'qzone.interactions': 'QZONE_ALLOW_INTERACTIONS',
  'qzone.interactions.write': 'QZONE_ALLOW_INTERACTION_WRITE',
  'qzone.albums': 'QZONE_ALLOW_ALBUMS',
  'qzone.albums.create': 'QZONE_ALLOW_ALBUM_CREATE'
} as const
export type Scope = keyof typeof switches
const requires: Partial<Record<Scope, Scope>> = {
  'qzone.schedule': 'qzone.publish',
  'qzone.feed.like': 'qzone.feed',
  'qzone.feed.comments': 'qzone.feed',
  'qzone.feed.comments.write': 'qzone.feed.comments',
  'qzone.feed.repost': 'qzone.feed',
  'qzone.interactions.write': 'qzone.interactions',
  'qzone.albums.create': 'qzone.albums'
}
export function policy(env: NodeJS.ProcessEnv, scopes?: readonly string[]) {
  function allows(scope: Scope): boolean {
    const key = switches[scope]
    const parent = requires[scope]
    return (!key || env[key] === '1') && (!scopes || scopes.includes(scope)) && (!parent || allows(parent))
  }
  return { allows, scopes: (Object.keys(switches) as Scope[]).filter(allows) }
}
