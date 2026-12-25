import simplifiedChinese from './locales/zh-CN'

export const locales = ['en', 'zh-CN'] as const
export type Locale = (typeof locales)[number]
export type Message = keyof typeof simplifiedChinese

// Match VS Code's package.nls.zh.json fallback for Chinese language packs.
export function localeFor(language: string): Locale {
  return /^zh(?:[-_]|$)/i.test(language) ? 'zh-CN' : 'en'
}

const translations: Record<Exclude<Locale, 'en'>, Record<Message, string>> = {
  'zh-CN': simplifiedChinese,
}

// The English source string doubles as the message key. Format parameters
// after lookup so paths and Git output can never be interpreted as messages.
export function translate(locale: Locale, message: Message, ...args: (string | number)[]) {
  const text = locale === 'en' ? message : translations[locale][message]
  return args.length ? text.replace(/\{(\d+)\}/g, (token, i) => String(args[Number(i)] ?? token)) : text
}
