import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { compose } from './adapters/mcp/modules.js'
import { postPreview } from './adapters/mcp/preview-module.js'
import { registerQzone } from './adapters/mcp/tools.js'
import { loadOwner, currentLogin } from './providers/playwright/scan.js'
import { profiles, profileName } from './core/profiles.js'
await loadOwner()
const accounts = profiles(process.env, true)
const postsOnly = process.argv[2] === 'posts'
const server = compose([
  { name: 'qzone.login', register(server) {
    const report = (result: { status: string }) => ({ content: [{ type: 'text' as const, text: JSON.stringify(accounts.multiple ? { ...result, profile: profileName() } : result) }] })
    server.registerTool('qzone_login', {
      description: '用户明确要求登录时调用一次。先静默复用登录，仅在 waiting_for_scan 时提示扫描执行电脑的官方二维码。首次登录后绑定账号。不要索取密码、二维码或会话。随后用 qzone_login_status 查询。',
      inputSchema: accounts.fields, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    }, async ({ profile }) => accounts.run(profile, () => report(currentLogin().start())))
    server.registerTool('qzone_login_status', {
      description: '查询本次登录。checking_session 时无需扫码，waiting_for_scan 时才扫码，ready 表示会话和账号已验证。',
      inputSchema: accounts.fields, annotations: { readOnlyHint: true, openWorldHint: false }
    }, async ({ profile }) => accounts.run(profile, () => report(currentLogin().status())))
  } },
  ...(postsOnly ? [] : [postPreview]),
  { name: 'qzone', register: server => registerQzone(server, false, true, accounts, postsOnly) }
])
await server.connect(new StdioServerTransport())
