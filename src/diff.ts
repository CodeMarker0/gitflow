export function parseDiff(raw: string) {
  let a = 0,
    b = 0,
    seen = false
  const lines = raw.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
    .map((s, i) => {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(s)
      if (h) {
        a = +h[1]
        b = +h[2]
        seen = true
      }
      const sign = seen && !h && [' ', '-', '+'].includes(s[0]) ? s[0] : ''
      return {
        i,
        left: sign && sign !== '+' ? a++ : 0,
        right: sign && sign !== '-' ? b++ : 0,
        sign,
        text: sign ? s.slice(1).replace(/\r$/, '') : s,
        kind: sign === '+' ? 'plus' : sign === '-' ? 'minus' : h ? 'hunk' : sign ? 'context' : 'meta',
      }
    })
    .filter((l) => !seen || l.kind !== 'meta' || l.text.startsWith('\\'))
}
