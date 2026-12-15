# QQ MCP 命令行

在项目根目录执行 `npm ci`，修改源码后运行 `npm run build`。以下命令用 `node server.js`，安装了项目的 bin 后可换成 `qq-mcp`。不带参数时保留原来的 MCP stdio 服务行为。

命令行直接调用[共享能力注册表](capabilities.md)，与 MCP 使用相同的参数定义和执行逻辑。无需另起 HTTP 服务。账号、浏览器、开关、参数校验、发布回执和定时授权与 MCP 共用。不会自动连接到已部署的远程服务。

## 先试预览

```sh
node server.js --help
node server.js tools
node server.js accounts
node server.js post preview --help
node server.js post preview --profile default --task-id demo-01 --text "早安" --visibility private
```

`tools` 只列当前普通入口已启用的工具。单账号可省略 `--profile`，多账号要使用 `accounts` 返回的别名。支持 `QZONE_PROFILES` 和私有模式的本地账号文件，详见[多账号](accounts.md)。首次登录使用 `node server.js login default`，再通过 `node server.js status --profile default` 检查。手帐由 Android 设备绑定，不接收账号别名。

| 命令 | 用途 |
| --- | --- |
| `feed comments` / `feed comment-preview` / `feed comment` | 用 --feed-ref 查询、预览和发表评论，回复指定评论时另传 --reply-ref |
| `feed repost-preview` / `feed repost` | 用 --feed-ref 和 --visibility 预览或原生转发单条动态，可用 --text 附言 |
| `feed list` / `feed preview` / `feed like` | 查询首页动态并按 --feed-ref 预览或点赞，见[开关与授权](feed.md) |
| `board list` / `board preview` / `board send` | 查询本人留言板、预览或发送，回复时传 --reply-ref |
| `comment list` / `comment preview` / `comment send` | 用 --post-ref 指定本人的说说，回复时传 --reply-ref，见[互动权限](interactions.md) |
| `post list --keyword 旅行 --limit 5` | 查询已加载的本人说说，须设置 QZONE_ALLOW_READ_POSTS=1 |
| `post preview` / `post send` | 预览或发表说说，支持重复传 --photo 或单个 --video，使用 QZONE_MEDIA_DIR 内的文件 |
| `blog preview` / `blog send` | 普通日志，传 --title、--text，可选 --allow-repost |
| `template preview` / `template send` | 模板日志，传 --title 和 --sections，后者为包含三个 heading、text 对象的 JSON 数组 |
| `journal preview` / `journal prepare` | 手帐预览或写到 Android 确认页，需 QZONE_ALLOW_ANDROID=1 才能准备 |
| `album list --keyword 旅行` / `album photos --album 云南旅行` | 查看相册、照片清单，须启用 QZONE_ALLOW_ALBUMS |
| `album preview` / `album create` | 传 --name、--visibility 和 --task-id，需另启用 QZONE_ALLOW_ALBUM_CREATE，见[相册说明](albums.md) |

对任一已启用的业务命令加 `--help` 查看参数，星号表示必填。除多图外，重复选项或未知参数会被拒绝。正文作为参数可能保存在 shell 历史中。

发布说说或日志需设置 `QZONE_ALLOW_PUBLISH=1`。普通写入时 `--visibility`（public、friends、private）仅提供建议，最终以终端交互选择为准。输入数字 1、2 或 3，其他输入取消。管道输入不能代替交互确认。发布遇到 unknown 先在 QQ 中核对，避免换任务 ID 重发。

## 本地定时授权

每天发布建议追加 `--daily-at 09:00`，时间为北京时间。保存返回的 `scheduleId`、`grantRevision` 和 `visibility`。定时预览或执行需传 `--grant-revision`，每天按服务端日期防重复。授权长期保存在磁盘，详见[每日任务授权](daily-schedules.md)。

```sh
node server.js schedule authorize --profile default --tool qzone_post --description "每天早安" --visibility private
node server.js schedule list --profile default
```

在终端选择范围，记下返回的 scheduleId。把下方示例中的 ID 替换为返回值。以下命令只做预览。

```sh
node server.js schedule preview --profile default --schedule-id "替换为授权ID" --task-id morning-20261216 --text "早安"
```

- `schedule list` 调用 `qzone_schedule_grants`，只列当前绑定可用的本地授权，手帐按设备区分。手机远程计划请使用[远程定时管理](remote-schedules.md)。
- 只对说说提供 `schedule run`。把预览命令的 preview 改为 run 会尝试实际发布一次，须启用发布开关。用外部调度器安排运行时间，每个计划时刻使用唯一的 taskId，重试保留原值。
- 省略可见范围沿用授权，传入不同范围会被拒绝。修改时重新运行 authorize，保留原工具、描述和账号，追加 `--schedule-id` 并再次确认。撤销用 `node server.js schedule revoke --profile default --schedule-id "替换为授权ID"`。
- 授权绑定账号、工具及范围，不限制具体文案或时刻。请保护执行端和授权目录。

新增业务命令的标准输出为单条 JSON，交互提示写到标准错误。退出码 0 表示成功，1 表示工具不可用、取消、未获授权或执行异常，2 表示命令或参数错误。旧有 login、check 和服务启动命令保留原输出格式。
