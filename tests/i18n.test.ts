import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { localeFor, locales, translate, type Message } from '../src/i18n'
import messages from '../src/locales/zh-CN'
import { Git } from '../src/git/cli'
import { Operations } from '../src/git/operations'
import { response } from '../src/protocol'
import { parse } from '../src/query'
import { relative, calendar } from '../src/time'

test('VS Code language tags resolve to a supported locale, including regional fallbacks', () => {
  for (const tag of ['zh', 'zh-CN', 'zh_Hans', 'ZH-TW', 'zh-Hant-HK']) assert.equal(localeFor(tag), 'zh-CN')
  for (const tag of ['en', 'en-GB', 'fr', 'ja', 'zhfoo', '', 'en-US-x-zh']) assert.equal(localeFor(tag), 'en')
  const init = { type: 'init', repos: [] }
  for (const locale of locales) assert.ok(response.safeParse({ ...init, locale }).success)
  assert.ok(!response.safeParse({ ...init, locale: 'unknown' }).success)
})

test('VS Code contribution labels and all translated messages are present with matching placeholders', () => {
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>
  const base = read('package.nls.json')
  const zh = read('package.nls.zh.json')
  const used = [...readFileSync('package.json', 'utf8').matchAll(/"%([\w.]+)%"/g)].map((m) => m[1])
  assert.deepEqual(Object.keys(base).sort(), [...new Set(used)].sort())
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(base).sort())
  for (const id of used) assert.ok(base[id].trim() && zh[id].trim(), id)
  const tokens = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort()
  for (const key of Object.keys(messages) as Message[]) {
    assert.equal(translate('en', key), key)
    for (const locale of locales) {
      const value = translate(locale, key)
      assert.ok(value.trim(), key)
      assert.deepEqual(tokens(value), tokens(key), key)
    }
  }
})

test('each locale has a native walkthrough with the same commands and local images', () => {
  const { walkthroughs } = JSON.parse(readFileSync('package.json', 'utf8')).contributes
  assert.equal(walkthroughs.length, locales.length)
  for (const locale of locales) {
    const walk = walkthroughs.find((w: { id: string }) => w.id === 'welcome-' + locale)
    assert.equal(walk.when, 'gitStave.welcomeLocale == ' + locale)
    const [folder, graph] = walk.steps
    assert.match(folder.description, /\]\(command:workbench\.action\.files\.openFolder\)$/)
    assert.match(graph.description, /\]\(command:gitStave\.open\)$/)
    for (const step of walk.steps) {
      assert.ok(step.title && step.description && step.media.altText)
      assert.match(readFileSync(step.media.image, 'utf8'), /^<svg/)
    }
  }
})

test('format parameters are inserted literally and Git syntax is independent of the UI language', () => {
  const path = '项目/$&-{0}/repo'
  assert.equal(
    translate('zh-CN', 'Apply {0} to {1} ({2})?', 'Squash', path, '676f18fd'),
    '要在 ' + path + '（676f18fd）上执行 Squash 吗？'
  )
  assert.equal(translate('en', '{0} preview', 'Squash'), 'Squash preview')
  assert.equal(translate('zh-CN', '{0} results', 0), '0 条结果')
  const query = 'author:"Alex Li" path:目录/ redis -is:merge'
  assert.deepEqual(parse(query, 'en'), parse(query, 'zh-CN'))
  assert.throws(() => parse('after:2025-13-00', 'zh-CN'), /无效的搜索条件/)
  assert.throws(() => parse('after:2025-13-00', 'en'), /Check field/)
  const now = new Date(2026, 3, 10, 12).getTime()
  const stamp = new Date(now).toISOString()
  assert.equal(relative(stamp, 'zh-CN', now), '刚刚')
  assert.equal(relative(stamp, 'en', now), 'just now')
  assert.equal(calendar(stamp, 'zh-CN'), '4月10日')
  assert.equal(calendar(stamp, 'en'), 'Apr 10')
  assert.match(relative(stamp, 'zh-CN', now + 60000), /1分钟前/)
  assert.equal(calendar('unknown', 'en'), 'unknown')
})

test('Git errors and preview expiry follow the repository locale', async () => {
  const git = new Git(process.cwd(), 'git', 'zh-CN')
  assert.equal(git.t('Backup: {0}', 'refs/a'), '备份：refs/a')
  const op = new Operations(git, { read: () => [], write: async () => {} })
  await assert.rejects(op.execute('stale', 'Example'), /预览已失效/)
  await assert.rejects(git.run(['--version'], { max: 1 }), /内容过大/)
})
