// This function also runs inside the browser. Keep it self-contained.
export function postedCards({ owner, text, since, before }: {
  owner: string; text: string; since: number; before: string[]
}) {
  const ids = [...document.querySelectorAll<HTMLElement>('.f-single[id]')].filter(card => {
    const match = /^fct_(\d+)_311_\d+_(\d+)_/.exec(card.id)
    if (!match || match[1] !== owner || Number(match[2]) < since) return false
    const key = match[1] + '/' + match[2]
    if (before.includes(key)) return false
    const body = card.querySelector<HTMLElement>('.f-info')
    return body?.closest('.f-single') === card && !!body.getClientRects().length &&
      body.innerText.trim().replace(/\r\n?/g, '\n') === text
  }).map(card => card.id)
  return ids.length ? ids : false
}

export function postKeys() {
  return [...document.querySelectorAll('.f-single[id]')].flatMap(card => {
    const m = /^fct_(\d+)_311_\d+_(\d+)_/.exec(card.id)
    return m ? [m[1] + '/' + m[2]] : []
  })
}
