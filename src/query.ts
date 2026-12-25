import { translate, type Locale } from './i18n'
import { pathName } from './protocol'
export interface Term {
  key: 'author' | 'branch' | 'sha' | 'path' | 'after' | 'before' | 'text' | 'exclude' | 'me'
  value: string
}
export function quote(value: string) {
  return /[\s"\\]/.test(value) ? JSON.stringify(value) : value
}
export function serialize(t: Term) {
  if (t.key === 'me' || t.key === 'exclude') return t.value
  if (t.key === 'text')
    return t.value.includes(':') || t.value === '@me' ? JSON.stringify(t.value) : quote(t.value)
  if (t.key === 'author' && t.value === '@me') return 'author:"@me"'
  return t.key + ':' + quote(t.value)
}
export function parse(input: string, locale: Locale = 'en'): Term[] {
  const terms: Term[] = []
  const fail = (s: string): never => {
    throw Error(translate(locale, 'Check field, date or closing quote') + ' · ' + s)
  }
  let i = 0
  while (i < input.length) {
    if (/\s/.test(input[i])) {
      i++
      continue
    }
    const m = /^([a-zA-Z]+):/.exec(input.slice(i))
    let key = m?.[1].toLowerCase() ?? 'text'
    if (m) i += m[0].length
    let v = '',
      q = false
    const quoted = input[i] === '"'
    while (i < input.length && (q || !/\s/.test(input[i]))) {
      const c = input[i++]
      if (c === '"') q = !q
      else if (q && c === '\\' && /["\\nrt]/.test(input[i] ?? '')) {
        const e = input[i++]
        v += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e
      } else v += c
    }
    if (!v || q || v.includes('\0')) fail(v || key)
    if (key === 'file') key = 'path'
    if (!['author', 'branch', 'sha', 'path', 'after', 'before', 'text'].includes(key)) fail(key)
    if (
      key === 'path' &&
      (!pathName.safeParse(v).success || /^(?:[a-z]:[\\/]|\\)/i.test(v) || v.split(/[\\/]/).includes('..'))
    )
      fail(v)
    if (key === 'sha' && !/^[\da-f]{4,64}$/i.test(v)) fail(v)
    if (key === 'after' || key === 'before') {
      const d = new Date(v + 'T00:00:00')
      if (!/^\d{4}-\d\d-\d\d$/.test(v) || !Number.isFinite(+d) || d.getDate() !== Number(v.slice(-2))) fail(v)
    }
    if (!quoted && !m && v === '-is:merge') key = 'exclude'
    if (!quoted && v === '@me' && ['author', 'text'].includes(key)) key = 'me'
    terms.push({ key: key as Term['key'], value: v })
  }
  return terms
}
