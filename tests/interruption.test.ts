import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { Operations, type Backup } from '../src/git/operations'
import { fixture } from './repo'

// Only the disposable worker exits. process.exit bypasses finally blocks like
// an extension host that terminates before workspaceState.update completes.
const worker = `
const { Git } = require('./src/git/cli.ts')
const { Operations } = require('./src/git/operations.ts')
const { FIXTURE_DIR, COMMITS, STOP_PHASE } = process.env
const ops = new Operations(new Git(FIXTURE_DIR), {
  read: () => [],
  write: async records => {
    if(records[0].phase === STOP_PHASE) process.exit(75)
  }
})
ops.preview('squash', COMMITS.split(','))
  .then(p => ops.execute(p.token, 'combined in child'))
  .catch(err => { console.error(err); process.exitCode = 1 })
`

for (const phase of ['pending', 'done']) {
  test(
    'process exits at ' + phase + ' ledger write: Git keeps original tip and blocks a second writer',
    async (t) => {
      const g = await fixture()
      t.after(() => g.close())
      const base = await g.add('base')
      const a = await g.add('a'),
        b = await g.add('b')
      const tree = await g.exec('rev-parse', 'HEAD^{tree}')
      const exit = spawnSync(process.execPath, ['--require', 'tsx/cjs', '--eval', worker], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 90000,
        env: { ...process.env, FIXTURE_DIR: g.cwd, COMMITS: [a, b].join(','), STOP_PHASE: phase },
      })
      assert.equal(exit.status, 75, exit.stderr || exit.error?.message)
      const head = await g.exec('rev-parse', 'HEAD')
      if (phase === 'pending') assert.equal(head, b)
      else {
        assert.notEqual(head, b)
        assert.equal(await g.exec('rev-parse', 'HEAD~'), base)
      }
      const ref = await g.exec('for-each-ref', '--format=%(refname)', 'refs/git-stave/backups')
      assert.match(ref, /^refs\/git-stave\/backups\/\d+-[0-9a-f]{8}$/)
      assert.equal(await g.exec('rev-parse', ref), b)
      assert.equal(await g.exec('rev-parse', 'HEAD^{tree}'), tree)
      assert.equal(await g.exec('status', '--porcelain'), '')
      assert.equal(await readFile(join(g.cwd, '.git', 'git-stave-write.lock'), 'utf8'), String(exit.pid))
      const ops = new Operations(g, { read: (): Backup[] => [], write: async () => {} })
      const plan = await ops.preview('revert', [head])
      await assert.rejects(ops.execute(plan.token, ''), /locked/)
      assert.equal(await g.exec('rev-parse', 'HEAD'), head)
      await g.exec('fsck', '--full')
    }
  )
}
