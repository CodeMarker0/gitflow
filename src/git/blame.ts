import { Git } from './cli'
export interface Attribution {
  id: string
  author: string
  date: string
  title: string
  line: number
  path: string
}
export async function blame(g: Git, path: string, first: number, last: number, signal?: AbortSignal) {
  const result = new Map<number, Attribution>()
  const raw = await g.run(
    ['-c', 'core.quotePath=false', 'blame', '--line-porcelain', '-L', first + ',' + last, '--', path],
    { signal, max: 2000000 }
  )
  let item: Attribution | undefined,
    key = 0
  for (const s of raw.split('\n')) {
    const m = /^([a-f0-9]{40,64}) (\d+) (\d+)/.exec(s)
    if (m) {
      key = +m[3]
      item = { id: m[1], line: +m[2], author: '', date: '', title: '', path }
      continue
    }
    if (!item) continue
    if (s.startsWith('author ')) item.author = s.slice(7)
    if (s.startsWith('author-time ')) item.date = new Date(Number(s.slice(12)) * 1000).toISOString()
    if (s.startsWith('summary ')) item.title = s.slice(8)
    if (s.startsWith('filename ')) {
      const v = s.slice(9)
      item.path = v.startsWith('"')
        ? v
            .slice(1, -1)
            .replace(/\\([0-7]{3}|.)/g, (_, x: string) =>
              x.length === 3
                ? String.fromCharCode(parseInt(x, 8))
                : (({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[x] ?? x)
            )
        : v
      if (!/^0+$/.test(item.id)) result.set(key, item)
      item = undefined
    }
  }
  return result
}
