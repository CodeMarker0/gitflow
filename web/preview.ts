import { summarize } from '../src/summary'
import { localeFor, translate } from '../src/i18n'
import { mount } from './mount'
import type { Bridge, Change, Commit, Meta, Reply, Response } from '../src/protocol'
import { parse } from '../src/query'
const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'dark'
document.body.className = 'vscode-' + theme
const locale = localeFor(params.get('lang') ?? 'en')
document.documentElement.lang = locale
const titles = [
  'fix(cache): respect Redis timeout when retrying failed requests',
  'test: cover connection reset during cache warmup',
  'refactor: extract shared connection pool',
  'chore: lower default retry budget to 3s',
  'Merge pull request #284 from platform/trace-context',
  'feat: propagate trace IDs across async calls',
  '优化诊断日志，补充连接超时场景的请求上下文',
  'Merge branch release/2.8 into main',
  'fix(cache): prevent duplicate Redis retries',
  'perf: reuse buffers for response headers',
  'docs: document Redis timeout configuration',
  'fix(api): preserve request order in batch handlers',
  'Merge pull request #276 from cli/healthcheck',
  'feat(cli): add readiness checks to worker nodes',
  'build: refresh Go toolchain and CI images',
  'test: simulate slow Redis connections',
  '修复多租户场景下缓存失效引起的重复请求',
  'chore: remove deprecated feature flags',
  'feat(metrics): expose Redis pool saturation',
  'refactor: split client middleware chain',
]
const hash = (i: number) =>
  Array.from({ length: 5 }, (_, n) =>
    ((Math.imul(i + 555 + n, 2654435761) ^ ((i + 1) ** 4)) >>> 0).toString(16).padStart(8, '0')
  ).join('')
const connections: Record<number, number[]> = {
  4: [7, 5],
  5: [6],
  6: [11],
  7: [9, 8],
  8: [10],
  9: [11],
  10: [12],
  11: [12],
  12: [14, 13],
  13: [16],
  14: [15],
  15: [16],
}
const commits: Commit[] = Array.from({ length: 620 }, (_, i) => {
  const j = i % 20
  const title =
    theme === 'high-contrast' && i === 0
      ? '修复在连接池启用多个并发读取任务后请求超时时间被错误重置的问题，并添加详细的诊断日志'
      : titles[j]
  const author = title.includes('Redis')
    ? 'Alex Li'
    : ['Elena Park', 'Noah Chen', '林晓', 'Sam Patel', 'Hugo Martins'][j % 5]
  return {
    title,
    author,
    email: author.toLowerCase().replace(' ', '.') + '@example.org',
    id: hash(i),
    parents: i === 619 ? [] : (connections[j] ?? [j + 1]).map((a) => hash(i - j + a)),
    date: new Date(Date.now() - (12 + i * 39 + i * i * 9) * 60000).toISOString(),
  }
})
const meta: Meta = {
  branch: params.has('long') ? 'feature/' + 'very-long-branch-name/'.repeat(5) + 'dev' : 'main',
  head: hash(0),
  shallow: false,
  me: 'alex.li@example.org',
  refs: [
    { name: 'main', kind: 'heads', id: hash(0) },
    { name: 'origin/main', kind: 'remotes', id: hash(4) },
    { name: 'trace-context', kind: 'heads', id: hash(5) },
    { name: 'release/2.8', kind: 'heads', id: hash(8) },
    { name: 'v2.8.0', kind: 'tags', id: hash(8) },
    { name: 'origin/release/2.8', kind: 'remotes', id: hash(8) },
    { name: 'rc-final', kind: 'tags', id: hash(8) },
    { name: 'cli/healthcheck', kind: 'heads', id: hash(13) },
    { name: 'v2.7.1', kind: 'tags', id: hash(16) },
  ],
}
const paths = [
  'internal/diagnosis/redis.go',
  'internal/diagnosis/redis_test.go',
  'config/defaults.yaml',
  'internal/cache/pool.go',
  'docs/redis.md',
  'internal/cache/legacy.go',
]
const raw = [
  'diff --git a/internal/diagnosis/redis.go b/internal/diagnosis/redis.go',
  '--- a/internal/diagnosis/redis.go',
  '+++ b/internal/diagnosis/redis.go',
  '@@ -46,12 +46,15 @@ func (c *Client) Fetch(ctx context.Context, key string) ([]byte, error) {',
  '     for attempt := 0; attempt < c.maxRetries; attempt++ {',
  '-        value, err := c.redis.Get(ctx, key).Bytes()',
  '+        reqCtx, cancel := context.WithTimeout(ctx, c.readTimeout)',
  '+        value, err := c.redis.Get(reqCtx, key).Bytes()',
  '+        cancel()',
  '         if err == nil {',
  '             return value, nil',
  '         }',
  '-        if err == redis.Nil {',
  '+        if errors.Is(err, redis.Nil) || ctx.Err() != nil {',
  '             return nil, err',
  '         }',
  '+        c.metrics.RecordRetry(attempt)',
  '     }',
  '     return nil, ErrUnavailable',
  ' }',
].join('\n')
function mockReview(ids: string[]) {
  const order = ids.slice().reverse()
  const files: Change[] = paths.map((s, i) => {
    const path =
      theme === 'high-contrast' && !i
        ? 'src/服务/请求处理中间件/横向扩展/连接池/诊断模块/重试策略/请求超时处理器.go'
        : s
    return {
      path,
      old: i === 3 ? 'internal/cache/client.go' : path,
      status: 'MAMRMD'[i],
      add: [5, 32, 2, 8, 14, 0][i],
      del: [2, 0, 1, 4, 2, 26][i],
      tip: ids[0],
      base: hash(1),
      submodule: false,
    }
  })

  return { files, order, messages: order.map((id) => commits.find((c) => c.id === id)!.title), linear: true }
}
let send: (m: Reply) => void
const bridge: Bridge = {
  load: () => ({}),
  save: () => {},
  listen: (cb) => {
    send = cb
    return () => {}
  },
  post({ id, req }) {
    const emit = (res: Response, delay = 8) => setTimeout(() => send({ id, res }), delay)
    switch (req.op) {
      case 'init':
        return emit({ type: 'init', repos: [{ name: 'atlas-service', key: 'preview' }], locale })
      case 'meta':
        return params.has('error')
          ? emit({
              type: 'error',
              message: translate(locale, 'Permission denied. Check access to the repository.'),
            })
          : emit({ type: 'meta', meta }, params.has('race') ? 100 : 8)
      case 'log': {
        const terms = parse(req.query)
        const rows = commits.filter((c) =>
          terms.every((term) =>
            term.key === 'text'
              ? c.title.toLowerCase().includes(term.value.toLowerCase())
              : term.key === 'author'
                ? c.author.includes(term.value)
                : true
          )
        )
        return emit(
          {
            type: 'rows',
            rows: req.query ? rows : rows.slice(req.skip, req.skip + (req.limit ?? 300)),
            more: !req.query && req.skip + (req.limit ?? 300) < rows.length,
            done: true,
          },
          params.has('race') && req.query === 'worker' ? 300 : 8
        )
      }
      case 'authors':
        return emit({ type: 'authors', names: [...new Set(commits.map((c) => c.author))] })
      case 'review':
        return emit({ type: 'review', data: mockReview(req.ids) })
      case 'diff':
        return emit(
          {
            type: 'diff',
            text: req.file.path === paths[1] ? raw.replaceAll('Client', 'TestClient') : raw,
            status: 'ok',
          },
          req.file.path === paths[1] ? 100 : 4
        )
      case 'plan': {
        const plan = {
          action: req.action,
          order: req.action === 'revert' ? req.ids : req.ids.slice().reverse(),
          head: hash(0),
          branch: meta.branch,
          backup: 'refs/git-stave/backups/20261224-182052',
          token: 'demo',
          message: 'fix(cache): bound Redis retries and share connection pools',
          replay: params.has('long') ? commits.slice(0, 32).map((c) => c.id) : [],
        }
        return emit({ type: 'plan', plan, summary: summarize(plan, mockReview(req.ids)) })
      }
      case 'cancel':
        return
      default:
        return emit({ type: 'notice', text: 'Preview', refresh: false })
    }
  },
}
mount(bridge)
