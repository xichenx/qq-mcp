import type { Page } from 'playwright-core'
import { z } from 'zod'
import { range, type Result, type Visibility } from './contracts.js'
import { likeInput, locateFeed } from './feed.js'
import { publish } from './publish.js'
import { account, withSpacePage } from './qzone.js'

export const repostInput = likeInput.omit({ like: true }).extend({
  visibility: range, text: z.string().trim().max(500).regex(/^[^\p{Cc}\p{Cf}]*$/u).default(''),
  publish: z.boolean().default(false)
})
type Repost = z.infer<typeof repostInput>
type Review = (summary: string, taskId: string, visibility: Visibility) => Promise<Result | undefined>
const labels = {
  public: /^(公开|所有人可见|所有人可看)$/,
  friends: /^(QQ好友可见|好友可见|QQ好友可看)$/,
  private: /^(仅自己可见|仅自己可看|仅主人可见)$/
}

export async function repost(page: Page, id: string, input: Repost, review?: Review, root?: string) {
  if (account(page) !== id) return { status: 'account_mismatch' }
  const { feedRef, taskId, text, visibility } = input
  const source = await locateFeed(page, id, feedRef)
  if (!source) return { status: 'target_unavailable' }
  const card = await source.root.elementHandle()
  const checkSource = async () => {
    const item = await locateFeed(page, id, feedRef)
    return !!item && item.root.evaluate((el, old) => el === old, card)
  }
  const trigger = source.root.locator('.qz_forward_btn:visible, .f-forward:visible, [data-action="forward"]:visible')
  if (await trigger.count() !== 1 || !await trigger.evaluate((el, { key, owner }) =>
    (!el.hasAttribute('data-tid') || el.getAttribute('data-tid') === key) &&
    (!el.hasAttribute('data-uin') || el.getAttribute('data-uin') === owner) &&
    !el.closest('.f-comments,.comments-item,.f-comment,.f-reprint,.f-reply') &&
    !el.matches(':disabled,[aria-disabled=true],.disabled') &&
    (!(el instanceof HTMLAnchorElement) || /^(#|javascript:void\(0\);?)?$/.test(el.getAttribute('href') ?? '')), { key: source.key, owner: source.owner })) {
    return { status: 'repost_unavailable' }
  }
  const detail = { action: '转发到我的 QQ 空间', feedRef, author: source.author.slice(0, 80),
    original: source.text.slice(0, 500), truncated: source.text.length > 500, text, visibility }
  if (!await checkSource()) return { status: 'target_unavailable' }
  if (!input.publish) return { status: 'preview', ...detail }
  if (!review) return { status: 'confirmation_required' }
  const pending = await review(JSON.stringify(detail, null, 2), taskId, visibility)
  if (pending) return pending
  if (!await checkSource()) return { status: 'target_unavailable' }

  const result = await publish({ taskId: 'feed-repost/' + feedRef + '/' + taskId, text, visibility }, {
    expected: id, root, session: run => run({ id, prepare: async () => {
      const dialog = page.locator('[role=dialog]:visible, .mod-dialog:visible, .ui-dialog:visible')
        .filter({ hasText: /转发/ })
      const success = page.getByText(/^(转发成功|已成功转发)$/).filter({ visible: true })
      if (await dialog.count() || await success.count()) throw Error('existing dialog')
      const open = await trigger.elementHandle()
      if (!await checkSource() || !await trigger.evaluate((el, old) => el === old, open)) throw Error('source changed')
      await open.click()
      const modal = await dialog.elementHandle()
      const originalMatches = () => dialog.evaluate((el, { key, owner }) => {
        const bound = el.matches('[data-tid][data-uin]') ? el : el.querySelector('.f-reprint[data-tid][data-uin], .forward-source[data-tid][data-uin]')
        if (bound) return bound.getAttribute('data-tid') === key && bound.getAttribute('data-uin') === owner
        const links = el.querySelectorAll<HTMLAnchorElement>('a[href*="/mood/"]')
        return links.length === 1 && links[0].href.split(/[?#]/)[0] === 'https://user.qzone.qq.com/' + owner + '/mood/' + key
      }, { key: source.key, owner: source.owner })
      if (!await originalMatches()) throw Error('unverified original')
      const field = dialog.locator('textarea:visible, [contenteditable=true]:visible')
      const value = () => field.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : (el as HTMLElement).innerText.trim())
      if (await value()) throw Error('existing draft')
      if (text) await field.fill(text)
      const choice = dialog.getByRole('radio', { name: labels[visibility] })
      await choice.check()
      const submit = dialog.getByRole('button', { name: /^(转发|确定转发|发表)$/ })
      const button = await submit.elementHandle()
      const verify = async () => {
        if (!await checkSource() || !await dialog.evaluate((el, old) => el === old, modal) ||
            !await originalMatches() || await value() !== text || !await choice.isChecked() ||
            await dialog.getByRole('radio', { checked: true }).count() !== 1 ||
            await dialog.locator('input[type=checkbox]:checked,[role=checkbox][aria-checked=true],[role=switch][aria-checked=true]').count() ||
            !await submit.evaluate((el, old) => el === old, button) || await success.count()) throw Error('settings changed')
      }
      await button.click({ trial: true })
      await verify()
      return async () => {
        await verify()
        await button.click()
        await success.waitFor({ timeout: 8000 })
        if (account(page) !== id) throw Error('account changed')
      }
    } })
  })
  return result.status === 'published' ? { ...result, visibility, feedRef } : result
}

export function runRepost(expected: string, input: Repost, review: Review) {
  return withSpacePage(async (page, id) => {
    if (id !== expected) return { status: 'account_mismatch' }
    page.setDefaultTimeout(8000)
    return repost(page, id, input, review)
  })
}
