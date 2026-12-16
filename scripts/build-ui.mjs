import { build } from 'esbuild'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const result = await build({ entryPoints: [fileURLToPath(new URL('../src/adapters/mcp/post-review-widget.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, write: false })
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const template = await readFile(new URL('../src/adapters/mcp/post-review.html', import.meta.url), 'utf8')
const html = template.replace('<!--widget-->', () => '<script type="module">' + script + '</script>')
const out = new URL('../dist/adapters/mcp/', import.meta.url)
await mkdir(out, { recursive: true })
await writeFile(new URL('post-review.html', out), html)
