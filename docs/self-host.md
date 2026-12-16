# 在 NAS 或服务器上自托管 qq-mcp

这是单用户方案，可选[配置多个 QQ 账号](accounts.md)。手机上的 Agent 通过 HTTPS 调用常在线主机上的 MCP 服务，主机负责运行 Chromium 和保存 QQ 会话。Mac 可以关机。用户仍需要另一块屏幕显示二维码，发布时可选择手机浏览器确认或受信任的管理员终端确认。没有已配置的 OAuth 服务时，请继续使用原来的个人隧道。

## 1. 配置

在 Docker 主机的项目目录中运行以下命令。独立安装的 Compose 可将下文的 `docker compose` 换成 `docker-compose`。

```sh
umask 077
cp -n .env.example .env
```

编辑 .env，配置以下值。不要提交 .env，也不要用 OpenAI 隧道密钥、QQ Cookie 或密码填充这些字段。

| 字段 | 内容 |
| --- | --- |
| QQ_MCP_RESOURCE | 对外 HTTPS 地址，路径固定为 /mcp，也是 JWT 的 aud |
| QQ_MCP_ISSUER、QQ_MCP_JWKS | 外部 OAuth 服务的签发方及验签公钥集 HTTPS 地址，iss 须精确匹配，包括尾部斜杠 |
| QQ_MCP_SUBJECT、QQ_MCP_CLIENT_ID | 允许使用的唯一用户 sub 和客户端 client_id，由 OAuth 服务分配 |
| QZONE_PROFILES | 可选，额外账号别名到 QQ 号的 JSON 映射 |
| QZONE_ACCOUNT | 预先绑定的 QQ 号，字符串格式，账号不符禁止发布 |
| QZONE_ENABLE_SCHEDULES | 默认 0，设置为 1 启用[手机定时发布](remote-schedules.md)，需发布开关及手机确认密钥 |
| QZONE_ALLOW_PUBLISH | 默认 0，仅预览。改为 1 后重新运行 docker compose up -d |
| QQ_MCP_PORT | 主机回环端口，默认 8789 |
| QZONE_ALLOWED_ORIGIN | 可选。客户端发送 Origin 时必须精确匹配，留空拒绝带 Origin 的请求 |

外部服务负责用户登录、授权和签发 OAuth 访问令牌。需签发 RS256 或 ES256、typ 为 at+jwt 的 JWT，包含 exp、iss、aud、sub、client_id 及空格分隔的 scope。所有调用需要 qzone.preview。只有再授予 qzone.publish 且打开发布开关才会看到 qzone_status 和 qzone_post。不能用 ID Token 或普通 API Key 替代。OAuth 身份与 QQ 登录是两件事。

## 2. 启动与接入

**拉取预构建镜像**。使用 Docker Compose 2.24.4 或更高版本。取同一版本的 `compose.yaml`、`compose.image.yaml` 和 `.env.example`，按上文配置。等对应镜像正式发布且可访问后，在 `.env` 增加以下两行。示例使用 Linux 的文件列表分隔符，Windows 请换成分号。

```dotenv
COMPOSE_FILE=compose.yaml:compose.image.yaml
QQ_MCP_IMAGE=ghcr.io/xichenx/qq-mcp:0.3.0
```

```sh
docker compose config --quiet
docker compose pull qq-mcp
docker compose up -d --no-build
```

Docker 根据主机选择 Linux amd64 或 arm64。镜像内置 Node、Chromium 和中文字体。容器使用远程模式，不提供 Android 手帐的设备环境。升级或回滚时修改镜像版本并重新执行上面的命令，保持项目名称、目录和命名卷不变，避免执行 `down -v`。拉取前请核对[已发布版本](https://github.com/xichenx/qq-mcp/releases)。

**从源码构建**。没有预构建镜像时使用完整仓库，省略上述两个环境变量。

```sh
docker compose up -d --build
```

**检查服务**。两种部署方式都适用。

```sh
docker compose ps
curl -f http://127.0.0.1:8789/healthz
curl -i http://127.0.0.1:8789/mcp
```

预期分别为 HTTP 200 和未携带 Bearer 时的 401。健康检查只反映服务进程状态。将 HTTPS 反向代理指向主机回环端口，保留 Host、Authorization 和 MCP 请求头，关闭响应缓冲，读取超时建议 120 秒。开放 /mcp 和 /.well-known/oauth-protected-resource/mcp。若启用手机确认，还要将 /approve/ 下的 GET 和 POST 转发到同一服务，保留 Origin，禁用缓存和请求正文日志。Agent 配置使用 QQ_MCP_RESOURCE 的完整地址，先调用 qzone_post_preview。服务使用无状态 Streamable HTTP，支持 POST，不提供独立 GET 事件流。

## 3. 在无桌面的主机上登录

请在可信终端运行，避免在自动记录标准输出的任务里执行。确认没有发布正在进行后再停止服务。登录进程与服务共用命名卷，不能同时占用浏览器。用第二个终端打开下方临时文件供手机 QQ 扫码。远程主机可通过 SSH 在本地重定向标准输出。不要把二维码发到聊天、日志或公网。

```sh
docker compose stop qq-mcp
(
  umask 077
  qrdir=$(mktemp -d) || exit 1
  trap 'rm -f "$qrdir/login.png"; rmdir "$qrdir"' EXIT
  echo "等待扫码提示后打开 $qrdir/login.png"
  docker compose run --rm -T --no-deps qq-mcp node server.js login-headless > "$qrdir/login.png"
)
docker compose up -d
```

仅当命令在浏览器重启后返回 ready 才表示账号匹配。已有有效登录时可跳过二维码。若页面结构变化、二维码过期或需要额外验证，请停止发布并检查登录状态。不同用户各用独立部署和卷，避免复制 Mac 的 Chrome 配置。删除卷会同时删除会话、授权和防重回执。保护主机及其备份，使用可信镜像和独立容器运行环境。

## 4. 选择单次授权方式

两种模式都要求先由用户选择可见范围。每次修改正文、任务号或可见范围都要重新确认。不要让 Agent 拥有 Docker 或管理员终端的操作权限。

### 手机浏览器确认

只在自有、可信的独立 HTTPS 域名上启用。首次部署时在私人终端生成独立的 32 字节随机密钥。不要复用 OAuth 令牌、QQ 密码或 OpenAI 密钥。下面的命令会在终端显示一次密钥，请避开录屏和日志。

```sh
node -e 'const c=require("node:crypto"), s=c.randomBytes(32).toString("hex"); console.log("保存到手机密码管理器",s); console.log("QQ_MCP_APPROVAL_SHA256="+c.createHash("sha256").update(s).digest("hex"))'
```

1. 将第一行的 64 位小写十六进制密钥存入手机密码管理器。仅把第二行的散列配置写入 .env，设置 QZONE_ALLOW_PUBLISH=1 后运行 `docker compose up -d`。密钥丢失时重新生成并更新散列。
2. 让 Agent 用下文示例调用 qzone_post。收到 confirmation_required 时打开 approvalUrl，先核对浏览器地址栏的 HTTPS 域名与部署地址完全一致。不要把密钥或表单内容发到对话。
3. 输入独立密钥，核对账号尾号、完整正文和任务号。页面不预选可见范围。主动选中与申请一致的权限，再点「仅授权这一次」。如需更改，先拒绝原申请，再让 Agent 提交新申请。
4. 返回对话，要求 Agent 原样继续一次。授权页本身不会发说说，只有第二次 MCP 调用会尝试发布。收到 published 后停止。遇到 unknown 先人工核实，禁止换任务号重发。

同一进程最多保留 32 条申请，有效期从申请开始计算 10 分钟，过期、重启或重新部署后需重新申请。请只运行单个实例。开启后该远程入口不再接受 approve-post 文件授权。不要和原有个人隧道共用浏览器卷。反向代理建议对确认路径限制请求频率。

### 终端确认

留空 QQ_MCP_APPROVAL_SHA256 使用默认终端方式。


先让用户在可信终端核对账号、完整正文、唯一任务号和可见范围。下面是示例，12345 必须换成绑定账号。可选 private、friends、public，缺省拒绝。不要把管理员命令执行权限交给远程 Agent。

```sh
docker compose exec -T qq-mcp node server.js approve-post <<'JSON'
{"account":"12345","text":"示例文字","taskId":"demo-001","visibility":"private"}
JSON
```

### 远程工具参数示例

在授权期内让 Agent 调用 qzone_post，参数如下。

```json
{"text":"示例文字","taskId":"demo-001","visibility":"private","publish":true}
```

不传 publish 时只预览。授权一次性消费，参数修改需重新确认。busy 等待前一任务结束，confirmation_required 先核对授权，unknown 先人工查空间，禁止换 ID 重发。即使重新确认，同一账号的同一任务号也不会再次点击发表。

## 5. 定时发布

按[手机定时任务管理](remote-schedules.md)启用内置调度器。原有本地定时入口依旧需要独立授权。本镜像没有内置 OAuth 签发方、HTTPS 网关或隧道客户端。
