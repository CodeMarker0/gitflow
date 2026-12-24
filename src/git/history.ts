import { Git } from './cli'
import type { Request, Commit, Meta, Ref, Response } from '../protocol'
import { parse, type Term } from '../query'
export async function metadata(g: Git, signal?: AbortSignal): Promise<Meta> {
  const opt = { signal, ok: [1] }
  const [branch, head, shallow, me, lines] = await Promise.all([
    g.line(['symbolic-ref', '--short', '-q', 'HEAD'], opt),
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
  // A single tip has only one valid topological order up to the first merge.
  // Avoid a full reachability walk for that prefix. Resume in Git topo order at the fork.
  async function* ordered() {
    let skip = req.skip
    const fields = words.length ? 7 : 6
    if (revs.length === 1 && !paths.length && skip === 0) {
      let fork = false
      for await (const record of g.records(
        [args[0], ...(unlimited ? [] : ['-n' + (pageSize + 1)]), ...args.slice(1)],
        fields,
        signal
      )) {
        if (!req.first && record[1].includes(' ')) {
          fork = true
          break
        }
        yield record
        skip++
      }
      if (!fork) return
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
      if (
        (after.length && Date.parse(date) < Math.min(...after)) ||
        (before.length && Date.parse(date) >= Math.max(...before))
      )
        continue
      if (words.length) {
        const msg = body.toLowerCase()
        if (!words.some((w) => msg.includes(w))) continue
      }
      if (!searching && seen >= stopAt) {
        more = true
        break
      }
      seen++
      if (req.seek === id) stopAt = seen + 120
      rows.push({ id, parents: parents ? parents.split(' ') : [], author, email, date, title })
      if ((searching || req.seek) && rows.length >= (initial && searching ? 32 : 600)) {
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
