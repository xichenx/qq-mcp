import { browserLocation } from './providers/playwright/qzone.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { prepareBlog } from './providers/playwright/blog.js'

const sections = ['晨', '午', '夜'].map(heading => ({ heading, text: '测试段落\n第二行' }))
const fields = ['属于我们的新年', '大家齐齐开心过新年', '新的一年新的愿望'].map((sample, i) =>
  `<textarea id="TemplateBlog_Title${2 + i*3}">${sample}</textarea>
  <textarea id="TemplateBlog_Text${3 + i*3}_textarea"></textarea>`).join('')

test('offline blog editors preserve drafts, check privacy and submit once', async t => {
  const browser = await chromium.launch(browserLocation())
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: '<button>日志</button><iframe id="tblog" name="tblog" width="900" height="600"></iframe>'
  }))
  await page.goto('https://user.qzone.qq.com/123')
  const frame = page.frame({ name: 'tblog' })
  assert(frame)
  for (const template of [false, true]) {
    await frame.setContent(`<button>写日志</button><button>模板日志</button>
      ${template ? '<textarea id="blog-title-input">“新年快乐”</textarea>' + fields :
        '<input id="blog-title-input"><iframe id="blogContent_Iframe" srcdoc="<body contenteditable=true></body>"></iframe>'}
      <select id="rightTypeSelect"><option>公开</option><option>仅自己可见</option></select>
      <input type=checkbox id="signatureCheck" checked><input type=checkbox id="quoteCheck">
      <input type=checkbox id="noticeInfoCheckInput" checked>
      <button id="saveBlogButton" onclick="this.textContent='发表成功'">发表</button>`)
    const options = { title: '今天', visibility: 'private' as const, sections: template ? sections : undefined }
    const send = await prepareBlog(page, '第一行\n第二行', options)
    const rights = frame.locator('#rightTypeSelect')
    assert.equal(await rights.inputValue(), '仅自己可见')
    assert.equal(await frame.locator('#noticeInfoCheckInput').isChecked(), false)
    await rights.selectOption('公开')
    await assert.rejects(send(), /visibility mismatch/)
    await rights.selectOption('仅自己可见')
    await send()
    assert.equal(await frame.locator('#blog-title-input').inputValue(), '今天')
    assert.equal(await frame.locator('#saveBlogButton').innerText(), '发表成功')
    await assert.rejects(prepareBlog(page, '其他', options), /draft/)
  }
})
