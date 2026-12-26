import { chromium, type Page } from 'playwright-core'
import { createServer } from 'vite'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
async function run() {
  const server = await createServer({ server: { host: '127.0.0.1', port: 5147 } })
  await server.listen()
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'chrome', headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(30000)
  const errors: string[] = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text())
  })
  const dir = 'artifacts/screenshots'
  await mkdir(dir, { recursive: true })
  const snap = async (name: string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(260)
    await page.screenshot({ path: dir + '/' + name + '.png' })
  }
  const load = async (w: number, h: number, args = '') => {
    await page.setViewportSize({ width: w, height: h })
    await page.goto(server.resolvedUrls!.local[0] + '?' + args)
    await page.waitForSelector(args.includes('error') ? '.empty strong' : '.commit', { timeout: 15000 })
    await page.mouse.move(0, 0)
  }
  try {
    await load(1280, 800)
    const inline = page.locator('.inline-review')
    assert.equal(await inline.count(), 0)
    const checkInline = async (index: number) => {
      await inline.waitFor()
      const row = (await page.locator('#row' + index).boundingBox())!
      const review = (await inline.boundingBox())!
      const next = (await page.locator('#row' + (index + 1)).boundingBox())!
      assert.equal(await inline.count(), 1)
      assert.ok(Math.abs(row.y + row.height - review.y) < 1)
      assert.ok(Math.abs(review.y + review.height - next.y) < 1)
    }
    await page.locator('#row4').click()
    await checkInline(4)
    await page.locator('#row4').click()
    await inline.waitFor({ state: 'detached' })
    await page.locator('#row1').click()
    await page.locator('#row0').click()
    await checkInline(0)
    await page.waitForSelector('.line.plus')
    await snap('dark')
    const authorSeparator = page.getByRole('separator', { name: 'Author width' })
    const before = (await authorSeparator.boundingBox())!.x
    await authorSeparator.focus()
    await page.keyboard.press('ArrowLeft')
    assert.equal((await authorSeparator.boundingBox())!.x, before - 8)
    await page.keyboard.press('ArrowRight')
    assert.equal((await authorSeparator.boundingBox())!.x, before)
    assert.equal(await page.locator('.commit.selected').count(), 1)
    await page.locator('.file').nth(1).click()
    await page.locator('.file').nth(0).click()
    await page.waitForTimeout(200)
    assert.ok(!(await page.locator('.viewer').innerText()).includes('TestClient'))
    const split = page.locator('.split.horizontal')
    const box = await split.boundingBox()
    await page.mouse.move(700, box!.y)
    await page.mouse.down()
    await page.mouse.move(700, box!.y + 42, { steps: 6 })
    await page.mouse.up()
    assert.ok((await split.boundingBox())!.y > box!.y + 30)
    await split.dblclick({ force: true })
    await page.locator('.scroll').focus()
    await page.keyboard.press('ArrowDown')
    await snap('focus')
    await checkInline(1)
    await page.locator('.scroll').evaluate((el) => (el.scrollTop = 700))
    await page.waitForTimeout(120)
    assert.ok((await inline.boundingBox())!.y < 0)
    await page.keyboard.press('Escape')
    await inline.waitFor({ state: 'detached' })
    await page.locator('.scroll').evaluate((el) => (el.scrollTop = 28 * 288))
    await page.waitForFunction(() => document.querySelectorAll('.commit').length > 20)
    await page.locator('#row302').waitFor()
    await page.locator('.scroll').evaluate((el) => (el.scrollTop = 28 * 295))
    await snap('page')
    assert.ok(await page.locator('#row302').count())
    await page.locator('#row300').click({ button: 'right' })
    await inside(page)
    await page.keyboard.press('Escape')
    await page.locator('.toolbar [title="Refresh"]').click()
    await page.waitForTimeout(320)
    assert.equal(await page.locator('.scroll').evaluate((el) => el.scrollTop), 28 * 295)
    await load(1600, 900)
    await page.locator('.toolbar [title="Branch navigator"]').click()
    await page.locator('#row4').click()
    await checkInline(4)
    await snap('wide')
    await page.locator('.mode').click()
    const find = page.locator('.search input')
    await find.fill('Redis')
    await find.press('Enter')
    await page.waitForSelector('.match')
    await page.locator('[title="Next match"]').click()
    await page.waitForSelector('.match.selected')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.conditions', { state: 'hidden' })
    await load(1440, 900, 'theme=light')
    const input = page.locator('.search input')
    await input.fill('author:"Alex Li" path:internal/diagnosis/ redis -is:merge')
    await input.press('Enter')
    await page.waitForSelector('.chip')
    await snap('light')
    assert.ok((await page.locator('.commit .msg').allInnerTexts()).every((s) => s.includes('Redis')))
    await page.locator('.scroll').evaluate((el) => (el.scrollTop = 330))
    const row = page.locator('#row15')
    await row.hover()
    await row.locator('.row-tools button').first().click()
    await page.waitForSelector('.back')
    await page.locator('.back').click()
    await page.waitForTimeout(150)
    assert.equal(await page.locator('.scroll').evaluate((el) => el.scrollTop), 330)
    await page.locator('.toolbar .scope').click()
    await page.locator('.popup').getByText('Current branch', { exact: false }).first().click()
    await page.waitForTimeout(150)
    await page.locator('#row0').hover()
    await page.locator('#row0 .row-tools button').first().click()
    await page.waitForSelector('.back')
    await page.keyboard.press('Escape')
    assert.equal((await page.locator('.toolbar .scope').innerText()).trim(), 'Current branch')
    await input.fill('author:"')
    await input.press('Enter')
    await page.waitForSelector('.syntax')
    assert.ok(await page.locator('.commit').count())
    await input.fill('missing-word')
    await input.press('Enter')
    await page.waitForSelector('.empty strong')
    await snap('empty')
    for (const [lang, expected, search, problem, preview] of [
      ['zh-TW', 'zh-CN', '搜索历史', '无效的搜索条件', 'Squash 预览'],
      ['ja', 'en', 'Search history', 'Check field', 'Squash preview'],
    ]) {
      await load(940, 620, 'lang=' + lang)
      assert.equal(await page.locator('html').getAttribute('lang'), expected)
      assert.equal(await input.getAttribute('aria-label'), search)
      await input.fill('before:2025-13-54')
      await input.press('Enter')
      assert.ok((await page.locator('.syntax').innerText()).includes(problem))
      await input.fill('')
      await input.press('Enter')
      await page.locator('#row3').click({ modifiers: ['Shift'] })
      await page.locator('.multi').getByText('Squash').click()
      assert.equal((await page.locator('.modal-head strong').innerText()).trim(), preview)
      await page.waitForSelector('dialog textarea')
      assert.ok(!(await page.locator('dialog').innerText()).includes('{0}'))
    }
    await load(900, 650, 'lang=zh')
    await page.locator('#row3').click({ modifiers: ['Shift'] })
    await page.waitForSelector('.multi button:not([disabled])')
    await snap('range')
    await page.locator('.multi').getByText('Squash').click()
    await page.waitForSelector('dialog textarea')
    await snap('squash')
    await load(1120, 420)
    // Inspecting a single commit in a short window must still show its real change summary.
    await page.locator('.toolbar [title="More actions"]').click()
    await page.locator('.popup').getByText('Revert').click()
    const dialog = page.getByRole('dialog')
    await dialog.locator('.plan-target').waitFor()
    assert.match(await dialog.locator('.plan-files').innerText(), /6 files/)
    assert.match(await dialog.locator('.plan-row').innerText(), /respect Redis timeout/)
    await dialog.locator('summary').click()
    assert.match(await dialog.locator('.plan-files').innerText(), /internal\/diagnosis\/redis.go/)
    await snap('review-short')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await load(940, 640, 'long=1&lang=zh')
    await page.locator('#row12').click({ modifiers: ['Shift'] })
    await page.locator('.multi').getByText('Squash').click()
    await dialog.locator('textarea').waitFor()
    assert.equal(await dialog.locator('.plan-row').count(), 13)
    await dialog.locator('.replay summary').click()
    assert.match(await dialog.locator('.replay').innerText(), /32/)
    await dialog.locator('textarea').fill('  ')
    assert.ok(await dialog.locator('.primary').isDisabled())
    await dialog.locator('textarea').fill('x'.repeat(100001))
    assert.ok(await dialog.locator('.primary').isDisabled())
    await dialog.locator('textarea').fill('整理重试逻辑')
    assert.ok(await dialog.locator('.primary').isEnabled())
    for (const [w, h] of [
      [980, 640],
      [600, 380],
      [360, 490],
      [320, 270],
    ]) {
      await page.setViewportSize({ width: w, height: h })
      await page.waitForTimeout(160)
      const visible = await dialog.evaluate((el) => {
        const body = el.querySelector<HTMLElement>('.modal-content')!
        body.scrollTop = 0
        const buttons = [...el.querySelectorAll('.actions button,.risk')].map((b) =>
          b.getBoundingClientRect()
        )
        return (
          body.scrollWidth <= body.clientWidth + 1 &&
          buttons.every((b) => b.top > 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth)
        )
      })
      assert.ok(visible, 'confirm/cancel and long branch names fit at ' + w)
      if (w === 360) await snap('review-narrow')
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.multi button[aria-haspopup]').click()
    await inside(page)
    await page.keyboard.press('Escape')
    await load(600, 720, 'lang=zh&theme=high-contrast')
    await snap('contrast')
    await page.locator('#row0').click()
    await page.waitForSelector('.viewer')
    await snap('narrow')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.commit')
    await page.locator('.toolbar [title="筛选条件"]').click()
    await inside(page)
    await snap('filters')
    // File navigation, renames, graph collapse, selection shortcuts and editable filters.
    await load(1280, 800)
    const action = (title: string) => page.locator('[title="' + title + '"]').first()
    await page.locator('#row0').click()
    await action('Next file').click()
    await page.waitForSelector('.line.plus')
    assert.match(await page.locator('.file.active').innerText(), /redis_test/)
    await action('Previous file').click()
    await action('Ignore whitespace').click()
    assert.ok(await page.locator('button.on[title="Ignore whitespace"]').count())
    await action('Group by folder').click()
    await page.waitForSelector('.folder')
    await page.locator('.file.R, .file:has(.status.R)').first().click()
    assert.match(await page.locator('.diff-pane .subhead span.fill').innerText(), /client.go.*→.*pool.go/)
    await action('Full commit messages').click()
    await page.locator('dialog pre').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#row7').click()
    await page.locator('.summary select').selectOption('1')
    assert.equal(await page.locator('.summary select').inputValue(), '1')
    await page.locator('#row7 .fold').click()
    await page.locator('#row7 [title="Expand merge"]').click()
    await page.locator('#row7 [title="Fold merge"]').waitFor()
    await page.locator('#row1').click()
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+ArrowDown')
    assert.equal(await page.locator('.commit.selected').count(), 3)
    await page.locator('#row2').click({ modifiers: ['Control'] })
    assert.deepEqual(await page.locator('.commit.selected').evaluateAll((nodes) => nodes.map((n) => n.id)), [
      'row1',
      'row3',
    ])
    for (const title of ['Cherry-pick', 'Revert']) {
      await page.locator('.multi').getByText(title).click()
      await page.locator('dialog .actions .primary').waitFor()
      await page.keyboard.press('Escape')
    }
    assert.equal(await page.locator('.head .split:visible').count(), 0)
    await page.locator('#row0').click()
    await action('Layout').click()
    await page.getByText('24 px').click()
    await page.getByLabel('First parent only').check()
    await page.locator('.popup.layout').getByText('Author', { exact: true }).click()
    await page.keyboard.press('Escape')
    assert.equal((await page.locator('#row1').boundingBox())!.height, 24)
    assert.equal(await page.locator('.commit .author').count(), 0)
    await page.keyboard.press('Control+f')
    assert.equal(await input.evaluate((el) => el === document.activeElement), true)
    await action('Filters').click()
    await page.locator('.popup.filter input[list=people]').fill('Alex Li')
    await page.locator('.popup.filter input[placeholder="src/"]').fill('internal/diagnosis/')
    await page.getByLabel('Exclude merges').check()
    await page.getByText('Apply filters').click()
    await page.locator('.chip').first().waitFor()
    assert.equal(await input.inputValue(), 'author:"Alex Li" path:internal/diagnosis/ -is:merge')
    await page.locator('.chip').first().click()
    assert.ok(!(await input.inputValue()).includes('Alex Li'))
    await page.keyboard.press('Escape')
    await load(1050, 490)
    assert.equal(await page.locator('.inspector').count(), 0)
    await page.locator('#row2').click()
    await checkInline(2)
    await page.keyboard.press('Enter')
    await inline.waitFor({ state: 'detached' })
    await page.keyboard.press('Enter')
    await page.locator('.inspector .line.plus').first().waitFor()
    await load(600, 720)
    await page.locator('#row0').click()
    await page.locator('.viewer').waitFor()
    await input.fill('definitely-absent')
    await input.press('Enter')
    await page.locator('.empty strong').waitFor({ timeout: 2500 })
    for (const w of [320, 600, 848, 1250]) {
      await load(w, 640)
      assert.ok(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await page.locator('.facet.authorFilter').click()
      await inside(page)
      await page.locator('.suggestions button').filter({ hasText: 'Alex Li' }).click()
      await page.locator('.chip').filter({ hasText: 'Alex Li' }).waitFor()
      await page.locator('.facet.dateFilter').click()
      await inside(page)
      await page.locator('input[name=from]').fill('2025-02-01')
      await page.locator('input[name=until]').fill('2025-01-01')
      assert.ok(await page.locator('.field-actions .primary').isDisabled())
      await page.getByText('Last 7 days').click()
      await page.locator('.chip').filter({ hasText: 'after:' }).waitFor()
      await page.locator('.facet.pathFilter').click()
      await inside(page)
      const path = page.locator('input[name=path]')
      await path.fill('../outside')
      await path.press('Enter')
      await page.locator('.field-form [role=alert]').waitFor()
      await path.fill('src/中文 文件/')
      await path.press('Enter')
      await page.locator('.chip').filter({ hasText: '中文 文件' }).waitFor()
      await input.fill('redis')
      await input.press('Enter')
      await page.locator('.chip').filter({ hasText: 'redis' }).waitFor()
      assert.equal(await input.inputValue(), 'redis')
      assert.equal(await page.locator('.chip').count(), 5)
      await page.locator('.facet.dateFilter').click()
      await page.getByText('Reset', { exact: true }).click()
      await page.locator('.chip').filter({ hasText: 'after:' }).waitFor({ state: 'detached' })
      assert.equal(await page.locator('.chip').count(), 3)
      await page.locator('.conditions .link').click()
      await page.locator('.conditions').waitFor({ state: 'detached' })
      assert.equal(await input.inputValue(), '')
    }
    await load(1024, 650, 'race=1')
    const whileRefreshing = async (index: number, expanded: boolean) => {
      // Keep both actions in one task to guarantee that the Git response comes later.
      await page.evaluate((i) => {
        document.querySelector<HTMLButtonElement>('.toolbar [title="Refresh"]')!.click()
        document.querySelector<HTMLElement>('#row' + i)!.click()
      }, index)
      await page.waitForTimeout(420)
      assert.equal(await inline.count(), Number(expanded))
      if (expanded) await checkInline(index)
    }
    await whileRefreshing(0, true)
    await whileRefreshing(0, false)
    await whileRefreshing(2, true)
    await whileRefreshing(3, true)
    await input.fill('redis')
    await input.press('Enter')
    await page.locator('.chip').filter({ hasText: 'redis' }).waitFor()
    await whileRefreshing(1, true)
    await whileRefreshing(1, false)
    await action('Refresh').click()
    await input.fill('worker')
    await input.press('Enter')
    await page.locator('.chip').filter({ hasText: 'worker' }).waitFor()
    await page.waitForTimeout(350)
    assert.ok((await page.locator('.commit .msg').allInnerTexts()).every((t) => t.includes('worker')))
    await load(950, 590, 'error=1')
    await snap('error')
    const retina = await browser.newPage({
      deviceScaleFactor: 2,
      viewport: { width: 1100, height: 700 },
      reducedMotion: 'reduce',
    })
    retina.on('pageerror', (e) => errors.push(e.message))
    await retina.goto(server.resolvedUrls!.local[0])
    await retina.locator('#row4').click()
    await retina.waitForSelector('.line.plus')
    const aligned = async () =>
      retina.evaluate(() => {
        const el = document.querySelector<HTMLCanvasElement>('.stage canvas')!
        const bounds = el.getBoundingClientRect()
        const ctx = el.getContext('2d')!
        const rows = [...document.querySelectorAll('.commit')]
          .map((row) => row.getBoundingClientRect())
          .filter((r) => r.top >= bounds.top && r.bottom <= bounds.bottom)
        if (
          el.width !== Math.ceil(bounds.width * devicePixelRatio) ||
          el.height !== Math.ceil(bounds.height * devicePixelRatio) ||
          rows.length < 3
        )
          return false
        return rows.every((r) => {
          const y = Math.floor((r.top + r.height / 2 - bounds.top) * devicePixelRatio)
          const line = ctx.getImageData(0, y, el.width, 1).data
          let longest = 0,
            len = 0
          for (let i = 3; i < line.length; i += 4) {
            len = line[i] > 90 ? len + 1 : 0
            longest = Math.max(longest, len)
          }
          return longest >= 5 * devicePixelRatio
        })
      })
    assert.ok(await aligned(), 'high-DPI graph aligns above and below opened details')
    for (const n of [28, 24, 32]) {
      await retina.locator('.toolbar [title="Layout"]').click()
      await retina.getByText(n + ' px').click()
      await retina.keyboard.press('Escape')
      await retina.locator('.scroll').evaluate((el) => (el.scrollTop = 8150))
      await retina.waitForTimeout(250)
      assert.ok(await aligned(), 'high-DPI graph alignment at ' + n + 'px')
    }
    await retina.close()
    assert.deepEqual(errors, [])
    console.log('Browser assertions passed')
  } finally {
    await browser.close()
    await server.close()
  }
}
async function inside(page: Page) {
  const box = await page.locator('.popup').boundingBox()
  assert.ok(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= page.viewportSize()!.width &&
      box.y + box.height <= page.viewportSize()!.height
  )
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
