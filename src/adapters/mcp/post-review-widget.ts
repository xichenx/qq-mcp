import { App } from '@modelcontextprotocol/ext-apps'

const app = new App({ name: 'qq-mcp-confirmation', version: '2.0.0' }, {}, { autoResize: true })
const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (id: string) => el<HTMLButtonElement>('#' + id)
const form = el<HTMLFormElement>('form')
const status = el('#status')
const area = el<HTMLTextAreaElement>('textarea')
const picker = el<HTMLInputElement>('input[type=file]')
const grid = el('#grid')
const edit = button('edit')
const lookup = button('lookup')
const cancel = button('cancel')
const confirm = button('confirm')
const selected = () => form.querySelector<HTMLInputElement>('input:checked')?.value
type Envelope = { structuredContent?: unknown; _meta?: Record<string, unknown> }
type Bridge = { toolOutput?: Record<string, unknown>; toolResponseMetadata?: Record<string, unknown>
  callTool(name: string, args: Record<string, unknown>): Promise<Envelope> }
const bridge = () => (window as unknown as { openai?: Bridge }).openai
type Photo = { src: string; ref: string | number }
let library: Photo[] = []
let photos: Photo[] = []
let index = -1
let editing = false
let working = false
let connected = false
let token = ''
let expires = 0
let original = ''
let hadPhotos = false
let identity: { profile: string; taskId: string }
let attempted = false
let state: 'loading' | 'ready' | 'locked' | 'done' = 'loading'
const size = (items: Photo[]) => items.reduce((n, x) => n + (typeof x.ref === 'string' ? x.ref.length : 0), 0)

function update() {
  const disabled = working || state !== 'ready' || expires <= Date.now()
  edit.disabled = cancel.disabled = area.disabled = disabled
  el<HTMLFieldSetElement>('fieldset').disabled = disabled || editing
  confirm.disabled = disabled || editing || !area.value.trim() || !selected()
  lookup.hidden = state !== 'locked'
  lookup.disabled = working
  document.body.classList.toggle('editing', editing)
  el('#library').hidden = !el('#choices').childElementCount || state !== 'ready' || (!editing && !!photos.length)
  form.hidden = editing || state === 'done' || !identity
  if (state === 'done') edit.hidden = true
  const title = state === 'done' ? (status.className === 'ok' ? '已发布' : '已取消')
    : editing ? '编辑图文' : '发布预览'
  el('h1').textContent = title
  el('#edit span').textContent = editing ? '预览说说' : '编辑图文'
  el('#edit svg').toggleAttribute('hidden', editing)
  confirm.textContent = !selected() && state === 'ready' ? '请先选择可见范围' : '确认发布'
  el('#selection').textContent = (area.value.trim() !== original ? '已编辑 · ' : '') +
    (photos.length ? '已选 ' + photos.length + ' 张图片' : '纯文字')
  el('#count').textContent = area.value.length + ' / 2000'
  button('left').disabled = disabled || index <= 0
  button('right').disabled = disabled || index < 0 || index >= photos.length - 1
  button('remove').disabled = disabled || index < 0
  el('#choices').querySelectorAll('button').forEach(tile => { tile.disabled = disabled || photos.length >= 9 })
  button('add').disabled = disabled || photos.length >= 9
  button('add').textContent = '＋ 照片 ' + photos.length + '/9'
}
function render() {
  el('#editor').hidden = el('#controls').hidden = !editing
  el('#text').hidden = editing
  el('#text').textContent = area.value.trim()
  button('zoom').hidden = true
  const choices = library.filter(item => !photos.includes(item))
  el('#choices').replaceChildren(...choices.map(item => {
    const tile = document.createElement('button')
    const img = document.createElement('img')
    img.src = item.src
    img.alt = '添加图片 ' + (Number(item.ref) + 1)
    tile.append(img)
    tile.onclick = () => {
      if (working || state !== 'ready' || photos.length >= 9 || photos.includes(item)) return
      editing = true
      form.reset()
      index = photos.push(item) - 1
      render()
    }
    return tile
  }))
  grid.hidden = !photos.length
  grid.className = editing ? '' : photos.length === 3 ? 'triptych' : photos.length === 1 ? 'single' : [2, 4].includes(photos.length) ? 'pair' : ''
  grid.replaceChildren(...photos.map(({ src }, i) => {
    const tile = document.createElement('button')
    const img = document.createElement('img')
    img.src = src
    img.alt = '配图 ' + (i + 1)
    tile.dataset.number = String(i + 1)
    tile.append(img)
    if (editing && index === i) tile.className = 'picked'
    tile.onclick = () => {
      if (editing) { index = i; render() }
      else {
        el<HTMLImageElement>('#large').src = src
        button('zoom').hidden = false
        grid.hidden = true
      }
    }
    return tile
  }))
  update()
}
button('zoom').onclick = render
area.oninput = update
edit.onclick = () => {
  if (editing && !area.value.trim()) { status.textContent = '请填写说说正文。'; area.focus(); return }
  editing = !editing
  if (editing) form.reset()
  status.textContent = ''
  if (editing && photos.length && index < 0) index = 0
  render()
}
function move(delta: number) {
  const to = index + delta
  if (index < 0 || to < 0 || to >= photos.length) return
  const [item] = photos.splice(index, 1)
  photos.splice(to, 0, item)
  index = to
  render()
}
button('left').onclick = () => move(-1)
button('right').onclick = () => move(1)
button('remove').onclick = () => {
  if (index < 0) return
  photos.splice(index, 1)
  index = Math.min(index, photos.length - 1)
  render()
}
button('add').onclick = () => picker.click()
async function compress(file: File) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size > 16 * 1024 * 1024) throw Error()
  const img = new Image()
  img.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
  try {
    await img.decode()
    if (img.naturalWidth * img.naturalHeight > 40000000) throw Error()
    const canvas = document.createElement('canvas')
    for (const max of [1600, 1200, 900, 640]) {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const src = canvas.toDataURL('image/jpeg', 0.84)
      if (src.length <= 600000) return { src, ref: src }
    }
    throw Error()
  } finally { img.removeAttribute('src') }
}
picker.onchange = async () => {
  const files = Array.from(picker.files ?? [])
  picker.value = ''
  if (!files.length || working || state !== 'ready' || !editing) return
  if (files.length + photos.length > 9) { status.textContent = '最多添加 9 张照片。'; return }
  working = true
  update()
  status.textContent = '正在处理照片…'
  try {
    const batch = [...photos]
    for (const file of files) {
      const photo = await compress(file)
      if (batch.some(item => item.src === photo.src) || size(batch) + photo.src.length > 2000000) {
        status.textContent = '照片重复或总大小超限。本批未添加，请减少照片后再选。'
        return
      }
      batch.push(photo)
    }
    photos = batch
    index = photos.length - 1
    status.textContent = '照片已加入草稿，尚未上传。'
  } catch { status.textContent = '本批未添加，请选择可解码的静态图片，单张不超过 16 MB。' }
  finally { working = false; render() }
}
async function call(name: string, args: Record<string, unknown>) {
  const result = connected ? await app.callServerTool({ name, arguments: args }) : await bridge()!.callTool(name, args)
  return result.structuredContent as { status: string; visibility?: string }
}
function report(data: { status: string; visibility?: string }) {
  const value = data.status
  state = 'done'
  if (value === 'published' || value === 'already_published') {
    status.className = 'ok'
    if (value === 'already_published') {
      grid.hidden = button('zoom').hidden = el('#text').hidden = form.hidden = edit.hidden = true
    }
    status.textContent = value === 'published' ? '发布成功。回执：published' + (data.visibility ? ' · ' + data.visibility : '')
      : '该任务已有成功记录，未重复发送。'
  } else if (value === 'cancelled') status.textContent = '已取消，未发布。'
  else {
    state = 'locked'
    status.textContent = value === 'running' ? '正在发布，请稍后查询回执。'
      : value === 'no_receipt' || value === 'confirmation_required' ? '尚无成功回执，请核对原任务，不要重复发送。'
      : '回执：' + value + '。请核对结果，不要重复发送。'
  }
  update()
}
async function check() {
  if (!identity || working || state === 'done' || state === 'ready') return
  working = true
  update()
  status.textContent = '正在查询回执…'
  try {
    const data = await call('qzone_post_receipt', identity)
    // The host can replay the original draft even after an edited version was sent.
    if (data.status === 'published' || data.status === 'already_published') {
      grid.hidden = button('zoom').hidden = el('#text').hidden = form.hidden = edit.hidden = true
    }
    if (data.status === 'confirmation_required' && expires <= Date.now()) {
      state = 'locked'
      status.textContent = '卡片已过期，不能继续发布。'
    } else if (data.status === 'confirmation_required' && !attempted) {
      state = 'ready'
      status.textContent = ''
    } else report(data)
  } catch { state = 'locked'; status.textContent = '未能查询回执。请刷新插件工具后再查询。' }
  finally { working = false; update() }
}
lookup.onclick = check
function display(result: Envelope) {
  const data = result.structuredContent as Record<string, unknown> | undefined
  const meta = result._meta?.qqPostReview as { token?: string; expires?: number; thumbnails?: string[] } | undefined
  const review = data?.review as { profile: string; suffix: string; text: string; taskId: string; photoCount?: number; selectedCount?: number } | undefined
  if (token || !data?.status) return
  if (!review) {
    el('#details').textContent = '任务结果'
    form.hidden = edit.hidden = true
    report({ status: String(data.status) })
    lookup.hidden = true
    return
  }
  if (!meta?.token || !meta.expires || (review.photoCount ?? 0) !== (meta.thumbnails?.length ?? 0)) {
    status.textContent = '卡片数据不完整，无法发布。'
    return
  }
  token = meta.token
  expires = meta.expires
  identity = { profile: review.profile, taskId: review.taskId }
  el('#profile').textContent = review.profile === 'qq' + review.suffix ? 'QQ 空间' : review.profile
  el('#details').textContent = ' · 尾号 ' + review.suffix
  el('#task').textContent = 'QQ 空间 · ' + review.profile + ' · 任务 ' + review.taskId
  area.value = original = review.text
  library = (meta.thumbnails ?? []).map((src, ref) => ({ src, ref }))
  photos = library.slice(0, review.selectedCount ?? library.length)
  hadPhotos = library.length > 0
  render()
  window.setTimeout(() => {
    if (state !== 'ready') return
    state = 'locked'
    status.textContent = '卡片已过期，请查询回执后再处理。'
    update()
  }, Math.max(0, expires - Date.now()))
  if (connected || bridge()?.callTool) void check()
}
app.ontoolresult = display
const legacy = () => {
  const meta = bridge()?.toolResponseMetadata
  const nested = (meta?.mcp_tool_result ?? meta?.call_tool_result) as Envelope | undefined
  display({ structuredContent: bridge()?.toolOutput, _meta: nested?._meta ?? meta?._meta as Record<string, unknown> ?? meta })
}
window.addEventListener('openai:set_globals', legacy)
form.addEventListener('change', update)
async function submit(action: 'confirm' | 'cancel') {
  if (working || state !== 'ready' || !token || expires <= Date.now()) return
  const visibility = selected()
  if (action === 'confirm' && (!visibility || editing || !area.value.trim())) return
  if (action === 'confirm' && Array.from(grid.querySelectorAll('img')).some(img => !img.complete || !img.naturalWidth)) {
    status.textContent = '照片尚未完整显示，请检查配图后再确认。'
    return
  }
  working = true
  state = 'locked'
  update()
  status.textContent = action === 'confirm' ? '正在发布，请勿重复操作…' : '正在取消…'
  attempted = true
  const changes = action === 'cancel' ? {} : { visibility,
    ...(area.value.trim() !== original ? { text: area.value.trim() } : {}),
    ...(photos.length || hadPhotos ? { photos: photos.map(item => item.ref) } : {}) }
  try { report(await call('qzone_post_review_submit', { token, action, ...changes })) }
  catch { state = 'locked'; status.textContent = '未取得回执，请查询结果，禁止重复发送。' }
  finally { working = false; update() }
}
form.addEventListener('submit', event => { event.preventDefault(); if (event.isTrusted) void submit('confirm') })
cancel.addEventListener('click', event => { if (event.isTrusted) void submit('cancel') })
legacy()
void app.connect(undefined, { timeout: 8000 }).then(() => { connected = true; void check() }, () => {
  legacy()
  if (token && bridge()?.callTool) void check()
  else if (!token && state === 'loading') status.textContent = '当前客户端未加载聊天内确认卡片。'
})
