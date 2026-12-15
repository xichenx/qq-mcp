#!/usr/bin/env node
async function stdio(scheduled: boolean) {
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const { createServer } = await import('./adapters/mcp/tools.js')
  await createServer({ scheduled }).connect(new StdioServerTransport())
}

switch (process.argv[2] ?? 'stdio') {
  case 'approvals': {
    const { approvalApp, approvalConfig } = await import('./adapters/web/approval-service.js')
    const { loadOwner } = await import('./providers/playwright/scan.js')
    await loadOwner()
    const { internal } = approvalConfig(process.env)
    const listener = approvalApp().listen(Number(internal.port || 80), '127.0.0.1')
    listener.once('listening', () => console.error('QQ mobile approval service ready'))
    break
  }
  case 'approve-schedule': {
    const { approveSchedule } = await import('./core/schedule-consent.js')
    const { loadOwner } = await import('./providers/playwright/scan.js')
    const { readFileSync } = await import('node:fs')
    await loadOwner()
    const result = await approveSchedule(JSON.parse(readFileSync(0, 'utf8')))
    console.log(JSON.stringify(result))
    if (result.status !== 'authorized') process.exitCode = 1
    break
  }
  case 'approve-post': {
    const { allowPost } = await import('./core/consent.js')
    const { readFileSync } = await import('node:fs')
    console.log(await allowPost(JSON.parse(readFileSync(0, 'utf8'))))
    break
  }
  case 'remote': {
    const { remoteApp } = await import('./adapters/mcp/remote.js')
    const host = process.env.QQ_MCP_BIND || '127.0.0.1'
    const app = remoteApp(process.env)
    const listener = app.listen(Number(process.env.PORT || 8789), host, () => {
      const jobs = app.jobs
      if (!jobs) return
      listener.once('close', jobs.start())
    })
    break
  }
  case 'login':
  case 'login-headless':
  case 'check': {
    const { profiles } = await import('./core/profiles.js')
    const { loadOwner } = await import('./providers/playwright/scan.js')
    await loadOwner()
    const accounts = profiles(process.env, true)
    await accounts.run(process.argv[3] ?? 'default', async () => {
      if (process.argv[2] === 'login-headless') await import('./login-headless.js')
      else if (process.argv[2] === 'login') await import('./login.js')
      else await import('./check.js')
    })
    break
  }
  case 'posts':
  case 'private': await import('./private.js'); break
  case 'scheduled':
    await stdio(true)
    break
  case 'stdio': await stdio(false); break
  case 'scheduled-http':
  case 'http': {
    const { listen, portOf } = await import('./adapters/mcp/http.js')
    const scheduled = process.argv[2] === 'scheduled-http'
    const token = scheduled ? process.env.QZONE_SCHEDULE_TOKEN : process.env.QZONE_MCP_TOKEN
    if (scheduled && (!token || token === process.env.QZONE_MCP_TOKEN)) throw Error('Set a separate QZONE_SCHEDULE_TOKEN')
    const listener = listen(token, Number(process.env.PORT || (scheduled ? 8788 : 8787)), { scheduled })
    listener.on('listening', () => console.error('QQ MCP http://127.0.0.1:' + portOf(listener) + '/mcp'))
    break
  }
  default: {
    const { main } = await import('./cli.js')
    process.exitCode = await main(process.argv.slice(2))
  }
}
