import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const result = await build({ entryPoints: [fileURLToPath(new URL('../src/adapters/mcp/post-review-widget.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, write: false })
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>确认发布说说</title>
<style>:root{color-scheme:light dark}body{margin:0;padding:16px;font:15px/1.6 system-ui,sans-serif;background:var(--color-background-primary,Canvas);color:var(--color-text-primary,CanvasText)}h2{margin:0 0 8px;font-size:18px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;border:1px solid #8886;border-radius:10px;padding:12px}fieldset{border:0;padding:0;margin:16px 0}label{display:block;padding:8px 0}button{font:inherit;padding:10px 16px;border:1px solid #8886;border-radius:10px;cursor:pointer}#confirm{background:#166534;color:white}button:disabled{opacity:.45;cursor:default}#status{overflow-wrap:anywhere}input{margin-right:8px}</style>
<h2>确认发布 QQ 空间说说</h2><pre id="details">正在加载账号和任务…</pre><pre id="text"></pre>
<form><fieldset><legend>谁可以看见（必须选择）</legend><label><input type="radio" name="visibility" value="private" required>仅自己可见</label><label><input type="radio" name="visibility" value="friends">QQ 好友可见</label><label><input type="radio" name="visibility" value="public">公开</label></fieldset><button id="confirm" type="submit" disabled>确认并发布一次</button> <button id="cancel" type="button" disabled>取消</button></form><p id="status" role="status" aria-live="polite">尚未发布。</p><script type="module">${script}</script></html>`
const out = new URL('../dist/adapters/mcp/', import.meta.url)
await mkdir(out, { recursive: true })
await writeFile(new URL('post-review.html', out), html)
