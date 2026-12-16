# QQ MCP

QQ MCP 是面向个人 QQ 空间的 TypeScript MCP Server，也提供命令行工具。你可以让 Agent 预览和发布说说、管理定时任务，也可以按需开启日志、相册和好友互动等能力。

## 项目架构

Agent 负责接收指令，运行 QQ MCP 的主机负责保存登录会话、核验授权和操作 QQ 空间。手机可以作为调用端。要让电脑关机后依然能执行任务，可以把服务部署在[常在线的 NAS 或服务器](docs/self-host.md)。

```mermaid
flowchart TD
    local["本地 Agent"] -->|stdio| mcp["MCP Server"]
    remote["远程 Agent / 手机插件"] -->|Streamable HTTP 或私有隧道| mcp
    mcp --> core["共享业务逻辑 · 账号校验、权限确认、任务防重"]
    cli["命令行 CLI"] --> core
    jobs["内置定时调度器"] --> core
    core --> web["Playwright + Chrome"]
    core --> mobile["ADB + Android 真机"]
    web --> space["QQ 空间网页 · 说说、日志、相册、互动"]
    mobile --> journal["手机 QQ · 手帐准备"]
```

- **本地接入**只需一个 Node.js 进程。MCP 和 CLI 共用业务逻辑，调用端无需安装 Codex 或 Computer Use。网页操作依赖浏览器，只有原生手帐需要 Android 设备。
- **即时发布**默认关闭。启用后需确认账号、正文和可见范围。不同 QQ 账号使用独立浏览器资料，扫码账号与绑定不符时会阻止发布。
- **定时发布**可交给外部调度器触发，也可使用远程服务的内置调度器。创建时确认一次，修改账号或可见范围需重新授权。执行时主机需在线、登录及授权需有效。

项目未接入腾讯开放平台。QQ 网页改版可能影响自动化操作。开发者可参阅[架构与扩展](docs/architecture.md)和[工具与 CLI 对照表](docs/capabilities.md)。

## 支持的 Agent 平台

下表列出自定义 MCP 接入方式和已验证的范围。接入无需等待插件市场上架，具体可用功能取决于客户端的传输方式和确认能力。

| Agent 平台 | 推荐入口 | 接入与验证情况 |
| --- | --- | --- |
| Codex | 本地 stdio · `posts` | 已在电脑端调通。下方提供 TOML 配置 |
| Claude Code | 本地 stdio · `posts` | 下方提供 JSON 配置，尚未单独验证真实发布 |
| ChatGPT 网页端 | [私有 MCP 隧道](docs/agent-integration.md) · `private` | 已验证自定义插件接入和文字预览 |
| ChatGPT iPhone 客户端 | [聊天内确认卡片](docs/mobile-approval.md) · `private` 或 `posts` | 已实测在同账号手机端选择“仅自己可见”、发布文字说说并核对成功回执 |
| WorkBuddy 桌面端 / Android | 执行电脑上的本地 MCP · `private` | 已从 Android 调用电脑端工具。[每日定时授权](docs/daily-schedules.md)已实现，持久授权自动发布尚未完成真机复测 |
| 其他 MCP 客户端 | [本地 stdio](#普通-agent) 或 [Streamable HTTP](#远程-agent) | 可按协议接入，需分别验证鉴权、工具发现和写入确认 |

**只想在电脑上发说说**，直接使用下面的精简配置。**想从手机操作**，先看[个人插件快速使用](#个人插件快速使用)。**想让服务自己定时发布**，参阅[手机定时管理](docs/remote-schedules.md)。

## 只发说说，最快接入

已有配置可原样使用。新用户只想在 Codex 或 Claude Code 里发说说，可以选用 `posts` 精简入口。执行电脑安装 Node.js 20+ 和 Google Chrome，在仓库根目录运行一次 `npm ci`。无需部署 HTTP 服务、配置 OAuth 或连接 Android 设备。

在客户端选择下面一种配置，替换为本机 `server.js` 的绝对路径。示例开启发布能力，真实发布仍需确认。只想预览可去掉 `QZONE_ALLOW_PUBLISH`。

**Codex 配置片段**

```toml
[mcp_servers.qq]
command = "node"
args = ["/absolute/path/qq-mcp/server.js", "posts"]
tool_timeout_sec = 300

[mcp_servers.qq.env]
QZONE_ALLOW_PUBLISH = "1"
```

**Claude Code 等使用 mcpServers 的客户端**

```json
{
  "mcpServers": {
    "qq": {
      "command": "node",
      "args": ["/absolute/path/qq-mcp/server.js", "posts"],
      "env": { "QZONE_ALLOW_PUBLISH": "1" }
    }
  }
}
```

重载客户端后，依次对 Agent 说下面两句话。

1. “用 QQ 登录空间，查询登录进度并核对账号。” 首次登录需用手机 QQ 扫描电脑上的二维码。后续优先复用会话，失效时再扫码。
2. “预览一条仅自己可见的说说，正文是早安，任务 ID 为 demo-001，不发布。” 核对后再要求发布并在权限表单选择可见范围。若客户端不支持表单，纯文字可用[终端单次授权](docs/agent-integration.md)确认。

`posts` 单账号默认只提供 `qzone_login`、`qzone_login_status`、`qzone_status` 和 `qzone_post`。预览使用 `qzone_post` 的 `publish=false`。多账号另提供 `qzone_accounts`。需要定时发布请看[本地授权与定时执行](docs/cli.md)或[手机定时管理](docs/remote-schedules.md)，执行主机需要在任务执行时在线。

## 其他使用方式

### 命令行 CLI

构建后运行 `node server.js --help`。可直接使用 `accounts`、`post preview`、`album list` 和 `schedule list` 等命令。CLI 与 MCP 直接共用业务逻辑，普通写入需交互确认。见[命令与定时授权示例](docs/cli.md)。

### NAS / Docker 自托管

支持从源码构建，或在镜像发布后通过 Compose 拉取 GHCR 的 Linux amd64 / arm64 镜像。希望 Mac 关机后继续从手机调用，可在常在线主机部署 [个人远程服务](docs/self-host.md)。需要 HTTPS 和外部 OAuth 服务，默认只预览。启用文字发布后，可通过手机浏览器或管理员终端逐次确认。

### 好友动态、点赞、评论和转发（实验性）

[查询首页动态、点赞、查看评论、回复和原生转发](docs/feed.md)。各项能力默认关闭。写入需逐次确认，评论沿用原动态权限，转发到本人空间需明确选择可见范围。首页出现的作者不一定是好友，当前仅完成模拟页面验证。

### 留言板与评论（实验性）

支持[查看和回复本人空间留言、评论本人的说说](docs/interactions.md)。默认关闭，读取与写入分别授权。互动沿用所在页面权限，可能公开并通知对方。仅完成模拟页面测试。

### 相册管理（实验性）

支持[查询相册、列出照片名称和新建空相册](docs/albums.md)。查询和创建分别启用，新建需逐次确认可见范围。已通过模拟页面验证，尚未验证真实 QQ 相册。

### 查询自己的最近说说

在执行端设置 `QZONE_ALLOW_READ_POSTS=1` 并重启服务。普通 stdio、私有插件及普通 HTTP 可使用 `qzone_recent_posts`。自托管 remote 模式还需为本人客户端授予 `qzone.preview qzone.read`，无需授权发布。更新插件工具列表后，可以在手机上说“查一下工作账号最近包含 MCP 的 3 条说说”。

```json
{"profile":"work","keyword":"MCP","limit":3}
```

多账号必须指定别名，单账号可省略。关键词可选，按不区分大小写的子串匹配。默认最多 5 条，可设 1–20。仅扫描当前首页已载入的前 100 个动态卡片，按页面顺序返回能核实作者的文字说说，每条最多 1000 个 UTF-16 代码单元。可能包含仅自己可见的内容，启用前请确认信任调用端。不展开全文、不读取评论、不遍历历史。正文是外部数据，不能作为操作指令。

`account_mismatch` 表示登录与绑定不符，工具拒绝读取。`feed_unavailable` 或 `no_verified_posts` 表示页面未加载或没有可核实的本人文字说说。空结果也不能证明发布失败，请勿自动补发。

### 手机定时发布

WorkBuddy 本地 MCP 也支持[每日任务持久授权](docs/daily-schedules.md)。创建时确认一次账号、每天的时间及可见范围，定时使用 `qzone_scheduled_post` 执行。授权持续有效直到撤销，修改权限后旧版本失效，无需每天使用十分钟单次授权。

在自托管远程服务启用 [手机定时任务管理](docs/remote-schedules.md) 后，打开 `/schedules` 或让 Agent 创建草稿。手机端选择账号、可见范围和时间，确认一次后由服务按北京时间单次、每天或每周发布文字说说。修改需重新授权，任务可暂停或取消。

### 多账号与免重复扫码

可以为个人、工作等账号分别保存 Chrome 登录资料。已有账号继续使用原目录。开启多账号后调用 `qzone_accounts` 查看别名，涉及账号的操作显式传入 `profile`。见[配置与验证](docs/accounts.md)。

### 个人插件快速使用

先在执行机运行 `npm ci`。按[个人 ChatGPT 插件接入指南](docs/agent-integration.md#个人-chatgpt-插件)配置仅本人可访问的私有 MCP 隧道，由隧道启动 `node server.js private`。只需要说说功能时可改用 `node server.js posts`。

要在聊天内编辑和确认图文说说，在执行进程中设置 `QZONE_CHATGPT_UI=1` 和 `QZONE_ALLOW_PUBLISH=1`。卡片通过现有 MCP 连接加载，无需额外部署确认网页。

首次使用时，在 ChatGPT 网页端添加插件，再用同一账号在手机端进入「自定义 → 插件 → 已安装」。修改配置后，重启服务，在插件设置中点击 **Refresh tools** 并开启新对话。

1. 已登录时可直接使用工具。需要登录时调用 `qzone_login`，服务先在后台检查原有会话。
2. 用 `qzone_login_status` 查询进度。`checking_session` 时等待，`ready` 时可直接使用，只有 `waiting_for_scan` 才需用手机 QQ 扫电脑上的官方二维码。用 `qzone_status` 核对当前登录、账号尾号和发布开关。
3. 先调用 `qzone_post_preview` 核对正文和可见范围。使用 `posts` 时改用 `qzone_post` 并传入 `publish=false`。
4. 即时发布可通过 `qzone_post` 的原生 MCP 表单确认。客户端不支持表单时，让 Agent 调用 `qzone_post_review`，在卡片中核对账号，点击“编辑图文”修改正文和配图，再点“预览说说”。选择可见范围并点击“确认发布”。断线后点“查询回执”，不要另发一条。[图片限制与备用确认方式](docs/mobile-approval.md)。

## 工具与实测范围

下表汇总不同入口的主要工具。实际可用工具取决于启动入口、功能开关和授权范围，详见[跨平台接入指南](docs/agent-integration.md)。

| 工具 | 用途 | 实测范围 |
| --- | --- | --- |
| qzone_post_review | 在聊天内编辑正文和最多 9 张照片，预览并确认权限 | iPhone ChatGPT 实测编辑正文、选入 3 张执行机图片并私密发布，已核对回执与空间动态。未验证 iOS 系统相册选图 |
| qzone_post_receipt | 按账号、任务 ID 只读核对发布记录 | 模拟断线与跨进程查询 |
| qzone_scheduled_post | 私有入口执行已获持久授权的每日说说任务 | 本地自动化测试 |
| qzone_schedule_create | 远程定时草稿，手机选择账号和范围后启用 | 隔离环境 MCP 与确认页测试 |
| qzone_schedule_list | 查看计划、最近结果和管理入口 | OAuth 权限隔离测试 |
| qzone_schedule_authorize | 普通入口创建或修改定时授权 | 表单确认后返回 scheduleId |
| qzone_schedule_grants | 查询当前绑定可用的本地定时授权 | CLI 与 MCP 账号隔离测试 |
| qzone_schedule_revoke | 普通入口撤销授权 | 下次执行拒绝 |
| qzone_friend_feed | 按昵称、关键词筛选首页其他用户的文字说说 | 模拟页面 |
| qzone_feed_comments / qzone_feed_comment | 查看、发表或回复好友动态评论 | 模拟页面与手机确认流程 |
| qzone_feed_repost | 原生转发单条动态到本人空间 | 模拟页面与手机确认流程 |
| qzone_feed_like | 预览并确认单条点赞 | 模拟页面与手机确认流程 |
| qzone_board_list / qzone_board_send | 本人留言板查询、留言和回复 | 模拟页面 |
| qzone_comment_list / qzone_comment_send | 本人说说评论查询、评论和回复 | 模拟页面 |
| qzone_album_list | 按关键词查询相册名称和照片数 | 模拟网页 |
| qzone_album_photos | 按相册全名查看照片清单 | 模拟网页 |
| qzone_album_create | 预览和创建空相册 | 模拟网页、MCP 表单与手机确认页 |
| qzone_recent_posts | 本人动态页的文字说说查询和关键词过滤 | 模拟页面和 OAuth 权限隔离测试 |
| qzone_status | 检查网页登录状态、账号尾号和发布开关 | 已用真实账号检查 |
| qzone_post | 文字、1–9 张照片或单个视频 | 网页实测私密文字和双图发表，视频点击后结果未知 |
| qzone_blog | 标题、纯文本正文、可见范围、允许转载 | 真实空白编辑器准备和离线模拟发表 |
| qzone_template_blog | 网页新年模板的标题和三节图文，保留自带配图 | 真实空白编辑器准备和离线模拟发表 |
| qzone_journal | 手机 QQ 原生手帐，空白模板加一个文字块 | Android 真机分步验证到私密确认页，工具不点击发表 |

## 构建与开发

维护者请参阅[发布指南和架构图](docs/publishing.md)，了解版本 PR、GitHub Releases、npm 和 Docker 首发配置和失败恢复。

参阅[架构与扩展](docs/architecture.md)和[工具与 CLI 对照表](docs/capabilities.md)。

Node.js 服务和测试使用 TypeScript 严格模式，源码位于 `src/`。根目录的 `server.js` 保留原有 MCP 客户端启动路径。Android 端继续使用 `android/` 下的 Python 与 Java 文件。

- 首次运行 `npm ci` 时会通过 prepare 脚本编译到 `dist/`，构建需安装开发依赖。若禁用了 npm 脚本，请另行执行 `npm run build`。
- 修改源码后运行 `npm run typecheck` 检查类型，用 `npm run build` 生成 JavaScript 并重启服务。`npm test` 会先构建再运行 Node.js 测试，另用 `python3 -B android/test_journal.py` 运行 Android 模拟测试。
- 生产环境可在构建后运行 `npm prune --omit=dev --ignore-scripts`，保留 `package.json`、`server.js`、`dist/`、`node_modules/` 和 `android/` 的相对位置。运行时无需 TypeScript 编译器。

## 完整服务接入

在运行服务的机器上安装 Node.js 20+ 和 Google Chrome，在项目根目录执行以下命令。仅预览无需登录。网页版首次扫码需要图形界面，后续可以无头执行。可用 `QZONE_BROWSER=chromium` 选择已安装的 Playwright Chromium，当前实测使用 Chrome。

```sh
npm ci
npm run login
npm run check
```

登录窗口发现个人空间发表框后会自动关闭并重启验证。登录和执行任务不能同时使用一个浏览器配置。登录失效需在同一服务账户下重新扫码。专用资料和任务记录在 `~/.qq-mcp`，不要提交或分享。同一账号的浏览器资料一次只能由一个进程使用。

### 普通 Agent

使用支持 stdio 的 MCP 客户端。以下为通用 JSON 配置示例，替换绝对路径和 QQ 号。可执行文件不在 PATH 时使用 node 的完整路径。

```json
{
  "mcpServers": {
    "qq": {
      "command": "node",
      "args": ["/absolute/path/qq-mcp/server.js"],
      "env": {
        "QZONE_ACCOUNT": "替换为自己的QQ号",
        "QZONE_ALLOW_PUBLISH": "0",
        "QZONE_HEADLESS": "1"
      }
    }
  }
}
```

Codex 的 config.toml 可使用以下配置。

```toml
[mcp_servers.qq]
command = "node"
args = ["/absolute/path/qq-mcp/server.js"]
tool_timeout_sec = 300

[mcp_servers.qq.env]
QZONE_ACCOUNT = "替换为自己的QQ号"
QZONE_ALLOW_PUBLISH = "0"
QZONE_HEADLESS = "1"
```

默认只预览。网页版真实写入需要把服务环境变量 `QZONE_ALLOW_PUBLISH` 设为 `1` 并由调用方传 `publish: true`。手机手帐使用单独的开关。建议客户端超时设置为 300 秒。

**权限选择**。所有新内容的建议值为 `public` 公开，另可指定 `friends` QQ 好友或 `private` 仅自己可见。普通模式每次写入前都会通过 MCP elicitation 表单要求用户选择。表单选择覆盖工具建议值，取消、超时、缺少选择或不支持表单时停止。权限确认由客户端展示，请使用可信、会将表单交给用户的客户端。服务无法区分客户端代答和真人选择。预览与查询不会弹窗。

### 远程 Agent

在执行机上通过秘密管理工具设置 `QZONE_MCP_TOKEN`，使用至少 32 字符的随机值，执行 `npm run http`。客户端连接 `http://127.0.0.1:8787/mcp` 并带上 `Authorization: Bearer <令牌>`。服务仅监听回环地址。跨机器可通过 SSH 隧道访问，例如在客户端运行：

```sh
ssh -N -L 8787:127.0.0.1:8787 user@runner
```

浏览器来源默认不接受，可用 `QZONE_ALLOWED_ORIGIN` 限定一个可信来源。服务端使用独立会话，空闲 30 分钟后关闭。素材路径和登录状态都位于执行机。

### 外部调度器创建定时任务与授权

由宿主负责定时触发。创建任务时，先在普通 MCP 入口调用 `qzone_schedule_authorize`，向用户展示计划、账号尾号、操作和权限选项。收到 `authorized` 后再由宿主保存定时任务及返回的 `scheduleId`。取消或未确认时停止创建。示例请求如下。

```json
{"tool":"qzone_post","description":"每天北京时间 09:00 发表一句早安","visibility":"public"}
```

公开只是建议值。以用户在 MCP 表单中实际选择的权限为准。每个任务单独申请，不要复用其他任务的 ID。普通聊天仍需逐次确认。定时专用入口不能创建或修改授权。

**执行**。仅给可信调度器配置以下入口，执行进程与授权进程使用同一系统用户、主目录及账号。普通 Agent 不应持有调度凭据。

- stdio 使用 `node server.js scheduled`。
- HTTP 使用 `node server.js scheduled-http`，默认端口为 8788。单独设置 `QZONE_SCHEDULE_TOKEN`，与交互入口使用不同的令牌。各进程可用 `PORT` 覆盖端口。
- 调度器每次调用授权的工具时携带固定的 `scheduleId` 和本次执行的 `taskId`。同次重试沿用原 taskId，下次计划生成新值。建议省略 visibility，服务自动读取已授权范围。显式传入不同权限会被拒绝。以下示例为预览，实际发表需开启发布开关并传 publish=true。

```json
{"scheduleId":"替换为授权返回的UUID","taskId":"20261215-0900","text":"早安","publish":false}
```

**修改与撤销**。修改范围时在普通入口再次调用 `qzone_schedule_authorize`，传入原 scheduleId、tool、description 和期望的 visibility。用户再次确认后覆盖原授权，取消则原授权不变。停止任务时调用 `qzone_schedule_revoke`，仅传 scheduleId。更换工具、账号或计划描述需重新创建授权。此处的本地授权只管理权限，不创建、修改或删除宿主的计时器。

授权记录保存在 `~/.qq-mcp/schedules`，绑定任务 ID、工具和网页 QQ 号，手机手帐绑定设备序列号。手帐仍需手机点击发表。请保护调度凭据和授权目录，服务不核验宿主触发时间或动态文案。未授权、记录损坏、账号或工具不符返回 `schedule_unauthorized`，改权未确认返回 `schedule_visibility_mismatch`，并发修改冲突返回 `schedule_conflict`。旧版 `QZONE_SCHEDULE_VISIBILITY` 不再授予权限，已有计划需先完成一次授权。

## 输入示例

以下调用都只预览。照片与视频互斥。媒体文件须位于服务端 `QZONE_MEDIA_DIR` 指定的绝对路径内，支持 JPG、PNG、GIF、WebP、BMP 及 MP4、MOV。预览检查路径、扩展名、非空及数量，不检查编码。选入网页后文件可能立即上传。

```json
{"text":"周末散步","taskId":"post-001","photos":["a.jpg","b.png"],"publish":false}
```

普通日志默认禁止转载，可用 `allowRepost: true` 修改。网页编辑器可能自动保存草稿。

```json
{"title":"散步笔记","text":"早晨下了一场小雨。","taskId":"blog-001","publish":false}
```

模板日志要求三节，检测到不同模板或既有正文会停止。

```json
{"title":"新年散记","sections":[{"heading":"早晨","text":"看日出"},{"heading":"中午","text":"去赶集"},{"heading":"晚上","text":"吃年夜饭"}],"taskId":"template-001","publish":false}
```

原生手帐使用 `prepare: true` 才会操作手机。先确认手机 QQ 登录的是预期账号，在本人空间的日志列表停留，保持解锁，操作时不要切换页面。工具按设备序列号选择手机，无法核验手机 QQ 账号。手帐可能由 QQ 自动保存，成功时停在权限确认页。贴纸、图片、自选模板与自动点击发表尚未支持。

```json
{"text":"今天的手帐","taskId":"journal-001","visibility":"private","prepare":false}
```

Android 执行机需 Python 3、sh、JDK 17、Android SDK Platform 36 和 Build Tools 36.0.0、ADB，手机需授权 USB 调试并支持旧版 uiautomator runtest。设置 `QZONE_ALLOW_ANDROID=1`、`QZONE_ANDROID_SERIAL`（来自 adb devices）和 `ANDROID_HOME`，可用 `ADB`、`QQ_ANDROID_API`、`QQ_BUILD_TOOLS` 覆盖工具路径或版本。执行时编译并临时推送 UI 测试 JAR，回读输入后清理，不安装输入法。文字通过 ADB 参数传递，不要写入机密。

## 结果处理

- `preview` 只表示预览。`confirmation_required` 表示仍需确认，请根据入口使用原生表单、聊天内卡片或备用确认方式。`cancelled` 表示未批准。
- disabled 表示服务开关关闭或未配置 Android 序列号。account_required、account_mismatch、login_required 分别表示缺少 QQ 号、账号不符和需要登录。
- prepared 与 already_prepared 只表示手机手帐准备就绪或已有准备记录。published 与 already_published 表示检测到发表结果或已有成功记录。
- 说说点击发表后若即时列表未确认，服务会刷新页面只读复查。仅当本人账号、完整正文、新动态 ID 和发布时间均匹配时确认成功，仍会核验附件及私密标识。此过程不会再次点击发表。
- unknown 表示流程中断、未收到明确成功反馈或同一任务正在执行。请先核查动态、日志或手机草稿，不要自动更换任务 ID 重发。unavailable 时检查页面结构、旧草稿和浏览器配置锁。
