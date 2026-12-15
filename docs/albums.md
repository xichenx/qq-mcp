# QQ 空间相册管理（实验性）

执行端使用绑定账号的 QQ 空间网页版。当前已通过模拟网页及 MCP 测试，仍需在真实账号上校验相册页面的控件。默认关闭。仅操作自己的相册，不开放定时入口、删除、上传、下载或修改原有相册权限。

## 接入

1. 按[账号配置](accounts.md)绑定账号，调用 `qzone_status`（若已开放）或在主机运行 `npm run check` 核对登录。多账号需要使用别名，不能传 QQ 号、文件路径或网页链接来切换账号。
2. 设置 `QZONE_ALLOW_ALBUMS=1`，构建、重启服务并刷新客户端工具列表。相册和照片名称可能包含私密信息，只授权给可信的客户端。普通 stdio、私有插件、普通 HTTP 及 OAuth remote 可用。remote 的令牌需要 `qzone.preview qzone.albums`。
3. 如需新建空相册，另设 `QZONE_ALLOW_ALBUM_CREATE=1`。此开关独立于说说发布开关。普通客户端需要支持 MCP 表单。remote 还需授予 `qzone.albums.create`，配置[手机确认密钥](self-host.md)，将 `/approve-album/` 下的 GET 和 POST 转发到同一服务，保留 Origin，禁用缓存和请求正文日志。
4. 启用后先试列表，再试创建预览。客户端没有表单支持且没有远程确认页时，不能真正创建。

## 调用示例

在手机上可以说“查看工作账号里名字包含旅行的相册”，然后说“列出云南旅行相册里的前 10 张照片名称”。

| MCP 工具 | 示例参数 |
| --- | --- |
| qzone_album_list | `{"profile":"work","keyword":"旅行","limit":10}` |
| qzone_album_photos | `{"profile":"work","album":"云南旅行","limit":10}` |
| qzone_album_create | `{"profile":"work","name":"云南旅行","taskId":"trip-01","visibility":"private","create":false}` |

单账号可省略 profile。列表只检查当前页面已加载的前 200 张相册卡片，关键词不区分大小写。照片按相册完整名称定位，出现重名时停止。两种查询默认返回前 20 项，可设 1–50。照片仅含序号和名称，不返回原图、签名链接或评论。名称和数量识别不到时可能为 null。空结果不能证明内容不存在。

## 新建相册

相册名称限 1–30 个 UTF-16 代码单元。可见范围为 public、friends 或 private。默认只预览。用户要求创建时，将 create 设为 true，保持 taskId 唯一且稳定。

- 本地表单由用户选择最终可见范围。取消或无法确认时不会提交。
- 远程服务返回 approvalUrl。请本人在可信浏览器中核对账号、名称和范围，选择与申请相同的范围并授权一次。不要将确认密钥发给 Agent。10 分钟内原样重试，授权只消费一次。更改名称或范围需要先拒绝旧申请或等其过期，再重新申请。
- 服务在点击前检查名称、范围、勾选项及账号。已加载列表发现同名时返回 album_exists。列表不完整时仍可能漏掉未加载的同名相册，taskId 用于一次授权，不提供跨次创建去重保证。
- created 表示提交后在页面看到了同名卡片。请在实际上传照片前到 QQ 确认可见范围。unknown 表示点击后无法确定结果，禁止自动重试。account_mismatch、album_layout_unknown 或 unavailable 时先检查登录和页面，不要手动绕过权限检查。
