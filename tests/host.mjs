import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { chromium } from 'playwright-core'
import { setTimeout as sleep } from 'node:timers/promises'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
const win = process.platform === 'win32'
const exe =
  process.env.VSCODE_EXECUTABLE ??
  (win
    ? resolve(
        dirname(execFileSync('where.exe', ['code.cmd'], { encoding: 'utf8' }).trim().split('\r\n')[0]),
        '../Code.exe'
      )
    : 'code')
const dir = mkdtempSync(join(tmpdir(), 'gitflow-host-')),
  workspace = join(dir, 'work'),
  profile = join(dir, 'profile'),
  extensions = join(dir, 'extensions')
const sample = Number(process.argv.find((s) => s.startsWith('--memory='))?.split('=')[1] ?? 0)
const performWrite = process.argv.includes('--write')
const installed = performWrite || process.argv.includes('--installed')
const screen = resolve('artifacts/screenshots')
mkdirSync(screen, { recursive: true })
mkdirSync(join(workspace, 'src'), { recursive: true })
mkdirSync(join(profile, 'User'), { recursive: true })
writeFileSync(
  join(profile, 'User', 'settings.json'),
  JSON.stringify({
    'telemetry.telemetryLevel': 'off',
    'git.autofetch': false,
    'workbench.startupEditor': 'none',
    'window.dialogStyle': 'custom',
    'update.mode': 'none',
    'workbench.colorTheme': 'Default Dark Modern',
    'workbench.sideBar.location': 'left',
    'extensions.ignoreRecommendations': true,
    'window.zoomLevel': -1,
    'extensions.autoUpdate': false,
    'extensions.autoCheckUpdates': false,
  })
)
const git = (...args) =>
  execFileSync('git', args, { cwd: workspace, windowsHide: true, encoding: 'utf8' }).trim()
git('init', '-qb', 'main')
git('config', 'user.name', 'Alex Li')
git('config', 'user.email', 'alex@example.org')
git('config', 'commit.gpgsign', 'false')
git('config', 'core.autocrlf', 'false')
git('config', 'core.hooksPath', '.git/hooks')
if (sample) {
  const records = []
  for (let n = 1; n <= sample - 7; n++) {
    const title = 'Update worker ' + n
    records.push(
      'commit refs/heads/main\ncommitter Alex Li <alex@example.org> ' +
        (1750000000 + n) +
        ' +0000\ndata ' +
        title.length +
        '\n' +
        title +
        '\nM 100644 inline src/worker.ts\ndata ' +
        String(n).length +
        '\n' +
        n +
        '\n\n'
    )
  }
  execFileSync('git', ['fast-import', '--quiet'], {
    cwd: workspace,
    input: records.join(''),
    windowsHide: true,
  })
  git('restore', '--source=HEAD', '--staged', '--worktree', '--', '.')
}
const file = join(workspace, 'src', 'demo.ts')
const add = (title, content) => {
  writeFileSync(file, content)
  git('add', 'src/demo.ts')
  git('commit', '-qm', title)
}
add('feat: add Redis deadline', 'export const timeout = 5000\n')
const initial = git('rev-parse', 'HEAD')
for (let i = 1; i <= 6; i++)
  add(
    'feat: update worker batch size to ' + i,
    'export const timeout = 5000\nexport const batch = ' + i + '\n'
  )
const server = createServer()
await new Promise((res) => server.listen(0, '127.0.0.1', res))
const port = server.address().port
await new Promise((res) => server.close(res))
const base = ['--user-data-dir=' + profile, '--extensions-dir=' + extensions]
if (installed) {
  const cliArgs = [...base, '--install-extension', resolve('gitflow.vsix')]
  if (win) {
    const script = readFileSync(join(dirname(exe), 'bin', 'code.cmd'), 'utf8')
    const location = script.match(/%~dp0\.\.\\([^"]+cli\.js)/i)?.[1]
    if (!location) throw Error('VS Code CLI not found')
    cliArgs.unshift(resolve(dirname(exe), location))
  }
  execFileSync(exe, cliArgs, {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
    windowsHide: true,
    timeout: 90000,
  })
  mkdirSync(join(dir, 'harness'))
  const harness = {
    name: 'gitflow-harness',
    publisher: 'local',
    version: '0.0.1',
    engines: { vscode: '^1.96.0' },
  }
  // VS Code test mode refuses all modal dialogs. Use a normal Development Host with
  // a test driver in its own isolated directory for writes through the installed VSIX.
  if (performWrite) {
    Object.assign(harness, { main: './driver.cjs', activationEvents: ['onStartupFinished'] })
    const driver =
      readFileSync(resolve('tests/host.cjs'), 'utf8') +
      "\nexports.activate=()=>{setTimeout(()=>exports.run().finally(()=>setTimeout(()=>v.commands.executeCommand('workbench.action.quit'),500)),400)}\n"
    writeFileSync(join(dir, 'harness', 'driver.cjs'), driver)
  }
  writeFileSync(join(dir, 'harness', 'package.json'), JSON.stringify(harness))
}
const args = [
  ...base,
  '--disable-workspace-trust',
  '--disable-updates',
  '--skip-welcome',
  '--skip-release-notes',
  '--disable-telemetry',
  '--disable-gpu',
  '--remote-debugging-port=' + port,
  '--extensionDevelopmentPath=' + (installed ? join(dir, 'harness') : process.cwd()),
  ...(performWrite ? [] : ['--extensionTestsPath=' + resolve('tests/host.cjs')]),
  workspace,
]
const child = spawn(exe, args, {
  windowsHide: true,
  env: { ...process.env, GITFLOW_TEST_DIR: dir, GITFLOW_MEMORY: String(sample) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
child.stdout.on('data', (s) => {
  if (/error|starting|fatal/i.test(s)) console.log(String(s).slice(0, 600))
})
child.stderr.on('data', (s) => console.log(String(s).slice(0, 600)))
child.once('exit', (code) => console.log('Code exited', code))
const read = (name) => readFileSync(join(dir, name), 'utf8')
const wait = async (check, limit = 500) => {
  for (let i = 0; i < limit; i++) {
    if (child.exitCode !== null && !existsSync(join(dir, 'pass')))
      throw Error('Code exited ' + child.exitCode)
    if (existsSync(join(dir, 'failed'))) throw Error(read('failed'))
    const value = await check()
    if (value) return value
    await sleep(125)
  }
  throw Error('Timed out: ' + check)
}
let browser
try {
  await wait(() =>
    fetch('http://127.0.0.1:' + port + '/json/version')
      .then((r) => r.ok)
      .catch(() => false)
  )
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  const pages = () => browser.contexts().flatMap((c) => c.pages())
  const page = await wait(() => pages().find((p) => p.url().includes('workbench')))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('Renderer', m.text().slice(0, 500))
  })
  page.on('pageerror', (e) => console.error(e.message))
  await wait(() => existsSync(join(dir, 'ready')))
  console.log('Extension host', read('ready'))
  const frames = () => pages().flatMap((p) => p.frames())
  const f = await wait(async () => {
    for (const f of frames())
      if (
        await f
          .locator('.commit')
          .count()
          .catch(() => 0)
      )
        return f
  }, 180)
  await f.locator('.line.plus').first().waitFor({ timeout: 8000 })
  assert.ok((await f.locator('.commit.selected').getAttribute('aria-label')).includes(initial))
  await f.locator('.target-line').waitFor({ timeout: 5000 })
  await sleep(400)
  await page.screenshot({ path: join(screen, installed ? 'installed.png' : 'host.png') })
  writeFileSync(join(dir, 'next'), '')
  await wait(() => existsSync(join(dir, 'history')))
  await f.locator('.chip').waitFor({ timeout: 8000 })
  assert.match(await f.locator('.chip').innerText(), /src\/demo.ts/)
  await f.locator('#row3').click({ modifiers: ['Shift'] })
  await f.locator('.multi').getByText('Squash').click()
  await f.locator('dialog textarea').waitFor({ timeout: 15000 })
  await page.screenshot({ path: join(screen, 'host-preview.png') })
  if (performWrite) {
    const before = git('rev-parse', 'HEAD')
    const tree = git('rev-parse', 'HEAD^{tree}')
    const earlier = git('rev-parse', 'HEAD~4')
    await f.locator('dialog textarea').fill('feat: tune worker batch size')
    await f.locator('dialog .primary').click()
    const confirm = page.locator('.monaco-dialog-box .monaco-button').filter({ hasText: 'Proceed' })
    await confirm.click({ timeout: 8000 })
    await f.locator('dialog').waitFor({ state: 'hidden', timeout: 30000 })
    assert.equal(git('log', '-1', '--format=%s'), 'feat: tune worker batch size')
    assert.equal(git('rev-parse', 'HEAD~'), earlier)
    assert.equal(git('rev-parse', 'HEAD^{tree}'), tree)
    assert.equal(git('for-each-ref', '--format=%(objectname)', 'refs/gitflow/backups'), before)
    await f
      .locator('.commit.selected .msg')
      .filter({ hasText: 'feat: tune worker batch size' })
      .waitFor({ timeout: 8000 })
    await sleep(400)
    await page.screenshot({ path: join(screen, 'host-squashed.png') })
    await f.locator('.toolbar [title="More actions"]').click()
    await f.locator('.popup').getByText('Recovery & backups').click()
    const picks = page.locator('.quick-input-widget .monaco-list-row:visible')
    await picks.filter({ hasText: 'squash' }).first().click({ timeout: 8000 })
    await picks.filter({ hasText: 'Restore original HEAD' }).first().click({ timeout: 8000 })
    await page
      .locator('.monaco-dialog-box .monaco-button')
      .filter({ hasText: 'Restore original HEAD' })
      .click({ timeout: 8000 })
    await wait(() => git('rev-parse', 'HEAD') === before, 80)
    assert.equal(git('status', '--porcelain'), '')
    console.log('Confirmed squash and restored backup in the isolated host')
  }
  writeFileSync(join(dir, 'done'), '')
  if (sample) {
    const visibleMs = []
    for (let i = 0; i < 10; i++) {
      await wait(() => existsSync(join(dir, 'opening' + i)))
      const frame = await wait(async () => {
        for (const frame of frames())
          if (
            await frame
              .locator('.commit.selected')
              .count()
              .catch(() => 0)
          )
            return frame
      })
      visibleMs.push(Date.now() - Number(read('opening' + i)))
      await frame.locator('.viewer .line').first().waitFor({ timeout: 10000 })
      writeFileSync(join(dir, 'view' + i), '')
    }
    await wait(() => existsSync(join(dir, 'heap')))
    const output = { sample, visibleMs, heap: JSON.parse(read('heap')) }
    console.log(JSON.stringify(output))
    writeFileSync(resolve('artifacts/host-' + sample + '.json'), JSON.stringify(output, null, 2))
  }
  await wait(() => existsSync(join(dir, 'pass')))
  console.log('Host commands, blame target, path history and squash preview passed')
} catch (e) {
  console.error(e, dir)
  for (const p of browser?.contexts().flatMap((c) => c.pages()) ?? []) {
    for (const frame of p.frames())
      console.error(
        (
          await frame
            .locator('dialog, .monaco-dialog-box')
            .allTextContents()
            .catch(() => [])
        )
          .join(' ')
          .slice(-500)
      )
  }
  for (const p of browser?.contexts().flatMap((c) => c.pages()) ?? []) {
    console.error(
      p.url(),
      p.frames().map((f) => f.url().slice(0, 90))
    )
    if (p.url().includes('workbench'))
      await p.screenshot({ path: join(screen, 'host-debug.png') }).catch(() => {})
  }
  process.exitCode = 1
} finally {
  writeFileSync(join(dir, 'next'), '')
  writeFileSync(join(dir, 'done'), '')
  await browser?.close().catch(() => {})
  for (let i = 0; i < 80 && child.exitCode === null; i++) await sleep(100)
  if (child.exitCode === null) child.kill()
  if (!process.exitCode) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
