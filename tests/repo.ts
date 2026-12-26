import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { Git } from '../src/git/cli'

export class Fixture extends Git {
  async exec(...args: string[]) {
    return this.line(args, {
      write: true,
      env: { GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    })
  }
  async file(path: string, data: string) {
    await mkdir(dirname(join(this.cwd, path)), { recursive: true })
    await writeFile(join(this.cwd, path), data)
  }
  async add(title: string, path = 'item', content = title) {
    await this.file(path, content + '\n')
    await this.exec('add', '--', path)
    await this.exec('commit', '-qm', title)
    return this.exec('rev-parse', 'HEAD')
  }
  async generate(count: number) {
    const lines = []
    for (let n = 1; n <= count; n++) {
      const title =
        (n === count - 4999 ? 'unique-5000 ' : n % 10 === 0 ? 'redis ' : '') + 'Update worker ' + n
      lines.push(
        'commit refs/heads/main\ncommitter Alex Li <alex@example.org> ' +
          (1750000000 + n) +
          ' +0000\ndata ' +
          title.length +
          '\n' +
          title +
          '\nM 100644 inline src/main.ts\ndata ' +
          String(n).length +
          '\n' +
          n +
          '\n\n'
      )
    }
    await this.run(['fast-import', '--quiet'], { input: lines.join(''), write: true })
  }
  async close() {
    await rm(this.cwd, { force: true, recursive: true, maxRetries: 4 })
  }
}
export async function fixture() {
  const g = new Fixture(await mkdtemp(join(tmpdir(), 'git-stave-')))
  await g.exec('init', '-q', '-b', 'main')
  for (const [name, value] of Object.entries({
    'user.email': 'alex@example.org',
    'user.name': 'Alex Li',
    'commit.gpgSign': 'false',
    'core.autocrlf': 'false',
    'core.hooksPath': '.git/hooks',
  }))
    await g.exec('config', name, value)
  return g
}
