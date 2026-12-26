import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture } from './repo'
import { Operations, type Backup } from '../src/git/operations'
import { savePatch } from '../src/git/export'
import { patch } from '../src/git/review'

async function setup(t: TestContext) {
  const g = await fixture()
  t.after(() => g.close())
  const base = await g.add('base')
  let records: Backup[] = []
  const ledger = {
    read: () => structuredClone(records),
    write: async (entries: Backup[]) => {
      records = structuredClone(entries)
    },
  }
  const create = () => new Operations(g, ledger)
  return { g, base, create, ops: create(), ledger }
}

test('an interrupted multi-conflict resolution retains the intermediate resolution before abort', async (t) => {
  const { g, ops, create } = await setup(t)
  await g.add('second base', 'second')
  await g.exec('checkout', '-qb', 'topic')
  const a = await g.add('incoming A'),
    b = await g.add('incoming B', 'second')
  await g.exec('checkout', '-q', 'main')
  await g.add('ours A')
  const before = await g.add('ours B', 'second')
  const plan = await ops.preview('cherry-pick', [b, a])
  await assert.rejects(ops.execute(plan.token, ''), /conflict/i)
  await g.file('item', 'user resolution\n')
  await g.exec('add', 'item')
  await assert.rejects(create().recover(plan.backup, 'continue'), /conflict/i)
  const partial = await g.exec('rev-parse', 'HEAD')
  assert.notEqual(partial, before)
  assert.equal(await g.exec('rev-parse', 'CHERRY_PICK_HEAD'), b)
  await create().recover(plan.backup, 'abort')
  assert.equal(await g.exec('rev-parse', 'HEAD'), before)
  const kept = await g.exec('for-each-ref', '--format=%(objectname)', 'refs/git-stave/partial/')
  assert.equal(kept, partial)
  assert.equal(await g.exec('show', kept + ':item'), 'user resolution')
  assert.equal(await g.exec('status', '--porcelain'), '')
  await g.exec('fsck', '--full')
})
test('failed restore after index update retains both tips and does not rewind an externally advanced ref', async (t) => {
  const { g, ops, base } = await setup(t)
  await g.exec('checkout', '-qb', 'topic')
  const a = await g.add('incoming', 'new.txt')
  await g.exec('checkout', '-q', 'main')
  const plan = await ops.preview('cherry-pick', [a])
  const done = await ops.execute(plan.token, '')
  const other = await g.exec(
    'commit-tree',
    await g.exec('rev-parse', 'HEAD^{tree}'),
    '-p',
    done.after!,
    '-m',
    'external'
  )
  const run = g.run.bind(g)
  g.run = async (args, opt) => {
    if (args[0] === 'update-ref' && args.includes('git-stave: restore'))
      await g.exec('update-ref', 'refs/heads/main', other, done.after!)
    return run(args, opt)
  }
  await assert.rejects(ops.recover(plan.backup, 'restore'), /Restore interrupted/)
  assert.equal(await g.exec('rev-parse', 'HEAD'), other)
  assert.equal(await g.exec('rev-parse', plan.backup), base)
  assert.equal(await g.exec('for-each-ref', '--format=%(objectname)', 'refs/git-stave/results'), done.after)
  assert.equal(await g.exec('show', 'HEAD:new.txt'), 'incoming')
  assert.equal(ops.ledger.read()[0].phase, 'done')
  await g.exec('fsck', '--full')
})
test('do not overwrite an ignored file created after Revert or a competing results ref', async (t) => {
  const { g, ops } = await setup(t)
  const path = '生成 文件/秘密.txt'
  const commit = await g.add('tracked', path)
  const plan = await ops.preview('revert', [commit])
  const done = await ops.execute(plan.token, '')
  await g.file('.git/info/exclude', '生成 文件/\n')
  await g.file(path, 'private data')
  await assert.rejects(ops.recover(plan.backup, 'restore'), /ignored/i)
  assert.equal(await readFile(join(g.cwd, path), 'utf8'), 'private data')
  assert.equal(await g.exec('rev-parse', 'HEAD'), done.after)
  await unlink(join(g.cwd, path))
  await rmdir(join(g.cwd, '生成 文件'))
  const result = 'refs/git-stave/results/' + plan.backup.split('/').pop()
  await g.exec('update-ref', result, commit)
  await assert.rejects(ops.recover(plan.backup, 'restore'), /another commit/)
  assert.equal(await g.exec('rev-parse', result), commit)
  assert.equal(await g.exec('rev-parse', 'HEAD'), done.after)
})
test('exclusive patch export rejects an existing file, Git internals and a simultaneous second writer', async (t) => {
  const { g, base } = await setup(t)
  const bytes = await patch(g, [base])
  const filename = join(g.cwd, 'patch 文件.patch')
  const writes = await Promise.allSettled([
    savePatch(g, filename, bytes),
    savePatch(g, filename, Buffer.from('second')),
  ])
  assert.equal(writes.filter((x) => x.status === 'fulfilled').length, 1)
  const actual = await readFile(filename)
  assert.ok(actual.equals(bytes) || actual.toString() === 'second')
  await assert.rejects(savePatch(g, join(g.cwd, 'item'), bytes), /protected/)
  await assert.rejects(savePatch(g, join(g.cwd, '.git', 'sentinel'), bytes), /protected/)
  assert.equal(await readFile(join(g.cwd, 'item'), 'utf8'), 'base\n')
})
test('recheck the editor after confirmation and reject a stale backup with a moved ref', async (t) => {
  const { g, base, ledger } = await setup(t)
  const a = await g.add('one'),
    b = await g.add('two')
  let dirty = false
  const ops = new Operations(g, ledger, () => {
    if (dirty) throw Error('unsaved')
  })
  const p = await ops.preview('squash', [a, b])
  dirty = true
  await assert.rejects(ops.execute(p.token, 'test'), /unsaved/)
  assert.equal(await g.exec('for-each-ref', 'refs/git-stave'), '')
  dirty = false
  const plan = await ops.preview('squash', [a, b])
  const done = await ops.execute(plan.token, 'test')
  dirty = true
  await assert.rejects(ops.recover(plan.backup, 'restore'), /unsaved/)
  dirty = false
  await g.exec('update-ref', plan.backup, base, b)
  await assert.rejects(ops.recover(plan.backup, 'restore'), /backup changed/i)
  assert.equal(await g.exec('rev-parse', 'HEAD'), done.after)
  assert.equal(await g.exec('status', '--porcelain'), '')
})
test('a new ignored file arriving between backup and execution prevents the cherry-pick', async (t) => {
  const { g, ops, base, ledger } = await setup(t)
  await g.exec('checkout', '-qb', 'topic')
  const a = await g.add('incoming', 'build/local.yml')
  await g.exec('checkout', '-q', 'main')
  await g.file('.git/info/exclude', 'build/\n')
  const p = await ops.preview('cherry-pick', [a])
  const write = ledger.write
  ledger.write = async (entries) => {
    await write(entries)
    if (entries[0].phase === 'pending') await g.file('build/local.yml', 'generated content\n')
  }
  await assert.rejects(ops.execute(p.token, ''), /ignored/i)
  assert.equal(await g.exec('rev-parse', 'HEAD'), base)
  assert.equal(await readFile(join(g.cwd, 'build/local.yml'), 'utf8'), 'generated content\n')
})
test('restore a real binary and rename through Revert with unreachable reflogs pruned', async (t) => {
  const { g, ops, create } = await setup(t)
  await g.add('binary', '数据 文件.bin', '\0binary\n\u0001')
  await g.exec('mv', '数据 文件.bin', 'renamed.bin')
  await g.exec('commit', '-qm', 'rename')
  const before = await g.exec('rev-parse', 'HEAD')
  const expected = await readFile(join(g.cwd, 'renamed.bin'))
  const p = await ops.preview('revert', [before])
  const r = await ops.execute(p.token, '')
  await g.exec('reflog', 'expire', '--expire=now', '--all')
  await g.exec('gc', '--quiet')
  await create().recover(r.ref, 'restore')
  assert.deepEqual(await readFile(join(g.cwd, 'renamed.bin')), expected)
  assert.equal(await g.exec('rev-parse', 'HEAD'), before)
  assert.equal(await g.exec('status', '--porcelain'), '')
  assert.equal(await g.exec('for-each-ref', '--format=%(objectname)', 'refs/git-stave/results'), r.after)
  await g.exec('fsck', '--full')
})
