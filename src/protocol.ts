import { locales } from './i18n'
import { z } from 'zod'
export const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const pathName = z
  .string()
  .min(1)
  .max(8192)
  .refine((p) => !p.includes('\0') && !p.startsWith('/') && !p.split('/').includes('..'))
const commit = z.object({
  id: oid,
  parents: z.array(oid),
  title: z.string(),
  author: z.string(),
  email: z.string(),
  date: z.string(),
})
const ref = z.object({ name: z.string(), id: oid, kind: z.enum(['heads', 'tags', 'remotes']) })
const repo = z.object({ name: z.string(), key: z.string() })
const meta = z.object({
  branch: z.string(),
  head: z.string(),
  refs: z.array(ref),
  shallow: z.boolean(),
  me: z.string(),
})
const change = z.object({
  path: pathName,
  old: pathName,
  status: z.string(),
  add: z.number(),
  del: z.number(),
  base: oid.nullable(),
  tip: oid,
  submodule: z.boolean(),
})
const review = z.object({
  files: z.array(change),
  messages: z.array(z.string()),
  linear: z.boolean(),
  order: z.array(oid),
})
const action = z.enum(['squash', 'cherry-pick', 'revert'])
const plan = z.object({
  action,
  head: oid,
  branch: z.string(),
  order: z.array(oid),
  replay: z.array(oid),
  backup: z.string(),
  message: z.string(),
  token: z.string(),
})
const summary = z.object({
  titles: z.array(z.string()),
  paths: z.array(z.string()),
  add: z.number(),
  del: z.number(),
})
const target = z.object({
  repo: z.string(),
  path: z.string().optional(),
  id: oid.optional(),
  line: z.number().optional(),
})
const ids = z.array(oid).min(1).max(500)
const num = z.number().int().nonnegative().max(100000000)
export const request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('init') }),
  z.object({ op: z.literal('meta') }),
  z.object({ op: z.literal('authors') }),
  z.object({
    op: z.literal('log'),
    query: z.string().max(8192),
    scope: z.string().max(8192),
    first: z.boolean(),
    skip: num,
    seek: oid.optional(),
    limit: num.optional(),
  }),
  z.object({ op: z.literal('review'), ids, parent: num }),
  z.object({ op: z.literal('diff'), file: change, ignore: z.boolean(), large: z.boolean() }),
  z.object({ op: z.literal('editor'), file: change }),
  z.object({ op: z.literal('patch'), ids }),
  z.object({ op: z.literal('copy'), text: z.string().max(4000000) }),
  z.object({ op: z.literal('plan'), ids, action }),
  z.object({ op: z.literal('apply'), token: z.string(), message: z.string().max(100000) }),
  z.object({ op: z.literal('manage') }),
  z.object({ op: z.literal('cancel'), key: num }),
])
export const envelope = z.object({ id: num, root: z.string(), req: request })
export const response = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('init'),
    repos: z.array(repo),
    locale: z.enum(locales),
    target: target.optional(),
  }),
  z.object({ type: z.literal('meta'), meta }),
  z.object({ type: z.literal('authors'), names: z.array(z.string()) }),
  z.object({ type: z.literal('rows'), rows: z.array(commit), done: z.boolean(), more: z.boolean() }),
  z.object({ type: z.literal('review'), data: review }),
  z.object({
    type: z.literal('diff'),
    text: z.string(),
    status: z.enum(['ok', 'large', 'binary', 'submodule']),
  }),
  z.object({ type: z.literal('plan'), plan, summary }),
  z.object({ type: z.literal('notice'), text: z.string(), refresh: z.boolean(), head: oid.optional() }),
  z.object({ type: z.literal('refresh') }),
  z.object({ type: z.literal('error'), message: z.string() }),
])
export const reply = z.object({ id: num, res: response })
export type Commit = z.infer<typeof commit>
export type Ref = z.infer<typeof ref>
export type Meta = z.infer<typeof meta>
export type Repo = z.infer<typeof repo>
export type Change = z.infer<typeof change>
export type Review = z.infer<typeof review>
export type Target = z.infer<typeof target>
export type Summary = z.infer<typeof summary>
export type Plan = z.infer<typeof plan>
export type Action = z.infer<typeof action>
export type Request = z.infer<typeof request>
export type Response = z.infer<typeof response>
export type Envelope = z.infer<typeof envelope>
export type Reply = z.infer<typeof reply>
export interface Bridge {
  post(msg: Envelope): void
  listen(cb: (msg: Reply) => void): () => void
  load(): Record<string, unknown>
  save(state: Record<string, unknown>): void
}
