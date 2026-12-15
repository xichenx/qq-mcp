import { readResult } from './core/contracts.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

import { profileName, profiles } from './core/profiles.js'
const accounts = profiles(process.env, true)
const client = new Client({ name: 'qq-mcp-check', version: '1.0.0' })
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./server.js', import.meta.url))],
    env: {
      QZONE_PROFILES: accounts.config,
      QZONE_ACCOUNT: process.env.QZONE_ACCOUNT ?? '',
      QZONE_HEADLESS: process.env.QZONE_HEADLESS ?? '1',
      QZONE_ALLOW_PUBLISH: '0'
    }
  }))
  for (const [name, args] of [
    ['qzone_post', { text: 'QQ 空间本地预览测试', taskId: 'check', publish: false }],
    ['qzone_status', {}]
  ] as const) {
    const result = await client.callTool({ name, arguments: { ...args, profile: profileName() } })
    const data = readResult(result)
    console.log(name, data)
    if (data.status === 'account_required') {
      console.log('已识别个人空间，尚未校验账号。设置 QZONE_ACCOUNT 后再次运行可校验。')
    } else if (result.isError) {
      process.exitCode = 1
    }
  }
} finally {
  await client.close()
}
