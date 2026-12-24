const relativeFormat = {
  en: new Intl.RelativeTimeFormat('en', { style: 'short' }),
  zh: new Intl.RelativeTimeFormat('zh-CN', { style: 'short' }),
}
const calendarFormat = {
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }),
  zh: new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }),
}
export function calendar(date: string, zh: boolean) {
  const value = Date.parse(date)
  return Number.isFinite(value) ? calendarFormat[zh ? 'zh' : 'en'].format(value) : date
}
export function relative(date: string, zh: boolean, now = Date.now()) {
  const sec = Math.round((Date.parse(date) - now) / 1000)
  for (const [unit, value] of [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ] as const) {
    if (Math.abs(sec) >= value) return relativeFormat[zh ? 'zh' : 'en'].format(Math.trunc(sec / value), unit)
  }
  return zh ? '刚刚' : 'just now'
}
