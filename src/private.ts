import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { compose } from './modules.js'
import { postPreview } from './preview-module.js'
import { registerQzone } from './tools.js'

import { loadOwner, login } from './scan.js'

await loadOwner()
const server = compose([
  { name: 'qzone.login', register(server) {
    const report = (result: { status: string }) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }] })
    server.registerTool('qzone_login', {
      description: '用户明确要求登录时调用一次。在执行电脑上打开 QQ 空间官方窗口供手机 QQ 扫码，首次登录后绑定账号。不要索取密码、二维码或会话。随后用 qzone_login_status 查询。',
      inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    }, async () => report(login.start()))
    server.registerTool('qzone_login_status', {
      description: '查询本次扫码的进度和重启复查结果。不打开新窗口。ready 表示扫码且重启复查成功。',
      inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false }
    }, async () => report(login.status()))
  } },
  postPreview,
  { name: 'qzone', register: server => registerQzone(server, false, true) }
])
await server.connect(new StdioServerTransport())
