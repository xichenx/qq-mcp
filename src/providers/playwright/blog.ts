import type { FrameLocator, Locator, Page } from 'playwright-core'
import type { Options } from '../../core/contracts.js'
import { account } from './qzone.js'

const rights = { private: '仅自己可见', friends: 'QQ好友可见', public: '公开' }

export async function openEditor(page: Page, template: boolean) {
  page.setDefaultTimeout(12000)
  await page.getByText('日志', { exact: true }).filter({ visible: true }).first().click()
  const frame = page.frameLocator('iframe#tblog,iframe[name="tblog"]')
  await frame.getByText(template ? '模板日志' : '写日志', { exact: true })
    .filter({ visible: true }).click()
  await frame.locator('#saveBlogButton').waitFor()
  return frame
}

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error(reason)
}

async function plainFields(frame: FrameLocator, title: string, text: string) {
  const heading = frame.locator('input#blog-title-input')
  const body = frame.frameLocator('#blogContent_Iframe').locator('body[contenteditable=true]')
  await body.waitFor()
  const empty = async () => {
    const blankTitle = await heading.evaluate(el => el instanceof HTMLInputElement && (!el.value || (el.classList.contains('light_txt') && el.value === el.placeholder)))
    const blankBody = await body.evaluate(el => el instanceof HTMLElement && !el.innerText.trim() && !el.querySelector('img,video,audio,object,embed,iframe,table'))
    check(blankTitle && blankBody, 'existing draft')
  }
  const fill = async () => {
    await heading.click()
    await heading.fill(title)
    await body.click()
    await body.fill(text)
  }
  const verify = async () => {
    check(await heading.inputValue() === title && (await body.innerText()).trim() === text, 'content mismatch')
  }
  return { empty, fill, verify }
}

// The desktop default template ships with sample headings. Refuse other layouts
// instead of overwriting an existing journal or a partially restored draft.
const defaults = ['“新年快乐”', '属于我们的新年', '大家齐齐开心过新年', '新的一年新的愿望']

function templateFields(frame: FrameLocator, title: string, sections: NonNullable<Options['sections']>) {

  const entries: [Locator, string, string][] = [[frame.locator('textarea#blog-title-input'), title, defaults[0]]]
  for (const [i, section] of sections.entries()) {
    entries.push([frame.locator('#TemplateBlog_Title' + (2 + 3 * i)), section.heading, defaults[i + 1]])
    entries.push([frame.locator('#TemplateBlog_Text' + (3 + 3 * i) + '_textarea'), section.text, ''])
  }
  const empty = async () => {
    await frame.locator("#TemplateBlog_Text9_textarea").waitFor()
    check(await frame.locator('textarea:visible').count() === 7, 'template changed')
    for (const [field, , sample] of entries) {
      check(await field.inputValue() === sample, 'different template or existing draft')
    }
  }
  const fill = async () => {
    for (const [field, value] of entries) {
      await field.click()
      await field.fill(value)
      await field.blur()
    }
  }
  const verify = async () => {
    for (const [field, value] of entries) check(await field.inputValue() === value, 'content mismatch')
  }
  return { empty, fill, verify }
}

export async function prepareBlog(page: Page, text: string, { title, visibility, sections, stillAuthorized, allowRepost = false }: Options) {
  check(title && visibility, 'missing blog title or visibility')
  const owner = account(page)
  const frame = await openEditor(page, !!sections)
  const fields = sections ? templateFields(frame, title, sections) : await plainFields(frame, title, text)
  await fields.empty()
  const permission = frame.locator('#rightTypeSelect')
  const label = rights[visibility]
  check(!!label, 'unknown visibility')
  await permission.selectOption({ label })
  const signature = frame.locator('#signatureCheck')
  if (!await signature.isVisible()) await frame.locator('#more-setting-btn').click()
  await signature.uncheck()
  const repost = frame.locator('#quoteCheck')
  await repost.setChecked(!allowRepost)
  const notice = frame.locator('#noticeInfoCheckInput')
  if (await notice.isVisible()) await notice.uncheck()
  const button = frame.locator('button#saveBlogButton')
  async function guard() {
    if (stillAuthorized) check(await stillAuthorized(), 'schedule authorization changed')
    check(owner && account(page) === owner, 'account changed')
    check(await permission.locator('option:checked').textContent() === label, 'visibility mismatch')
    check(!await signature.isChecked() && await repost.isChecked() === !allowRepost, 'options changed')
    check(!await frame.locator('#synTweetChk:checked,#sendFuture:checked,#setTopCheck:checked,#noticeInfoCheckInput:visible:checked').count(), 'unexpected sync')
  }
  await guard()
  return async () => {
    await guard()
    await fields.empty()
    await fields.fill()
    await button.click({ trial: true })
    await fields.verify()
    await guard()
    await button.click()
    const success = /^(日志发表成功|发表日志成功|发表成功|日志发布成功)[！!。]?$/
    await Promise.any([frame, page].map(scope =>
      scope.getByText(success).filter({ visible: true }).first().waitFor({ timeout: 15000 })))
  }
}
