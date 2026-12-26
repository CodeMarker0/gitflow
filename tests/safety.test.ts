import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { visibleIndex } from '../src/git/safety'
import { Operations, type Backup } from '../src/git/operations'
import { fixture, type Fixture } from './repo'

async function setup(t: TestContext) {
  const g = await fixture()
  t.after(() => g.close())
  let records: Backup[] = []
  const ledger = {
    read: () => structuredClone(records),
    write: async (entries: Backup[]) => {
      records = structuredClone(entries)
    },
  }
  const ops = new Operations(g, ledger)
  const root = await g.add('base')
  return { g, ops, root, ledger, restart: () => new Operations(g, ledger) }
}
const file = (g: Fixture, path = 'item') => readFile(join(g.cwd, path), 'utf8')
async function snapshots(g: Fixture) {
  return Promise.all([
    g.exec('symbolic-ref', 'HEAD'),
    g.exec('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags'),
    g.exec('ls-files', '--stage', '-z'),
    g.exec('status', '--porcelain', '--untracked-files=all', '-z'),
    file(g),
  ])
}
async function conflict(t: TestContext) {
  const ctx = await setup(t),
    { g, ops } = ctx
  await g.exec('checkout', '-qb', 'side')
  await g.file('clean.txt', 'auto-applied\n')
  await g.exec('add', 'clean.txt')
  const incoming = await g.add('incoming')
  await g.exec('checkout', '-q', 'main')
  const before = await g.add('ours')
  const plan = await ops.preview('cherry-pick', [incoming])
  await assert.rejects(ops.execute(plan.token, ''), /conflict/i)
  assert.equal(await g.exec('rev-parse', 'CHERRY_PICK_HEAD'), incoming)
  return { ...ctx, incoming, before, ref: plan.backup }
}
test('a clean status cannot authorize writing over hidden index changes', async (t) => {
  const { g, ops } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    await g.exec('update-index', '--' + flag, 'item')
    await g.file('item', 'valuable local changes\n')
    assert.equal(await g.exec('status', '--porcelain'), '')
    const state = await snapshots(g)
    await assert.rejects(ops.preview('squash', [a, b]), /assume-unchanged|skip-worktree/)
    await assert.rejects(ops.preview('revert', [b]), /assume-unchanged|skip-worktree/)
    assert.deepEqual(await snapshots(g), state)
    await g.exec('update-index', '--no-' + flag, 'item')
    await g.file('item', 'two\n')
  }
})
test('abort must not discard edits to a cleanly auto-merged path in a conflict', async (t) => {
  const { g, ref, restart } = await conflict(t)
  await g.file('clean.txt', 'newer unrelated edit\n')
  await g.exec('add', 'clean.txt')
  const state = await snapshots(g)
  await assert.rejects(restart().recover(ref, 'abort'), /unrelated|changed/i)
  assert.deepEqual(await snapshots(g), state)
  assert.equal(await file(g, 'clean.txt'), 'newer unrelated edit\n')
})
test('recovery protects conflict resolutions, untracked files and unstaged edits after staging', async (t) => {
  const { g, ref, restart } = await conflict(t)
  const original = await file(g)
  await g.file('item', 'resolution one\n')
  await g.exec('add', 'item')
  await g.file('item', 'resolution two\n')
  const state = await snapshots(g)
  await assert.rejects(restart().recover(ref, 'continue'), /unstaged|unrelated/i)
  await assert.rejects(restart().recover(ref, 'abort'), /edited|changed|unstaged/i)
  assert.deepEqual(await snapshots(g), state)
  await g.exec('add', 'item')
  await g.file('new.txt', 'do not discard')
  await assert.rejects(restart().recover(ref, 'continue'), /untracked/i)
  await unlink(join(g.cwd, 'new.txt'))
  await assert.rejects(restart().recover(ref, 'abort'), /edited|changed/i)
  assert.notEqual(await file(g), original)
  await restart().recover(ref, 'continue')
  assert.equal(await g.exec('show', 'HEAD:item'), 'resolution two')
  await restart().recover(ref, 'restore')
  assert.equal(await file(g), 'ours\n')
})
test('an old recovery record cannot abort an identical new operation started outside Git Stave', async (t) => {
  const { g, ref, restart, incoming } = await conflict(t)
  await g.exec('cherry-pick', '--abort')
  await assert.rejects(g.exec('cherry-pick', incoming))
  const state = await snapshots(g)
  await assert.rejects(restart().recover(ref, 'abort'), /matching|verify|changed/i)
  assert.deepEqual(await snapshots(g), state)
  assert.equal(await g.exec('rev-parse', 'CHERRY_PICK_HEAD'), incoming)
})
test('restore never rewinds a different branch checked out while saving the result ref', async (t) => {
  const { g, ops } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  const plan = await ops.preview('squash', [a, b])
  const done = await ops.execute(plan.token, 'combined')
  const original = g.run.bind(g)
  let switched = false
  g.run = async (args, opt) => {
    const result = await original(args, opt)
    if (args[0] === 'update-ref' && args[1].startsWith('refs/git-stave/results/')) {
      await g.exec('checkout', '-qb', 'other')
      switched = true
    }
    return result
  }
  await assert.rejects(ops.recover(plan.backup, 'restore'), /branch|HEAD/i)
  assert.ok(switched)
  assert.equal(await g.exec('rev-parse', 'other'), done.after)
  assert.equal(await g.exec('rev-parse', 'main'), done.after)
  assert.equal(await g.exec('status', '--porcelain'), '')
})
test('a successful operation cannot be restored over newly published history', async (t) => {
  const { g, ops } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  const plan = await ops.preview('squash', [a, b])
  const done = await ops.execute(plan.token, 'combined')
  await g.exec('update-ref', 'refs/remotes/origin/main', done.after!)
  const state = await snapshots(g)
  await assert.rejects(ops.recover(plan.backup, 'restore'), /remote-tracking/)
  assert.deepEqual(await snapshots(g), state)
})
test('a failed ledger write stops before changing HEAD, with a recoverable Git backup', async (t) => {
  const { g, ops, ledger } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  const plan = await ops.preview('squash', [a, b])
  const state = await snapshots(g)
  ledger.write = async () => {
    throw Error('storage full')
  }
  await assert.rejects(ops.execute(plan.token, 'combined'), /storage full/)
  assert.deepEqual(await snapshots(g), state)
  assert.equal(await g.exec('rev-parse', plan.backup), b)
  await assert.rejects(ops.execute(plan.token, 'again'), /Expired/)
  await g.exec('fsck', '--full')
})
test('a new commit made after cherry-pick cannot be mistaken for the result to undo', async (t) => {
  const { g, ops } = await setup(t)
  await g.exec('checkout', '-qb', 'side')
  const side = await g.add('side', 'side.txt')
  await g.exec('checkout', '-q', 'main')
  const plan = await ops.preview('cherry-pick', [side])
  const original = g.run.bind(g)
  g.run = async (args, opt) => {
    const result = await original(args, opt)
    if (args[0] === 'cherry-pick') await g.add('external work', 'mine.txt')
    return result
  }
  await assert.rejects(ops.execute(plan.token, ''), /unexpected|changed/i)
  assert.equal(await g.exec('show', 'HEAD:mine.txt'), 'external work')
  await assert.rejects(ops.recover(plan.backup, 'restore'))
  assert.equal(await file(g, 'mine.txt'), 'external work\n')
})
test('hidden index guard rejects flags at any stream boundary and a truncated final record', async (t) => {
  const { g } = await setup(t)
  for (const flag of ['H', 'h', 'S', 's']) {
    const bytes = Buffer.from('H src/始 文件\0' + flag + ' example/name\nwith newline\0H last\0')
    for (let cut = 1; cut < bytes.length; cut++) {
      g.stream = async function* () {
        yield bytes.subarray(0, cut)
        yield bytes.subarray(cut)
      }
      if (flag === 'H') await visibleIndex(g)
      else await assert.rejects(visibleIndex(g), /skip-worktree/)
    }
  }
  g.stream = async function* () {
    yield Buffer.from('H partial')
  }
  await assert.rejects(visibleIndex(g), /Incomplete/)
})
test('old or incomplete pause records never authorize destructive recovery', async (t) => {
  const { g, ref, ledger, restart } = await conflict(t)
  const entries = ledger.read()
  delete entries[0].paused
  await ledger.write(entries)
  const before = await snapshots(g)
  await assert.rejects(restart().recover(ref, 'abort'), /matching/)
  await assert.rejects(restart().recover(ref, 'continue'), /matching/)
  assert.deepEqual(await snapshots(g), before)
})
test('edited unmerged files are preserved even without staging or changing size', async (t) => {
  const { g, ref, restart } = await conflict(t)
  const original = await file(g)
  const changed = original.replace('ours', 'USER')
  assert.notEqual(changed, original)
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(original))
  await g.file('item', changed)
  await assert.rejects(restart().recover(ref, 'abort'), /changed/i)
  assert.equal(await file(g), changed)
  await assert.rejects(restart().recover(ref, 'continue'), /Stage all/)
  assert.equal(await file(g), changed)
})
test('two simultaneous writes from separate managers can change a branch only once', async (t) => {
  const { g, ops, restart, root } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  const other = restart()
  const p = await ops.preview('squash', [a, b])
  const q = await other.preview('squash', [a, b])
  const results = await Promise.allSettled([
    ops.execute(p.token, 'winner A'),
    other.execute(q.token, 'winner B'),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(await g.exec('rev-parse', 'HEAD~'), root)
  assert.equal(await g.exec('for-each-ref', '--format=%(objectname)', 'refs/git-stave/backups'), b)
  assert.equal(await g.exec('status', '--porcelain'), '')
  await g.exec('fsck', '--full')
})
test('a second unexpected write between preview and recovery cannot match an older release record', async (t) => {
  const { g, ledger, ops, root } = await setup(t)
  const a = await g.add('one')
  const after = await g.add('another tool wrote this')
  const ref = 'refs/git-stave/backups/123-1234abcd'
  await g.exec('update-ref', ref, root)
  await ledger.write([
    { branch: 'main', before: root, after, ref, action: 'cherry-pick', order: [a], phase: 'done' },
  ])
  await assert.rejects(ops.recover(ref, 'restore'), /Unexpected/)
  assert.equal(await g.exec('rev-parse', 'HEAD'), after)
  assert.equal(await file(g), 'another tool wrote this\n')
})
