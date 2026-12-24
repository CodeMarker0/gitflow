import test from 'node:test'
import assert from 'node:assert/strict'
import { Operations, type Backup } from '../src/git/operations'
import { fixture } from './repo'
import { chmod } from 'node:fs/promises'
import { join } from 'node:path'

async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const g = await fixture()
  t.after(() => g.close())
  let state: Backup[] = []
  const ledger = {
    read: () => structuredClone(state),
    write: async (b: Backup[]) => {
      state = structuredClone(b)
    },
  }
  const ops = new Operations(g, ledger)
  const root = await g.add('base')
  return { g, ops, root, restart: () => new Operations(g, ledger) }
}
test('reject merges, unrelated ranges, in-progress markers, concurrent writers and ignored collisions', async (t) => {
  const { g, ops, root } = await setup(t)
  const a = await g.add('a')
  const b = await g.add('b')
  await g.exec('checkout', '-qb', 'side', root)
  const s1 = await g.add('s1', 'generated/out.txt')
  const s2 = await g.add('s2', 'second')
  await g.exec('checkout', '-q', 'main')
  await assert.rejects(ops.preview('squash', [s1, s2]))
  await g.file('.git/info/exclude', 'generated/\n')
  await g.file('generated/out.txt', 'local')
  await assert.rejects(ops.preview('cherry-pick', [s1]), /ignored/)
  const plan = await ops.preview('squash', [a, b])
  await g.file('.git/gitflow-write.lock', 'active')
  await assert.rejects(ops.execute(plan.token, 'no'), /locked/)
  const { unlink } = await import('node:fs/promises')
  await unlink(join(g.cwd, '.git', 'gitflow-write.lock'))
  await g.file('.git/MERGE_HEAD', s2 + '\n')
  await assert.rejects(ops.preview('squash', [a, b]), /operation/)
  await unlink(join(g.cwd, '.git', 'MERGE_HEAD'))
  await unlink(join(g.cwd, 'generated', 'out.txt'))
  await g.exec('merge', '-qm', 'integrate', 'side')
  await assert.rejects(ops.preview('squash', [a, b]), /first-parent/)
  await assert.rejects(ops.preview('revert', [await g.exec('rev-parse', 'HEAD')]), /mainline/)
})
test('conflict in the middle of a sequencer can be aborted after restart', async (t) => {
  const { g, ops, restart } = await setup(t)
  await g.exec('checkout', '-qb', 'side')
  const a = await g.add('a', 'first'),
    b = await g.add('b'),
    c = await g.add('c', 'third')
  await g.exec('checkout', '-q', 'main')
  const before = await g.add('ours')
  const plan = await ops.preview('cherry-pick', [b, c, a])
  await assert.rejects(ops.execute(plan.token, ''))
  const fresh = restart()
  assert.equal(await fresh.pending(fresh.ledger.read()[0]), true)
  await fresh.recover(plan.backup, 'abort')
  assert.equal(await g.exec('rev-parse', 'HEAD'), before)
})
test('squash four of six, replay two, verify trees, restore after restart and reject dirty restore', async (t) => {
  const { g, ops, restart, root } = await setup(t)
  const ids = []
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) ids.push(await g.add(n))
  const before = await g.exec('rev-parse', 'HEAD^{tree}')
  const plan = await ops.preview('squash', ids.slice(0, 4).reverse())
  assert.deepEqual(plan.replay, ids.slice(4))
  const b = await ops.execute(plan.token, 'combined')
  assert.equal(await g.exec('rev-parse', 'HEAD^{tree}'), before)
  assert.equal(await g.exec('rev-parse', 'HEAD~3'), root)
  assert.equal(await g.exec('log', '--format=%s', '-3'), 'f\ne\ncombined')
  assert.equal(await g.exec('rev-parse', b.ref), ids[5])
  await g.file('item', 'local work')
  await assert.rejects(restart().recover(b.ref, 'restore'))
  await g.file('item', 'f\n')
  await restart().recover(b.ref, 'restore')
  assert.equal(await g.exec('rev-parse', 'HEAD'), ids[5])
  assert.equal(await g.exec('status', '--porcelain'), '')
})
test('stale HEAD, cancelled preview, untracked, staged, remote without upstream, noncontiguous and published range', async (t) => {
  const { g, ops } = await setup(t)
  const a = await g.add('a'),
    b = await g.add('b')
  const plan = await ops.preview('squash', [a, b])
  assert.equal(await g.exec('for-each-ref', 'refs/gitflow'), '')
  const c = await g.add('c')
  await assert.rejects(ops.execute(plan.token, 'no'))
  await assert.rejects(ops.preview('squash', [a, c]))
  await g.exec('remote', 'add', 'origin', '.')
  await assert.rejects(ops.preview('squash', [a, b]))
  await g.exec('update-ref', 'refs/remotes/origin/main', b)
  await g.exec('branch', '-u', 'origin/main')
  await assert.rejects(ops.preview('squash', [a, b]))
  await g.exec('update-ref', 'refs/remotes/origin/main', await g.exec('rev-parse', 'HEAD~3'))
  await ops.preview('squash', [b, c])
  await g.file('untracked', 'x')
  await assert.rejects(ops.preview('squash', [b, c]))
  await g.exec('add', 'untracked')
  await assert.rejects(ops.preview('squash', [b, c]))
  assert.equal(await g.exec('rev-parse', 'HEAD'), c)
})
test('pre-commit hook failure preserves HEAD and backup, no pending sequencer', async (t) => {
  const { g, ops } = await setup(t)
  const a = await g.add('a'),
    b = await g.add('b')
  const plan = await ops.preview('squash', [a, b])
  const hooks = join(g.cwd, '.git', 'hooks')
  await g.exec('config', 'core.hooksPath', hooks)
  await g.file('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n')
  await chmod(join(hooks, 'pre-commit'), 0o755)
  await assert.rejects(ops.execute(plan.token, 'fail'))
  assert.equal(await g.exec('rev-parse', 'HEAD'), b)
  assert.equal(await g.exec('rev-parse', plan.backup), b)
  assert.equal(ops.ledger.read()[0].phase, 'failed')
})
test('cherry-pick and revert respect dependencies and reject later commits on restore', async (t) => {
  const { g, ops } = await setup(t)
  await g.exec('checkout', '-qb', 'feature')
  const a = await g.add('a'),
    b = await g.add('b')
  await g.exec('checkout', '-q', 'main')
  await g.add('unrelated', 'other')
  const pick = await ops.preview('cherry-pick', [b, a])
  assert.deepEqual(pick.order, [a, b])
  const done = await ops.execute(pick.token, '')
  const x = await g.exec('rev-parse', 'HEAD~')
  const revert = await ops.preview('revert', [x, done.after!])
  assert.deepEqual(revert.order, [done.after, x])
  await ops.execute(revert.token, '')
  assert.equal(await g.exec('show', 'HEAD:item'), 'base')
  await assert.rejects(ops.recover(done.ref, 'restore'))
})
for (const mode of ['continue', 'abort'] as const)
  test('cherry-pick conflict, restart and ' + mode, async (t) => {
    const { g, ops, restart } = await setup(t)
    await g.exec('checkout', '-qb', 'feature')
    const a = await g.add('theirs')
    await g.exec('checkout', '-q', 'main')
    const head = await g.add('ours')
    const p = await ops.preview('cherry-pick', [a])
    await assert.rejects(ops.execute(p.token, ''))
    const fresh = restart()
    assert.ok(await fresh.pending(fresh.ledger.read()[0]))
    if (mode === 'continue') {
      await g.file('item', 'resolved\n')
      await g.exec('add', 'item')
    }
    await fresh.recover(p.backup, mode)
    if (mode === 'abort') assert.equal(await g.exec('rev-parse', 'HEAD'), head)
    else assert.equal(await g.exec('show', 'HEAD:item'), 'resolved')
    assert.equal(await g.exec('status', '--porcelain'), '')
  })

test('revert conflict checks the real marker and aborts without touching later history', async (t) => {
  const { g, ops, restart } = await setup(t)
  const original = await g.add('old')
  const head = await g.add('new')
  const plan = await ops.preview('revert', [original])
  await assert.rejects(ops.execute(plan.token, ''))
  const fresh = restart()
  assert.ok(await fresh.pending(fresh.ledger.read()[0]))
  await fresh.recover(plan.backup, 'abort')
  assert.equal(await g.exec('rev-parse', 'HEAD'), head)
  assert.equal(await g.exec('status', '--porcelain'), '')
  assert.equal(await fresh.pending(fresh.ledger.read()[0]), false)
})

test('linked worktree can squash to HEAD, leaving original branch intact', async (t) => {
  const { g, root } = await setup(t)
  const dir = join(g.cwd, 'linked')
  await g.exec('worktree', 'add', '-qb', 'local', dir, root)
  const { Fixture } = await import('./repo')
  const linked = new Fixture(dir)
  const a = await linked.add('first')
  const b = await linked.add('second')
  let entries: Backup[] = []
  const ops = new Operations(linked, {
    read: () => entries,
    write: async (e) => {
      entries = e
    },
  })
  const plan = await ops.preview('squash', [a, b])
  const result = await ops.execute(plan.token, 'combined on linked branch')
  assert.equal(result.branch, 'local')
  assert.equal(await linked.exec('rev-parse', 'HEAD~'), root)
  assert.equal(await g.exec('rev-parse', 'HEAD'), root)
  assert.equal(await linked.exec('status', '--porcelain'), '')
})
