# 本地能力与 CLI 对照

由 `npm run docs:tools` 生成。按单账号、全部可选功能开启列出。多账号操作还需选择 profile。单账号的 qzone_accounts 仅在 CLI 列出。登录、远程管理及插件专用工具见[接入指南](agent-integration.md)。

表中为校验前的输入字段。CLI 参数格式和写入动词见[命令行说明](cli.md)。实际授权和执行时仍会检查账号、开关和权限。

## 普通调用

| 工具 | CLI | 必填字段 | 可选字段 |
| --- | --- | --- | --- |
| `qzone_friend_feed` | `feed list` | — | `keyword`、`limit`、`author`、`profile` |
| `qzone_feed_comments` | `feed comments` | `feedRef` | `limit`、`profile` |
| `qzone_feed_comment` | `feed comment-preview`、`feed comment` | `text`、`taskId`、`feedRef` | `replyRef`、`publish`、`profile` |
| `qzone_feed_repost` | `feed repost-preview`、`feed repost` | `feedRef`、`taskId`、`visibility` | `text`、`publish`、`profile` |
| `qzone_feed_like` | `feed preview`、`feed like` | `feedRef`、`taskId` | `like`、`profile` |
| `qzone_board_list` | `board list` | — | `limit`、`profile` |
| `qzone_board_send` | `board preview`、`board send` | `text`、`taskId` | `replyRef`、`publish`、`profile` |
| `qzone_comment_list` | `comment list` | `postRef` | `limit`、`profile` |
| `qzone_comment_send` | `comment preview`、`comment send` | `text`、`taskId`、`postRef` | `replyRef`、`publish`、`profile` |
| `qzone_album_list` | `album list` | — | `keyword`、`limit`、`profile` |
| `qzone_album_photos` | `album photos` | `album` | `limit`、`profile` |
| `qzone_album_create` | `album preview`、`album create` | `name`、`visibility`、`taskId` | `create`、`profile` |
| `qzone_schedule_grants` | `schedule list` | — | `profile` |
| `qzone_schedule_authorize` | `schedule authorize` | `tool`、`description` | `profile`、`visibility`、`scheduleId`、`dailyAt` |
| `qzone_schedule_revoke` | `schedule revoke` | `scheduleId` | `profile` |
| `qzone_recent_posts` | `post list` | — | `keyword`、`limit`、`profile` |
| `qzone_status` | `status` | — | `profile` |
| `qzone_post` | `post preview`、`post send` | `text`、`taskId` | `profile`、`visibility`、`photos`、`video`、`publish` |
| `qzone_blog` | `blog preview`、`blog send` | `taskId`、`title`、`text` | `profile`、`visibility`、`allowRepost`、`publish` |
| `qzone_template_blog` | `template preview`、`template send` | `taskId`、`title`、`sections` | `profile`、`visibility`、`allowRepost`、`publish` |
| `qzone_journal` | `journal preview`、`journal prepare` | `taskId`、`text` | `visibility`、`prepare`、`publish` |
| `qzone_accounts` | `accounts` | — | — |

## 定时执行

| 工具 | CLI | 必填字段 | 可选字段 |
| --- | --- | --- | --- |
| `qzone_status` | — | — | `profile` |
| `qzone_post` | `schedule preview`、`schedule run` | `text`、`taskId` | `profile`、`scheduleId`、`grantRevision`、`visibility`、`photos`、`video`、`publish` |
| `qzone_blog` | — | `taskId`、`title`、`text` | `profile`、`scheduleId`、`grantRevision`、`visibility`、`allowRepost`、`publish` |
| `qzone_template_blog` | — | `taskId`、`title`、`sections` | `profile`、`scheduleId`、`grantRevision`、`visibility`、`allowRepost`、`publish` |
| `qzone_journal` | — | `taskId`、`text` | `scheduleId`、`grantRevision`、`visibility`、`prepare`、`publish` |
| `qzone_accounts` | — | — | — |
