import { Fixture } from './repo'
import test, { type TestContext } from 'node:test'
import { Operations, type Backup } from '../src/git/operations'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
async function run(t: TestContext, format: string, crlf: string) {
  const g = new Fixture(await mkdtemp(join(tmpdir(), 'git-stave-matrix-')))
  try {
    try {
      await g.exec('init', '-q', '-b', '主线', '--object-format=' + format)
    } catch (error) {
      if (format === 'sha256' && /unsupported|unknown option|unknown hash/i.test(String(error))) {
        t.skip('Git build lacks SHA-256')
        return
      }
      throw error
    }
    for (const [k, v] of Object.entries({
      'user.name': '测 试',
      'user.email': 'git-stave@example.org',
      'core.hooksPath': '.git/hooks',
      'commit.gpgsign': 'false',
      'core.autocrlf': crlf,
    }))
      await g.exec('config', k, v)
    const csv = '2026 费用/收入 #1 [orig].csv',
      bin = 'assets/image.bin'
    const ids: string[] = []
    for (let n = 0; n < 6; n++)
      ids.push(
        await g.add('revision ' + n, n % 2 === 0 ? csv : bin, n % 2 === 0 ? 'alpha\nβ\n更新' + n : '\0图' + n)
      )
    const base = ids[5]
    const before = await g.exec('rev-parse', 'HEAD^{tree}')
    const expected = await readFile(join(g.cwd, bin))
    const expectedText = await g.exec('show', 'HEAD:' + csv)
    assert.equal(base.length, format === 'sha256' ? 64 : 40)
    let records: Backup[] = []
    const fresh = () =>
      new Operations(g, {
        read: () => structuredClone(records),
        write: async (next) => {
          records = structuredClone(next)
        },
      })
    const verify = async () => {
      assert.equal(await g.exec('status', '--porcelain'), '')
      assert.equal(await g.exec('rev-parse', 'HEAD^{tree}'), before)
      assert.deepEqual(await readFile(join(g.cwd, bin)), expected)
      assert.equal(await g.exec('show', 'HEAD:' + csv), expectedText)
      assert.equal(await g.exec('rev-parse', 'HEAD'), base)
    }
    const o = fresh(),
      p = await o.preview('squash', [ids[3], ids[1], ids[2]])
    const b = await o.execute(p.token, '整理早期版本')
    assert.equal(await g.exec('rev-parse', 'HEAD^{tree}'), before)
    await fresh().recover(b.ref, 'restore')
    await verify()
    await g.exec('checkout', '-qb', '功能/测试')
    const first = await g.add('later', 'other.txt', 'line A\nline B')
    const second = await g.add('edit', csv, 'new\nUTF-8')
    await g.exec('checkout', '-q', '主线')
    const cp = await o.preview('cherry-pick', [second, first])
    const applied = await o.execute(cp.token, '')
    const rp = await o.preview('revert', [await g.exec('rev-parse', 'HEAD~'), applied.after!])
    const rev = await o.execute(rp.token, '')
    assert.equal(await g.exec('rev-parse', 'HEAD^{tree}'), before)
    await fresh().recover(rev.ref, 'restore')
    await fresh().recover(applied.ref, 'restore')
    await verify()
    await g.exec('fsck', '--full')
  } finally {
    await g.close()
  }
}
for (const format of ['sha256', 'sha1'])
  for (const crlf of ['true', 'false'])
    test(
      format +
        ' autocrlf=' +
        crlf +
        ' preserves mixed text, binary and Unicode through replay and three restores',
      async (t) => run(t, format, crlf)
    )
