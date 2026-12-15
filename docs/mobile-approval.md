# 手机单次发布确认页

适用于 private、posts 入口，以及经 Secure MCP Tunnel 调用这些入口的 iOS ChatGPT。客户端无法完成 MCP 权限表单时，qq-mcp 返回 approvalUrl。用户在手机浏览器核对完整正文、账号别名、QQ 尾号、任务 ID 和可见范围，点击“仅授权这一次”，回到聊天让 Agent 按原参数继续。

确认后由 MCP 工具发布。页面不会直接发布，打开链接也不会自动授权。每条申请十分钟有效，只能消费一次。改变正文、任务 ID 或范围后不能沿用旧申请。每日定时任务继续使用[持久授权](daily-schedules.md)。

## 部署确认服务

确认页是独立进程，同一执行机上的 ChatGPT、WorkBuddy 等 MCP 进程可共用。服务默认绑定 127.0.0.1:8790。Secure MCP Tunnel 的 stdio 连接不会自动代理确认网页，因此还需要一个手机可访问的地址。推荐通过可信 HTTPS 反向代理，只转发 /approve 路径。局域网调试也接受私有 IPv4 地址的 HTTP，手机必须能访问对应网络。

在可信终端生成两个独立的随机值，分别作为服务令牌和机主确认密钥。不要发给模型，不要写入仓库。机主密钥格式为 64 位小写十六进制，服务令牌至少 32 个字符。只在手机浏览器输入机主密钥，服务端保存其 SHA-256 摘要。可由密码管理器生成、保管。

确认服务配置以下环境变量。

| 变量 | 用途 |
| --- | --- |
| QZONE_APPROVAL_SERVICE_URL | 内部回环 HTTP 地址，默认 http://127.0.0.1:8790 |
| QZONE_APPROVAL_SERVICE_TOKEN | 内部请求令牌，供本机 MCP 进程使用 |
| QZONE_APPROVAL_PUBLIC_URL | 手机可访问的来源地址，如 https://confirm.example.com，不能含路径、查询或凭据 |
| QQ_MCP_APPROVAL_SHA256 | 机主确认密钥的 SHA-256 摘要 |
| QZONE_ACCOUNT、QZONE_PROFILES | 与 MCP 执行进程保持一致，未配置默认账号时沿用个人模式已绑定账号 |

配置好环境后运行以下命令。程序不会自动加载 .env 文件，需由终端或进程管理器注入环境。

```sh
node server.js approvals
```

MCP 的 private/posts 启动环境只需添加相同的 QZONE_APPROVAL_SERVICE_URL 和 QZONE_APPROVAL_SERVICE_TOKEN，同时保留 QZONE_ALLOW_PUBLISH=1。不要把机主确认密钥放入 MCP 配置。更新后重启相应服务与隧道进程，并在 ChatGPT 插件设置刷新工具。

## 手机上操作

1. 在 ChatGPT 中核对文案并明确选择公开、好友可见或仅自己可见。
2. Agent 调用 qzone_post，收到 confirmation_required 和 approvalUrl 后展示链接。
3. 在手机浏览器打开链接。首次输入机主确认密钥，登录成功后一小时内可复用浏览器身份，但每条说说仍需单独勾选范围并确认。
4. 页面显示“已授权一次，尚未发布”后回到聊天，让 Agent 保留原 taskId、正文、账号与范围，再调用 qzone_post 一次。
5. 核对 published 回执。unknown 时查看 QQ 空间，禁止换任务 ID 补发。

不要让 Agent 索取确认密钥、代替机主打开确认页或自动点击确认。请求不一致时拒绝旧申请，重新申请后再确认。服务重启会清除未完成申请和浏览器身份，需要重新发起申请。

当前确认页仅支持纯文字说说。附件仍使用客户端权限表单。未配置确认服务时保留原有表单及 approve-post 流程。已配置但服务不可达时返回 approval_unavailable 并阻止发布。
