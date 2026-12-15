export const routes = new Map<string, [string, ('publish' | 'prepare' | 'create' | 'like')?]>([
  ['accounts', ['qzone_accounts']], ['status', ['qzone_status']],
  ['post list', ['qzone_recent_posts']], ['post preview', ['qzone_post']], ['post send', ['qzone_post', 'publish']],
  ['blog preview', ['qzone_blog']], ['blog send', ['qzone_blog', 'publish']],
  ['template preview', ['qzone_template_blog']], ['template send', ['qzone_template_blog', 'publish']],
  ['journal preview', ['qzone_journal']], ['journal prepare', ['qzone_journal', 'prepare']],
  ['feed list', ['qzone_friend_feed']], ['feed preview', ['qzone_feed_like']], ['feed like', ['qzone_feed_like', 'like']],
  ['feed comments', ['qzone_feed_comments']],
  ['feed comment-preview', ['qzone_feed_comment']], ['feed comment', ['qzone_feed_comment', 'publish']],
  ['feed repost-preview', ['qzone_feed_repost']], ['feed repost', ['qzone_feed_repost', 'publish']],
  ['board list', ['qzone_board_list']], ['board preview', ['qzone_board_send']], ['board send', ['qzone_board_send', 'publish']],
  ['comment list', ['qzone_comment_list']], ['comment preview', ['qzone_comment_send']], ['comment send', ['qzone_comment_send', 'publish']],
  ['album list', ['qzone_album_list']], ['album photos', ['qzone_album_photos']],
  ['album preview', ['qzone_album_create']], ['album create', ['qzone_album_create', 'create']],
  ['schedule list', ['qzone_schedule_grants']], ['schedule authorize', ['qzone_schedule_authorize']],
  ['schedule revoke', ['qzone_schedule_revoke']],
  ['schedule preview', ['qzone_post']], ['schedule run', ['qzone_post', 'publish']]
])


export function isScheduledCommand(command: string) {
  return command === 'schedule preview' || command === 'schedule run'
}
