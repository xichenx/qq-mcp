import { App } from '@modelcontextprotocol/ext-apps'

const app = new App({ name: 'qq-mcp-confirmation', version: '1.0.0' }, {}, { autoResize: true })
const form = document.querySelector<HTMLFormElement>('form')!
const details = document.querySelector<HTMLElement>('#details')!
const text = document.querySelector<HTMLElement>('#text')!
const status = document.querySelector<HTMLElement>('#status')!
const confirm = document.querySelector<HTMLButtonElement>('#confirm')!
const cancel = document.querySelector<HTMLButtonElement>('#cancel')!
let token = ''
let expires = 0
let running = false
let connected = false
let finished = false
type Envelope = { structuredContent?: unknown; _meta?: Record<string, unknown> }
function display(result: Envelope) {
  const data = result.structuredContent as Record<string, unknown> | undefined
  const meta = result._meta?.qqPostReview as { token?: string; expires?: number } | undefined
  const review = data?.review as { profile: string; suffix: string; text: string; taskId: string; visibility: string } | undefined
  if (review && meta?.token && meta.expires) {
    token = meta.token
    expires = meta.expires
    details.textContent = '账号：' + review.profile + '（尾号 ' + review.suffix + '）\n任务：' + review.taskId
    text.textContent = review.text
    status.textContent = '请核对正文并选择谁可以看见。尚未发布。'
    cancel.disabled = false
  } else if (data?.status) {
    status.textContent = String(data.status)
    finished = true
  }
  update()
}
function update() {
  confirm.disabled = !token || !form.querySelector('input:checked') || running || finished || expires <= Date.now()
}
app.ontoolresult = display
const legacy = () => {
  const bridge = (window as unknown as { openai?: { toolOutput?: Record<string, unknown>; toolResponseMetadata?: Record<string, unknown> } }).openai
  const meta = bridge?.toolResponseMetadata
  const nested = (meta?.mcp_tool_result ?? meta?.call_tool_result) as Envelope | undefined
  display({ structuredContent: bridge?.toolOutput, _meta: nested?._meta ?? meta?._meta as Record<string, unknown> ?? meta })
}
window.addEventListener('openai:set_globals', legacy)
form.addEventListener('change', update)
async function submit(action: 'confirm' | 'cancel') {
  if (running || finished || !token || expires <= Date.now()) return
  const visibility = form.querySelector<HTMLInputElement>('input:checked')?.value
  if (action === 'confirm' && !visibility) return
  running = true
  update()
  cancel.disabled = true
  status.textContent = action === 'confirm' ? '正在发布，请勿重复操作…' : '正在取消…'
  const args = { token, action, ...(visibility ? { visibility } : {}) }
  try {
    const result = connected ? await app.callServerTool({ name: 'qzone_post_review_submit', arguments: args })
      : await (window as unknown as { openai: { callTool: (name: string, args: unknown) => Promise<Envelope> } }).openai.callTool('qzone_post_review_submit', args)
    const data = result.structuredContent as Record<string, unknown> | undefined
    const value = String(data?.status ?? 'unknown')
    finished = true
    status.textContent = value === 'published' || value === 'already_published'
      ? '发布成功。回执：' + value + '；可见范围：' + (data?.visibility ?? visibility)
      : value === 'cancelled' ? '已取消，未发布。' : '回执：' + value + '。请核对结果，不要重复发送。'
  } catch {
    finished = true
    status.textContent = '未取得回执，请回到聊天核对，禁止重复发送。'
  } finally { running = false; update() }
}
form.addEventListener('submit', event => { event.preventDefault(); if (event.isTrusted) void submit('confirm') })
cancel.addEventListener('click', event => { if (event.isTrusted) void submit('cancel') })
legacy()
void app.connect(undefined, { timeout: 8000 }).then(() => { connected = true }, () => {
  legacy()
  if (!token) status.textContent = '当前客户端未加载聊天内确认卡片。请使用备用确认页，尚未发布。'
})
