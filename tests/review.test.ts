import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture } from './repo'
import { diff, patch, review } from '../src/git/review'
import { parseDiff } from '../src/diff'
import { blame } from '../src/git/blame'
import { metadata } from '../src/git/history'
import { Git } from '../src/git/cli'
import { envelope } from '../src/protocol'
import { client } from '../web/client'
import type { Reply } from '../src/protocol'
test('read real root, rename, blame, unicode, literal glob, hostile title and binary', async (t) => {
  const g = await fixture()
  t.after(() => g.close())
  const old = '--foo [a] 中文/old name.ts',
    path = '新 文件.ts'
  const root = await g.add('<img src=x onerror=alert(1)>', old, 'hello')
  const first = await review(g, [root])
  assert.equal(first.files[0].path, old)
  assert.equal(first.files[0].add, 1)
  assert.equal(first.files[0].status, 'A')
  assert.match((await diff(g, first.files[0], false, false)).text, /\+hello/)
  await g.exec('mv', '--', old, path)
  await g.exec('commit', '-qm', 'rename')
  const move = await g.exec('rev-parse', 'HEAD')
  const renamed = await review(g, [move])
  assert.equal(renamed.files[0].status, 'R')
  assert.equal(renamed.files[0].old, old)
  const line = (await blame(g, path, 1, 1)).get(1)!
  assert.equal(line.path, old)
  assert.equal(line.id, root)
  await g.file(path, 'unsaved change')
  assert.equal((await blame(g, path, 1, 1)).size, 0)
  const bin = await g.add('binary', 'blob', '\0hello')
  const f = (await review(g, [bin])).files[0]
  assert.equal((await diff(g, f, false, false)).status, 'binary')
  assert.ok((await patch(g, [bin])).includes('GIT binary patch'))
})
test('merge parents, noncontiguous selection, tags, shallow repository', async (t) => {
  const g = await fixture()
  t.after(() => g.close())
  const a = await g.add('A', 'one')
  const b = await g.add('B', 'two')
  const c = await g.add('C', 'three')
  assert.equal((await review(g, [b, c])).linear, true)
  const range = await review(g, [c, a])
  assert.equal(range.linear, false)
  assert.deepEqual(
    range.files.map((f) => f.path),
    ['three', 'one']
  )
  await g.exec('checkout', '-qb', 'side', b)
  await g.add('D', 'four')
  await g.exec('checkout', '-q', 'main')
  await g.exec('merge', '-qm', 'merge', 'side')
  await g.exec('tag', '-am', 'tag', 'v1')
  const m = await metadata(g)
  assert.ok(m.refs.some((r) => r.kind === 'tags' && r.id === m.head))
  assert.deepEqual(
    (await review(g, [m.head])).files.map((f) => f.path),
    ['four']
  )
  assert.deepEqual(
    (await review(g, [m.head], 1)).files.map((f) => f.path),
    ['three']
  )
  await g.exec('clone', '-q', '--depth=1', pathToFileURL(g.cwd).toString(), join(g.cwd, 'shallow'))
  assert.equal((await metadata(new Git(join(g.cwd, 'shallow')))).shallow, true)
})
test('unified hunk numbers, blank lines and missing newline markers', () => {
  const lines = parseDiff('@@ -7 +7,2 @@\n-a\r\n+b\n+\n\\ No newline at end of file\n')
  assert.deepEqual(
    lines.map((l) => [l.left, l.right, l.text]),
    [
      [0, 0, '@@ -7 +7,2 @@'],
      [7, 0, 'a'],
      [0, 7, 'b'],
      [0, 8, ''],
      [0, 0, '\\ No newline at end of file'],
    ]
  )
})
test('reject arbitrary operations, malformed revisions, stale responses', () => {
  assert.equal(envelope.safeParse({ id: 1, root: 'r', req: { op: 'run', args: ['reset'] } }).success, false)
  assert.equal(
    envelope.safeParse({ id: 1, root: 'r', req: { op: 'review', ids: ['--help'], parent: 0 } }).success,
    false
  )
  let listener!: (r: Reply) => void
  const results: string[] = []
  const rpc = client(
    {
      post() {},
      load() {
        return {}
      },
      save() {},
      listen(cb) {
        listener = cb
        return () => {}
      },
    },
    () => '',
    (r) => {
      if (r.type === 'error') results.push(r.message)
    }
  )
  rpc.call({ op: 'meta' })
  rpc.call({ op: 'meta' })
  for (const id of [3, 1]) listener({ id, res: { type: 'error', message: String(id) } })
  assert.deepEqual(results, ['3'])
  rpc.close()
})

test('large patches, whitespace-only edits, submodule explanation and on-demand patch', async (t) => {
  const g = await fixture()
  t.after(() => g.close())
  const root = await g.add('root', 'a', 'x = 1')
  const ws = await g.add('spaces', 'a', 'x  =  1')
  const f = (await review(g, [ws])).files[0]
  assert.equal((await diff(g, f, true, false)).text, '')
  const big = await g.add('many lines', 'large.txt', 'row\n'.repeat(6100))
  const large = (await review(g, [big])).files[0]
  assert.equal((await diff(g, large, false, false)).status, 'large')
  assert.match((await diff(g, large, false, true)).text, /\+row/)
  await g.exec('update-index', '--add', '--cacheinfo', '160000,' + root + ',lib')
  await g.exec('commit', '-qm', 'submodule')
  const link = (await review(g, [await g.exec('rev-parse', 'HEAD')])).files[0]
  assert.equal((await diff(g, link, false, false)).status, 'submodule')
  assert.match((await diff(g, link, false, true)).text, /Subproject commit/)
})
