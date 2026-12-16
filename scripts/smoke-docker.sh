#!/usr/bin/env bash
# No network, published ports, user data, or real QQ credentials.
set -euo pipefail
image=${1:?Pass a locally built image}
container=$(docker run --detach --init --network none --shm-size=512m \
  -e QQ_MCP_RESOURCE=https://mcp.example.invalid/mcp \
  -e QQ_MCP_ISSUER=https://auth.example.invalid/ \
  -e QQ_MCP_JWKS=https://auth.example.invalid/jwks \
  -e QQ_MCP_SUBJECT=smoke -e QQ_MCP_CLIENT_ID=smoke -e QZONE_ACCOUNT=12345 "$image")
trap 'docker rm -f "$container" >/dev/null' EXIT
docker exec -i "$container" node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { access, constants } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import sharp from 'sharp'
import { chromium } from 'playwright-core'
assert.notEqual(process.getuid(), 0)
await access('/home/node/.qq-mcp', constants.W_OK)
const base = 'http://127.0.0.1:8789'
for (let i = 0; i < 30; i++) {
  if ((await fetch(base + '/healthz').catch(() => null))?.ok) break
  await wait(500)
}
assert.equal((await fetch(base + '/healthz')).status, 200)
assert.equal((await fetch(base + '/mcp')).status, 401)
await sharp({create: {width: 4, height: 4, channels: 3, background: 'blue'}}).png().toBuffer()
const browser = await chromium.launch({executablePath: process.env.QZONE_BROWSER_PATH})
try {
  const page = await browser.newPage()
  await page.setContent('<title>QQ MCP</title><p>空间</p>')
  assert.equal(await page.title(), 'QQ MCP')
  const client = await page.context().newCDPSession(page)
  await client.send('DOM.enable')
  await client.send('CSS.enable')
  const { root } = await client.send('DOM.getDocument')
  const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'p' })
  const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId })
  assert.ok(fonts.some(font => /WenQuanYi|文泉驿/i.test(font.familyName) && font.glyphCount >= 2), JSON.stringify(fonts))
  console.log(process.arch, browser.version(), 'healthz, OAuth, sharp and Chromium OK')
} finally { await browser.close() }
JS
