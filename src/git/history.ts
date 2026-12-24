import { Git } from './cli'
import type { Request, Commit, Meta, Ref, Response } from '../protocol'
import { parse, type Term } from '../query'
// --short can disambiguate a local branch as "heads/main" when a tag
// named main also exists. Match the full symbolic ref instead.
export async function currentBranch(g: Git, signal?: AbortSignal) {
  const ref = await g.line(['symbolic-ref', '-q', 'HEAD'], { signal, ok: [1] })
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ''
}
export async function metadata(g: Git, signal?: AbortSignal): Promise<Meta> {
  const opt = { signal, ok: [1] }
  const [branch, head, shallow, me, lines] = await Promise.all([
    currentBranch(g, signal),
    g.line(['rev-parse', '--verify', '-q', 'HEAD'], opt),
    g.line(['rev-parse', '--is-shallow-repository'], opt),
    g.line(['config', '--get', 'user.email'], opt),
    g.run(
      [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)',
        'refs/heads',
        'refs/tags',
        'refs/remotes',
      ],
      { signal }
    ),
  ])
  const refs: Ref[] = []
  for (const line of lines.split('\n')) {
    const [name, direct, type, peeled, pType, symref] = line.split('\0')
    if (symref || (type !== 'commit' && pType !== 'commit')) continue
    const [, kind, ...rest] = name.split('/')
    refs.push({ id: peeled || direct, kind: kind as Ref['kind'], name: rest.join('/') })
  }
  return { head, branch, refs, me, shallow: shallow === 'true' }
}

type Log = Extract<Request, { op: 'log' }>
// A metadata refresh replaces its snapshot, invalidating the cursor immediately.
// Only uninterrupted single-tip first-parent prefixes can resume without --skip.
const provenLinear = new WeakMap<Meta, string>()
const cursorBySnapshot = new WeakMap<Meta, { tip: string; first: boolean; offset: number; next: string }>()
const all = ['--branches', '--tags', '--remotes']
function revisions(g: Git, m: Meta, branches: string[], scope: string) {
  const names = branches.length ? branches : scope === 'all' || scope === 'current' ? [] : [scope]
  if (!names.length) {
    const tips = new Set([...(m.head ? [m.head] : []), ...(scope === 'all' ? m.refs.map((r) => r.id) : [])])
    return tips.size < 200 ? [...tips] : [...(m.head ? [m.head] : []), ...all]
  }
  const ids = new Set<string>()
  for (const n of names) {
    if (n === 'HEAD' && m.head) {
      ids.add(m.head)
      continue
    }
    const refs = m.refs.filter((r) => r.name === n || 'refs/' + r.kind + '/' + r.name === n)
    if (!refs.length) throw Error(g.t('Unknown ref', '未找到引用') + ' · ' + n)
    refs.forEach((r) => ids.add(r.id))
  }
  return [...ids]
}

export async function history(
  g: Git,
  m: Meta,
  req: Log,
  signal: AbortSignal,
  emit: (v: Extract<Response, { type: 'rows' }>) => void
) {
  const terms = parse(req.query, g.zh)
  const values = (key: Term['key']) => terms.filter((t) => t.key === key).map((t) => t.value)
  const paths = values('path'),
    authors = values('author').map((x) => x.toLowerCase()),
    me = values('me').length > 0
  if (me && !m.me) throw Error(g.t('Configure Git user.email for @me', '请配置 Git user.email 以使用 @me'))
  const shas = values('sha').map((x) => x.toLowerCase())
  const words = values('text').map((x) => x.toLowerCase())
  const after = values('after').map((d) => +new Date(d + 'T00:00:00')),
    before = values('before').map((d) => +new Date(d + 'T00:00:00'))
  const minDate = after.length ? Math.min(...after) : -Infinity
  const maxDate = before.length ? Math.max(...before) : Infinity
  const revs = revisions(g, m, values('branch'), req.scope)
  const searching = terms.length > 0
  const pageSize = Math.max(300, req.limit ?? 0)
  const unlimited = searching || !!req.seek
  const exclude = values('exclude').length
  const args = [
    'log',
    '--no-show-signature',
    '--no-notes',
    '-z',
    '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s' + (words.length ? '%x00%B' : ''),
    ...(req.first ? ['--first-parent'] : []),
    ...(paths.length ? ['--full-history'] : []),
    ...revs,
    '--',
    ...paths,
  ]
  const cursor = cursorBySnapshot.get(m)
  const resume =
    !searching &&
    revs.length === 1 &&
    cursor?.tip === revs[0] &&
    cursor.first === req.first &&
    cursor.offset === req.skip
      ? cursor.next
      : undefined
  let linear = false
  // A single tip has only one valid topological order up to the first merge.
  // Avoid a full reachability walk for that prefix. Resume in Git topo order at the fork.
  async function* ordered() {
    let skip = req.skip
    const fields = words.length ? 7 : 6
    if (paths.length && revs.length === 1 && provenLinear.get(m) === revs[0]) {
      yield* g.records(args, fields, signal)
      return
    }
    if (revs.length === 1 && !paths.length && (skip === 0 || resume)) {
      linear = true
      const prefix = args.slice(1)
      if (resume) prefix[prefix.length - 2] = resume
      let fork = false
      for await (const record of g.records(
        [args[0], ...(unlimited ? [] : ['-n' + (pageSize + 1)]), ...prefix],
        fields,
        signal
      )) {
        if (!req.first && record[1].includes(' ')) {
          linear = false
          fork = true
          break
        }
        yield record
        skip++
      }
      if (!fork) {
        // Exhausting an unfiltered ancestry walk proves there are no merges.
        // Do not infer this from a truncated page, first-parent or cancelled scan.
        if (searching && !req.first && req.skip === 0) provenLinear.set(m, revs[0])
        return
      }
    }
    yield* g.records(
      [
        'log',
        '--topo-order',
        '--skip=' + skip,
        ...(unlimited ? [] : ['-n' + (pageSize + 1 - (skip - req.skip))]),
        ...args.slice(1),
      ],
      fields,
      signal
    )
  }
  let rows: Commit[] = [],
    more = false,
    initial = true,
    seen = 0,
    stopAt = req.seek ? Infinity : pageSize
  if (revs.length && (m.head || m.refs.length)) {
    for await (const [id, parents, author, email, date, title, body] of ordered()) {
      if (exclude && parents.includes(' ')) continue
      if (shas.length && !shas.some((s) => id.startsWith(s))) continue
      if (
        (me || authors.length) &&
        !(me && email.toLowerCase() === m.me.toLowerCase()) &&
        !authors.some((a) => (author + ' <' + email + '>').toLowerCase().includes(a))
      )
        continue
      if (after.length || before.length) {
        const when = Date.parse(date)
        if (when < minDate || when >= maxDate) continue
      }
      if (words.length) {
        const msg = body.toLowerCase()
        if (!words.some((w) => msg.includes(w))) continue
      }
      if (!searching && seen >= stopAt) {
        if (linear)
          cursorBySnapshot.set(m, { tip: revs[0], first: req.first, offset: req.skip + seen, next: id })
        more = true
        break
      }
      seen++
      if (req.seek === id) stopAt = seen + 120
      rows.push({ id, parents: parents ? parents.split(' ') : [], author, email, date, title })
      if ((searching || req.seek || pageSize > 600) && rows.length >= (initial && searching ? 32 : 600)) {
        emit({ type: 'rows', rows, done: false, more: false })
        rows = []
        initial = false
      }
    }
  }
  emit({ type: 'rows', rows, more, done: true })
}
export async function authors(g: Git, m: Meta, signal: AbortSignal) {
  if (!m.head && !m.refs.length) return []
  const list = await g.run(['shortlog', '-sne', ...(m.head ? [m.head] : []), ...all, '--'], { signal })
  return list
    .trim()
    .split('\n')
    .map((s) => s.replace(/^\s*\d+\s+/, ''))
    .filter(Boolean)
}
