# 接入 Agent 和扩展 QQ 工具

先执行 `npm ci`。修改 TypeScript 后运行 `npm run build` 和 `npm test`。

| 场景 | 入口 | 可用能力 |
| --- | --- | --- |
| 个人插件 | `node server.js private` | 普通交互工具、扫码登录、登录进度和独立预览 |
| 本地 Agent | `node server.js` | QQ 空间交互工具，写入需要 MCP 表单确认 |
| 本地定时执行 | `node server.js scheduled` | 校验已有授权，详见 README |
| 支持自定义请求头的宿主 | `node server.js http` | 回环 HTTP 和单独配置的 Bearer 密钥 |
| 个人工作区联调 | `node dist/preview.js` | 标准 stdio，仅文字预览，不访问 QQ |
| [个人自托管](self-host.md) | `node server.js remote` | OAuth 身份绑定，默认只读预览，可开启逐次确认的文字发布 |
| 远程 Agent 联调 | `npm run preview-http` | Streamable HTTP，仅文字预览，验证外部 OAuth 服务签发的访问令牌 |

远程服务可选[内置定时任务管理](remote-schedules.md)，由用户在手机端确认后自动执行。

参阅[多账号与会话复用](accounts.md)了解如何将工具调用限定到指定账号。

## 个人 ChatGPT 插件

1. 按 [Secure MCP Tunnel 指南](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) 创建隧道并关联目标工作区。运行密钥仅授予 Tunnels Read 和 Use，存入本机密钥管理器。不要提交密钥、隧道配置或 QQ 浏览器目录。
2. 个人插件使用官方客户端的 stdio 模式，将命令配置为 Node 和 dist/private.js 的绝对路径。只读演示可以改为 dist/preview.js。用 doctor 检查配置，运行客户端并确认 ready。保持执行机和隧道在线，密钥到期前需在 Platform 轮换。
3. 在 ChatGPT 网页插件页添加自定义 MCP 服务器，选择隧道。仅在单人私有工作区且平台已限制访问者时使用应用层无需身份验证。不要把个人模式提供给公共目录、共享工作区或公网。更新后在插件设置中选择 Refresh tools。
4. 在同一账号的手机端进入自定义 → 插件 → 已安装 → qq-mcp → 在聊天中试用。请求调用 qzone_post_preview，指定 text、taskId 和 visibility（private、friends 或 public）。预览无需 QQ 登录。用服务端 stderr 的 receipt 核对每次调用，任务卡片状态不能代替回执。

### 电脑扫码及发布

手机客户端无法完成表单时，个人 stdio 入口可通过[独立确认服务](mobile-approval.md)返回 approvalUrl。链接本身不能授权。机主在浏览器登录并确认后，Agent 按原参数继续一次。定时执行继续使用持久授权。

- qzone_login 首先返回 checking_session，后台检查专用 Chrome 的会话和绑定账号。仅检测到登录页时进入 waiting_for_scan，打开执行机窗口。用手机 QQ 扫码，五分钟内确认，不要提前关闭窗口。重复请求复用正在进行的检查或扫码。页面不向模型发送二维码、密码或登录凭据。
- qzone_login_status 返回当前进程最近一次扫码结果。waiting_for_scan 表示正在等待，ready 表示浏览器重启复查通过。进程重启后使用 qzone_status 实时核对。超时或取消后可重新发起扫码。
- 未配置 QZONE_ACCOUNT 时，首次重启复查成功后，个人模式将账号绑定到 ~/.qq-mcp/private-account。账号不符时禁止发表。同一用户的不同账号可使用独立的 profile。普通和定时入口仍需各自配置 QZONE_ACCOUNT。
- 如需正式写入，在启动执行进程前配置 QZONE_ALLOW_PUBLISH=1。每次发布都要让用户确认权限。个人模式（private、posts）对无附件文字说说优先检查本机单次授权，即使客户端声明支持表单也是如此。没有匹配授权时仍需原生 MCP elicitation 确认。其他写入遇到不支持的表单仍停止。
- 仅限执行机所有人在可信终端运行 `node server.js approve-post`，从标准输入提供自己核对过的 JSON 对象并结束输入。字段为 account（QQ 号字符串）、text、taskId、visibility（public、friends、private 三选一）。随后用完全相同的内容和任务 ID 调用 qzone_post，显式传 publish=true 和原可见范围。授权十分钟有效，尝试一次即消耗。登录失效须先恢复登录。不要将终端授权权限授予远程 Agent。
- 个人模式不开放定时免确认执行。调度器接入和权限撤销见 README。预览成功不代表已发布。返回 unknown 时先在 QQ 空间人工核对，禁止换 ID 重发。

## 远程预览与公开分发

由部署者提供 HTTPS 反向代理和 OAuth 授权服务器。代理将 /mcp 和 /.well-known/oauth-protected-resource/mcp 转发到 127.0.0.1:8789，保留 Authorization，将 Host 设置为本地上游。可通过 PORT 更换端口。浏览器跨域请求需要配置精确的 QZONE_ALLOWED_ORIGIN 和代理跨域策略。

- QQ_MCP_RESOURCE 为外部资源 URL，如 https://mcp.example.org/mcp
- QQ_MCP_ISSUER 为授权服务器的精确 issuer
- QQ_MCP_JWKS 为该授权服务器的 HTTPS 公钥集地址

授权服务负责用户登录、授权同意和令牌颁发。访问令牌须为 RS256 或 ES256 签名的 at+jwt，包含匹配的 iss、aud、exp、sub、client_id 和 scope，要求 qzone.preview。此入口没有 QQ 账号绑定和写权限。公开目录需另外准备稳定公网地址、隐私说明和平台审核材料。各平台需独立验证插件发现、调用、任务调度及审批支持。

## 新能力

在[业务模块](architecture.md)中注册带业务前缀的能力，按需增加 CLI 动词。MCP 入口通过 compose 组合允许的模块。平台鉴权留在传输层，QQ 账号及权限校验留在执行层。新工具需覆盖输入校验、授权拒绝、重复调用和最小权限测试。不要把聊天参数当成动态模块路径或账号授权。

真实发布依赖执行端有效的 QQ 空间网页会话。手机 QQ 登录不会自动共享给浏览器。个人预览插件禁止发布，即使执行环境启用了 QZONE_ALLOW_PUBLISH 也只注册预览工具。
