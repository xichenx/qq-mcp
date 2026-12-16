// Run after a clean build. Test the tarball in isolation, never the developer's QQ profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const json = file => JSON.parse(readFileSync(file, 'utf8'))
const pkg = json('package.json')
const lock = json('package-lock.json')
assert.equal(pkg.name, '@xichenx/qq-mcp')
assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
assert.equal(json('.release-please-manifest.json')['.'], pkg.version)
for (const entry of [lock, lock.packages['']]) {
  assert.equal(entry.name, pkg.name)
  assert.equal(entry.version, pkg.version)
}
const expected = [
  'package.json', 'README.md', 'server.js', 'android/journal.py', 'android/build.sh',
  'android/JournalInput.java', 'dist/adapters/mcp/post-review.html',
  ...readdirSync('src', { recursive: true }).filter(p => p.endsWith('.ts') && !p.endsWith('.test.ts'))
    .map(p => 'dist/' + p.replaceAll('\\', '/').replace(/\.ts$/, '.js'))
]
const dir = mkdtempSync(join(tmpdir(), 'qq-package-'))
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: 'utf8', timeout: 120000 })
try {
  const [pack] = JSON.parse(npm('pack', '--ignore-scripts', '--json', '--pack-destination', dir))
  assert.deepEqual(pack.files.map(f => f.path).sort(), expected.sort(), 'Unexpected or missing package files')
  const file = join(dir, pack.filename)
  const project = join(dir, 'consumer')
  mkdirSync(project)
  writeFileSync(join(project, 'package.json'), '{"private":true}')
  npm('install', '--prefix', project, '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', file)
  const bin = join(project, 'node_modules/.bin/qq-mcp')
  const env = { HOME: dir, PATH: process.env.PATH, QZONE_CHATGPT_UI: '1' }
  const preview = execFileSync(bin, ['post', 'preview', '--text', 'test', '--task-id', 'smoke', '--visibility', 'private'],
    { cwd: project, env, encoding: 'utf8', timeout: 15000 })
  assert.equal(JSON.parse(preview).status, 'preview')
  const client = new Client({ name: 'package-check', version: '1' })
  try {
    await client.connect(new StdioClientTransport({ command: bin, args: ['posts'], cwd: project, env }))
    assert.equal(client.getServerVersion().version, pkg.version)
    const { tools } = await client.listTools()
    const review = tools.find(tool => tool.name === 'qzone_post_review')
    assert.ok(tools.some(tool => tool.name === 'qzone_post'))
    const { contents } = await client.readResource({ uri: review._meta.ui.resourceUri })
    assert.match(contents[0].text, /编辑图文/)
  } finally { await client.close() }
  const out = resolve('release-artifacts', 'v' + pkg.version)
  mkdirSync(out, { recursive: true })
  const bytes = readFileSync(file)
  const hash = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(join(out, pack.filename), bytes)
  writeFileSync(join(out, 'SHA256SUMS'), hash + '  ' + pack.filename + '\n')
  console.log('Verified', pack.filename, hash)
} finally { rmSync(dir, { recursive: true, force: true }) }
