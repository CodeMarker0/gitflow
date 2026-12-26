import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Git, TooLarge } from '../src/git/cli'
import { history, metadata, authors } from '../src/git/history'
import { review, diff, patch } from '../src/git/review'
import { blame } from '../src/git/blame'
import { parse, quote, serialize } from '../src/query'
import { Graph } from '../src/graph'
import { fixture, Fixture } from './repo'
import type { Commit, Meta } from '../src/protocol'

async function repo(t: TestContext) {
  const g = await fixture()
  t.after(() => g.close())
  return g
}
async function log(g: Git, m: Meta, query = '', skip = 0, scope = 'all', first = false) {
  const rows: Commit[] = []
  await history(g, m, { op: 'log', query, scope, skip, first }, new AbortController().signal, (r) =>
    rows.push(...r.rows)
  )
  return rows
}

test('multi-commit range starting at root is compared to the actual empty tree', async (t) => {
  const g = await repo(t)
  const root = await g.add('create', 'first.txt', 'first')
  const mid = await g.add('edit', 'first.txt', 'latest')
  const tip = await g.add('second', 'second.txt', 'more')
  const range = await review(g, [tip, root, mid])
  assert.deepEqual(
    range.files.map((f) => [f.path, f.status, f.base]),
    [
      ['first.txt', 'A', null],
      ['second.txt', 'A', null],
    ]
  )
  assert.match((await diff(g, range.files[0], false, false)).text, /\+latest/)
  const delta = await patch(g, [tip, mid, root])
  assert.match(delta.toString(), /first\.txt/)
  await g.run(['apply', '--reverse', '--check', '-'], { input: delta })
})

test('page boundary retains actual parents including the final row and independent full diff', async (t) => {
  const g = await repo(t)
  await g.generate(901)
  const meta = await metadata(g)
  const pages = await Promise.all([0, 300, 600, 900].map((i) => log(g, meta, '', i)))
  const all = pages.flat()
  assert.equal(new Set(all.map((c) => c.id)).size, 901)
  for (const i of [299, 300, 599, 600, 899]) {
    const file = (await review(g, [all[i].id])).files[0]
    assert.equal(file.status, 'M')
    assert.equal(file.base, all[i + 1].id)
    const d = await diff(g, file, false, false)
    assert.ok(d.text.includes('\n-' + (900 - i) + '\n') && d.text.includes('\n+' + (901 - i) + '\n'))
  }
})
test('linear pagination changes to topology exactly once when a merge lies on a boundary', async (t) => {
  const g = await repo(t)
  await g.generate(610)
  await g.exec('restore', '--source=HEAD', '--worktree', '--staged', '--', '.')
  await g.exec('checkout', '-qb', 'side', 'HEAD~6')
  await g.add('side', 'extra')
  await g.exec('checkout', '-q', 'main')
  await g.exec('merge', '--no-ff', '-qm', 'joined', 'side')
  await g.exec('branch', '-d', 'side')
  const commands = []
  for (let i = 0; i < 300; i++)
    commands.push(
      'commit refs/heads/main\ncommitter Alex Li <alex@example.org> ' +
        (1790000000 + i) +
        ' +0000\ndata 4\nnext\n' +
        (i === 0 ? 'from refs/heads/main^0\n' : '') +
        '\n'
    )
  await g.run(['fast-import', '--quiet'], { input: commands.join(''), write: true })
  const meta = await metadata(g)
  const actual: Commit[] = []
  for (let i = 0; i < 1200; i += 300) actual.push(...(await log(g, meta, '', i)))
  assert.deepEqual(
    actual.map((c) => c.id),
    (await g.exec('log', '--topo-order', '--format=%H')).split('\n')
  )
  assert.equal(actual[300].parents.length, 2)
})
test('search union/intersection, body text, literal metacharacters, unknown refs and author listing', async (t) => {
  const g = await repo(t)
  const one = await g.add('title\n\nbody [Redis.] + CACHE', 'one/中 文.ts', '1')
  await g.exec('config', 'user.name', 'Blair A')
  await g.exec('config', 'user.email', 'B@local.test')
  const two = await g.add('Second', 'another', '2')
  const m = await metadata(g)
  assert.deepEqual(
    (await log(g, m, 'author:"Alex Li" author:b@local.test path:one/ path:another "[redis.]" second')).map(
      (r) => r.id
    ),
    [two, one]
  )
  assert.deepEqual(
    (await log(g, m, '@me')).map((c) => c.id),
    [two]
  )
  assert.deepEqual(
    (await log(g, m, 'path:"one/中 文.ts" cache')).map((c) => c.id),
    [one]
  )
  assert.deepEqual(await log(g, m, 'redis.*'), [])
  assert.equal((await authors(g, m, new AbortController().signal)).length, 2)
  await assert.rejects(log(g, m, 'branch:--help'), /Unknown ref/)
  assert.equal(await g.exec('status', '--porcelain'), '')
})
test('day boundaries follow local midnight and before is exclusive', async (t) => {
  const g = await repo(t)
  const expected = []
  for (const time of [
    '2026-03-31T23:59:59',
    '2026-04-01T00:00:00',
    '2026-04-01T23:59:59',
    '2026-04-02T00:00:00',
  ]) {
    await g.run(['commit', '--allow-empty', '-qm', time], {
      write: true,
      env: { GIT_AUTHOR_DATE: new Date(time).toISOString() },
    })
    if (time.startsWith('2026-04-01')) expected.push(await g.exec('rev-parse', 'HEAD'))
  }
  assert.deepEqual(
    (await log(g, await metadata(g), 'after:2026-04-01 before:2026-04-02')).map((c) => c.id),
    expected.reverse()
  )
})
test('quoted literals survive removal of other chips, including reserved syntax and relative paths', () => {
  for (const term of [
    '"@me"',
    '"-is:merge"',
    '"fix: cache"',
    'author:"@me"',
    'file:' + quote('d/a\\b\t abc.ts'),
    'path:' + quote('t\nz"q'),
  ]) {
    const parsed = parse(term)
    assert.deepEqual(parse(serialize(parsed[0])), parsed)
  }
  for (const s of [
    'path:../other',
    'path:/root',
    'path:"..\\\\outside"',
    'path:C:\\\\etc',
    'path:"\\\\\\\\server\\\\share"',
  ])
    assert.throws(() => parse(s))
})
test('safe CLI when Git is missing, directory has no repo, malformed records and output limits', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'git-stave-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(new Git(dir, join(dir, 'missing-git')).run(['--version']), /Cannot start Git/)
  await assert.rejects(metadata(new Git(dir)), /not a git repository/)
  const g = new Git(dir)
  await assert.rejects(g.run(['--version'], { max: 3 }), TooLarge)
  await assert.rejects(async () => {
    for await (const row of g.records(['--version'], 2)) assert.fail(row.join())
  }, /Incomplete/)
  assert.match(await g.run(['--version']), /git version/)
})
test('incremental decoder accepts all UTF-8 cuts, empty fields and many concurrent aborts', async (t) => {
  const expected = ['', '🐱中文', '\r\n', 'a', 'β', '']
  const bytes = Buffer.from(expected.join('\0') + '\0')
  for (let split = 1; split <= bytes.length; split++) {
    class SplitGit extends Git {
      async *stream() {
        yield bytes.subarray(0, split)
        yield bytes.subarray(split)
      }
    }
    const fields: string[] = []
    for await (const r of new SplitGit('.').records([], 3)) fields.push(...r)
    assert.deepEqual(fields, expected)
  }
  const g = await repo(t)
  const aborts = Array.from({ length: 24 }, () => new AbortController())
  const jobs = aborts.map((a) => g.line(['status'], { signal: a.signal }))
  await Promise.resolve()
  for (const a of aborts) a.abort()
  assert.ok((await Promise.allSettled(jobs)).every((r) => r.status === 'rejected'))
  assert.match(await g.line(['--version']), /git version/)
})
test('SHA-256 repos include 64-digit IDs through history, review, diff, patch and blame', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'git-stave-256-'))
  const g = new Fixture(dir)
  t.after(() => g.close())
  try {
    await g.exec('init', '-qb', 'main', '--object-format=sha256')
  } catch {
    t.skip('Git build lacks SHA-256')
    return
  }
  await g.exec('config', 'user.name', 'Ada')
  await g.exec('config', 'user.email', 'a@example.org')
  await g.exec('config', 'commit.gpgsign', 'false')
  const a = await g.add('initial', 'a')
  const b = await g.add('second', 'b')
  assert.equal(a.length, 64)
  const rows = await log(g, await metadata(g))
  assert.equal(rows[0].parents[0], a)
  const info = await review(g, [a, b])
  assert.equal(info.files.length, 2)
  assert.match((await diff(g, info.files[0], false, false)).text, /initial/)
  assert.ok((await patch(g, [a, b])).includes('initial'))
  assert.equal((await blame(g, 'a', 1, 1)).get(1)?.id, a)
})
test('randomized DAG invariants, wide merges, common ancestors and roots', () => {
  let seed = 42
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let run = 0; run < 15; run++) {
    const graph = new Graph(new Set(['11', '25']))
    const lanes = new Map<number, string>()
    for (let n = 0; n < 250; n++) {
      const id = String(n)
      const parents = [
        ...new Set(
          Array.from({ length: Math.floor(next() * 4) }, () =>
            String(n + 1 + Math.floor(next() * 20))
          ).filter((s) => +s < 250)
        ),
      ]
      const row = graph.append({ id, parents } as Commit)!
      if (row.incoming) assert.equal(lanes.get(row.lane), id)
      else assert.ok(!lanes.has(row.lane))
      const after = new Map<number, string>()
      const edges = row.edges.filter((e) => e.from === row.lane)
      assert.equal(edges.length, parents.length)
      for (const edge of row.edges) {
        const target = edge.from === row.lane ? parents[edges.indexOf(edge)] : lanes.get(edge.from)
        assert.ok(target)
        if (after.has(edge.to)) assert.equal(after.get(edge.to), target)
        after.set(edge.to, target)
      }
      lanes.clear()
      for (const [lane, target] of after) lanes.set(lane, target)
      assert.equal(new Set(lanes.values()).size, lanes.size)
    }
    assert.equal(lanes.size, 0)
  }
})

test('diff cache isolates revisions and whitespace, evicts old entries and never retains errors or cancelled reads', async (t) => {
  const { Inspection } = await import('../src/git/inspection')
  const g = await repo(t)
  const root = await g.add('base', 'file', 'hello')
  const id = await g.add('space', 'file', 'hello  ')
  const session = new Inspection(g)
  const signal = new AbortController().signal
  const first = await session.review([id], 0, signal)
  assert.equal(first, await session.review([id], 0, signal))
  assert.notEqual(first, await session.review([root], 0, signal))
  const file = first.files[0]
  const delta = await session.diff(file, false, false, signal)
  assert.ok(delta.text)
  assert.equal(delta, await session.diff(file, false, false, signal))
  assert.equal((await session.diff(file, true, false, signal)).text, '')
  const stopped = new AbortController()
  stopped.abort()
  await assert.rejects(session.diff(file, false, false, stopped.signal), { name: 'AbortError' })
  const invalid = { ...file, tip: 'a'.repeat(40) }
  await assert.rejects(session.diff(invalid, false, false, signal))
  assert.notEqual(await new Inspection(g).review([id], 0, signal), first)
  class MockGit extends Git {
    calls = 0
    async run() {
      this.calls++
      return 'x'.repeat(500000)
    }
  }
  const tiny = new MockGit('.')
  const bounded = new Inspection(tiny)
  for (let i = 0; i < 12; i++) await bounded.diff({ ...file, path: 'file' + i }, false, false, signal)
  await bounded.diff({ ...file, path: 'file11' }, false, false, signal)
  assert.equal(tiny.calls, 12)
  await bounded.diff({ ...file, path: 'file0' }, false, false, signal)
  assert.equal(tiny.calls, 13)
})

test('unbounded search streams before completion, cancellation interrupts the next batch and keeps the repository usable', async (t) => {
  const g = await repo(t)
  await g.generate(1000)
  const meta = await metadata(g)
  const ctrl = new AbortController()
  const sizes: number[] = []
  await assert.rejects(
    history(
      g,
      meta,
      { op: 'log', scope: 'all', first: false, skip: 0, query: 'worker' },
      ctrl.signal,
      (r) => {
        sizes.push(r.rows.length)
        ctrl.abort()
      }
    ),
    { name: 'AbortError' }
  )
  assert.deepEqual(sizes, [32])
  assert.equal((await log(g, meta)).length, 300)
})

test('rename across directories with spaces retains old source lines and produces a reversible patch', async (t) => {
  const g = await repo(t)
  const path = 'old dir/two [a].ts',
    final = '新 #1 %.ts'
  const base = await g.add('initial', path, 'one\ntwo\nthree\nfour\nfive')
  await g.exec('mv', '--', path, 'intermediate file.ts')
  await g.exec('commit', '-qm', 'first move')
  await g.exec('mv', '--', 'intermediate file.ts', final)
  const end = await g.add('edit and move', final, 'one\nTWO\nthree\nfour\nfive')
  const rows = await blame(g, final, 1, 5)
  assert.equal(rows.get(1)?.path, path)
  assert.equal(rows.get(1)?.id, base)
  assert.equal(rows.get(2)?.id, end)
  const f = (await review(g, [end])).files[0]
  assert.equal(f.status, 'R')
  assert.equal(f.old, 'intermediate file.ts')
  assert.match((await diff(g, f, false, false)).text, /\+TWO/)
  await g.run(['apply', '--reverse', '--check', '-'], { input: await patch(g, [end]) })
})

test('stash and backup-only revisions stay out of search; branch and tag may share a short name', async (t) => {
  const g = await repo(t)
  const root = await g.add('start')
  await g.exec('tag', 'main', root)
  const head = await g.add('tip')
  await g.file('item', 'draft')
  await g.exec('stash', 'push', '-m', 'private draft')
  const m = await metadata(g)
  assert.equal(m.branch, 'main')
  assert.equal((await log(g, m, 'private')).length, 0)
  assert.deepEqual(
    (await log(g, m, '', 0, 'refs/heads/main')).map((x) => x.id),
    [head, root]
  )
  assert.deepEqual(
    (await log(g, m, '', 0, 'refs/tags/main')).map((x) => x.id),
    [root]
  )
})
