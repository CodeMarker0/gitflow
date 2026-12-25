import { translate, type Locale } from './i18n'

function formatters(locale: Locale) {
  return {
    relative: new Intl.RelativeTimeFormat(locale, { style: 'short' }),
    calendar: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }),
  }
}
const cache = new Map<Locale, ReturnType<typeof formatters>>()
function formats(locale: Locale) {
  let item = cache.get(locale)
  if (!item) {
    item = formatters(locale)
    cache.set(locale, item)
  }
  return item
}

export function calendar(date: string, locale: Locale) {
  const value = Date.parse(date)
  return Number.isFinite(value) ? formats(locale).calendar.format(value) : date
}
export function relative(date: string, locale: Locale, now = Date.now()) {
  const sec = Math.round((Date.parse(date) - now) / 1000)
  for (const [unit, value] of [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ] as const) {
    if (Math.abs(sec) >= value) return formats(locale).relative.format(Math.trunc(sec / value), unit)
  }
  return translate(locale, 'just now')
}
