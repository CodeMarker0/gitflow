import {
  capturePause,
  checkPosition,
  identity,
  type Pause,
  verifyBatch,
  verifyResolution,
  visibleIndex,
} from './safety'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rmdir, stat, open, unlink, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Git, GitError } from './cli'
import { currentBranch, metadata } from './history'
import { items, linearOrder, type Item } from './review'
import type { Action, Plan } from '../protocol'

export interface Backup {
  ref: string
  before: string
  order: string[]
  after?: string
  branch: string
  action: Action
  paused?: Pause
  phase: 'pending' | 'done' | 'aborted' | 'failed' | 'restored'
}
export interface Ledger {
  read(): Backup[]
  write(entries: Backup[]): PromiseLike<void>
}
const locks = new Set<string>()
const short = (s: string) => s.slice(0, 10)
const actions = [
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'sequencer',
  'MERGE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'BISECT_LOG',
  'index.lock',
] as const
async function markers(g: Git) {
  const dir = await g.line(['rev-parse', '--absolute-git-dir'])
  const result = new Set<string>()
  await Promise.all(
    actions.map(async (name) => {
      try {
        await stat(join(dir, name))
        result.add(name)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
    })
  )
  return result
}
async function exclusive<T>(g: Git, run: () => Promise<T>) {
  await g.checkRoot()
  const common = await realpath(resolve(g.cwd, await g.line(['rev-parse', '--git-common-dir'])))
  if (locks.has(common)) throw Error(g.t('A write is already in progress.'))
  locks.add(common)
  try {
    const path = join(common, 'git-stave-write.lock')
    const file = await open(path, 'wx').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'EEXIST')
        throw Error(g.t('Repository locked. Check other windows and git-stave-write.lock.'))
      throw e
    })
    try {
      await file.writeFile(String(process.pid))
      return await run()
    } finally {
      await file.close()
      await unlink(path)
    }
  } finally {
    locks.delete(common)
  }
}
async function clean(g: Git) {
  if ((await markers(g)).size) throw Error(g.t('Finish the active Git operation first.'))
  await visibleIndex(g)
  if (await g.run(['status', '--porcelain=v1', '--ignore-submodules=none', '--untracked-files=all', '-z']))
    throw Error(g.t('Commit or stash all changes, including untracked files, first.'))
}
async function ancestor(g: Git, a: string, b: string) {
  try {
    await g.run(['merge-base', '--is-ancestor', a, b])
    return true
  } catch (e) {
    if (e instanceof GitError && e.code === 1) return false
    throw e
  }
}
async function collisions(g: Git, order: string[], restore?: string) {
  const ignored = (
    await g.run(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
  )
    .split('\0')
    .filter(Boolean)
  if (!ignored.length) return
  const changed = restore
    ? await g.run(['diff', '--no-renames', '--name-only', '-z', restore, 'HEAD', '--'])
    : await g.run(
        ['diff-tree', '--stdin', '--root', '-r', '--no-commit-id', '--no-renames', '--name-only', '-z'],
        { input: order.join('\n') + '\n' }
      )
  const paths = changed
    .split('\0')
    .filter(Boolean)
    .map((p) => p.toLowerCase())
  if (
    ignored.some((f) => {
      const a = f.toLowerCase().replace(/\/$/, '')
      return paths.some((b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/'))
    })
  )
    throw Error(g.t('An ignored file may be overwritten. Move it first.'))
}
async function localOnly(g: Git, branch: string, first: Item) {
  const upstream = await g.line(['for-each-ref', '--format=%(upstream)', 'refs/heads/' + branch])
  const remote = await g.line(['remote'])
  const refs = await g.line(['for-each-ref', '--format=%(refname)', 'refs/remotes'])
  if (remote || refs || upstream) {
    if (
      !upstream.startsWith('refs/remotes/') ||
      !refs.split('\n').includes(upstream) ||
      !(await ancestor(g, upstream, first.parents[0]))
    )
      throw Error(g.t('Cannot verify the local range. Check tracking branch and remote history.'))
    if (await g.line(['for-each-ref', '--contains=' + first.id, '--format=%(refname)', 'refs/remotes']))
      throw Error(g.t('A remote-tracking ref contains this range.'))
  }
}
async function prepare(g: Git, action: Action, ids: string[], signal?: AbortSignal) {
  await g.checkRoot()
  const m = await metadata(g, signal)
  if (
    !m.head ||
    !m.branch ||
    !m.refs.some((r) => r.kind === 'heads' && r.name === m.branch && r.id === m.head)
  )
    throw Error(g.t('Check out a local branch first.'))
  if (m.shallow) throw Error(g.t('Cannot establish safe ancestry in a shallow repository.'))
  await clean(g)
  const selected = await items(g, ids, signal)
  if (selected.some((c) => c.parents.length > 1))
    throw Error(g.t('Merge selected. Specify a mainline manually in Git.'))
  let order: string[] = [],
    replay: string[] = [],
    message = ''
  if (action === 'squash') {
    const chain = linearOrder(selected)
    if (!chain || chain.length < 2 || !chain[0].parents.length)
      throw Error(g.t('Select at least two consecutive non-root commits.'))
    order = chain.map((c) => c.id)
    message = chain.map((c) => c.message).join('\n\n')
    const end = order.at(-1)!
    const since = (
      await g.line(['rev-list', '--first-parent', '--parents', '--max-count=501', m.head, '^' + end], {
        signal,
      })
    )
      .split('\n')
      .filter(Boolean)
    const tail = since.at(-1)?.split(' ')[1] ?? m.head
    if (tail !== end || since.some((l) => l.split(' ').length !== 2) || since.length > 500)
      throw Error(
        g.t('Range must lie on the current first-parent chain without later merges (max 500 replays).')
      )
    replay = since.map((l) => l.split(' ')[0]).reverse()
    await localOnly(g, m.branch, chain[0])
  } else {
    const wanted = new Set(ids)
    const args = [
      'log',
      '--topo-order',
      '--format=%H',
      '-z',
      ...(action === 'revert' ? [m.head] : [...ids.slice().sort(), '^' + m.head]),
      '--',
    ]
    for await (const [id] of g.records(args, 1, signal)) {
      if (wanted.delete(id)) order.push(id)
      if (!wanted.size) break
    }
    if (wanted.size)
      throw Error(
        g.t(
          action === 'revert' ? 'Not on this branch: {0}' : 'Already reachable from HEAD: {0}',
          [...wanted].map(short).join(', ')
        )
      )
    if (action === 'cherry-pick') order.reverse()
    await collisions(g, order)
  }
  signal?.throwIfAborted()
  return { action, order, head: m.head, branch: m.branch, replay, message }
}
const write = { write: true, env: { GIT_EDITOR: 'true' } }
async function preserveResult(g: Git, ref: string, head: string) {
  const existing = await g.line(['rev-parse', '--verify', '-q', ref], { ok: [1] })
  if (existing && existing !== head)
    throw Error(g.t('The saved result ref points to another commit. Restore blocked.'))
  if (!existing) await g.run(['update-ref', ref, head, '0'.repeat(head.length)], write)
}
async function squash(g: Git, plan: Plan, message: string, guard: () => void) {
  if (!message.trim() || message.includes('\0')) throw Error(g.t('Enter a commit message.'))
  const [first, last] = await items(g, [plan.order[0], plan.order.at(-1)!])
  const base = first.parents[0]
  const directory = await mkdtemp(join(tmpdir(), 'git-stave-squash-'))
  const path = join(directory, 'work')
  const temp = new Git(path, g.bin, g.locale)
  let attached = false
  try {
    await g.run(['worktree', 'add', '--quiet', '--detach', path, base], write)
    attached = true
    const todo = [last, ...(plan.replay.length ? await items(g, plan.replay) : [])]
    let parent = base
    for (const [i, c] of todo.entries()) {
      await temp.run(['restore', '--source=' + c.id, '--staged', '--worktree', '--', '.'], write)
      await temp.run(['commit', '--quiet', '--allow-empty', ...(i ? ['-C', c.id] : ['-F', '-'])], {
        ...write,
        input: i ? undefined : message,
      })
      const tip = await temp.line(['rev-parse', 'HEAD'])
      const [made] = await items(temp, [tip])
      if (made.tree !== c.tree || made.parents.length !== 1 || made.parents[0] !== parent)
        throw Error(g.t('Replayed tree or parent differs. Original branch untouched.'))
      parent = tip
    }
    await clean(temp)
    if (
      (await g.line(['rev-parse', parent + '^{tree}'])) !==
      (await g.line(['rev-parse', plan.head + '^{tree}']))
    )
      throw Error(g.t('Tree mismatch. Original branch untouched.'))
    const fresh = await prepare(g, 'squash', plan.order)
    if (fresh.head !== plan.head || fresh.branch !== plan.branch)
      throw Error(g.t('HEAD changed during replay.'))
    guard()
    await g.run(
      ['update-ref', '-m', 'git-stave: squash', 'refs/heads/' + plan.branch, parent, plan.head],
      write
    )
    return parent
  } finally {
    if (attached) {
      // Only the newly allocated, detached scratch tree belongs to this operation.
      await g.run(['worktree', 'remove', '--force', path], write).catch(() => {})
    }
    await rmdir(directory).catch(() => {})
  }
}
export class Operations {
  private plans = new Map<string, Plan>()
  constructor(
    readonly git: Git,
    readonly ledger: Ledger,
    private readonly guard: () => void = () => {}
  ) {}
  async preview(action: Action, ids: string[], signal?: AbortSignal) {
    this.guard()
    const info = await prepare(this.git, action, ids, signal)
    const token = randomUUID()
    const plan = { ...info, token, backup: 'refs/git-stave/backups/' + Date.now() + '-' + token.slice(0, 8) }
    this.plans.clear()
    this.plans.set(token, structuredClone(plan))
    return plan
  }
  private async save(b: Backup) {
    const entries = this.ledger.read().filter((r) => r.ref !== b.ref)
    await this.ledger.write([b, ...entries])
  }
  private async rememberConflict(b: Backup) {
    if (await this.matches(b)) b.paused = await capturePause(this.git)
    else b.phase = 'failed'
    await this.save(b)
  }
  describe(token: string) {
    const plan = this.plans.get(token)
    if (!plan) throw Error(this.git.t('Expired preview. Review again.'))
    return { branch: plan.branch, head: plan.head, action: plan.action, count: plan.order.length }
  }
  async execute(token: string, message: string) {
    const g = this.git
    const plan = this.plans.get(token)
    this.plans.delete(token)
    if (!plan) throw Error(g.t('Expired preview. Review again.'))
    this.guard()
    return exclusive(g, async () => {
      const check = await prepare(g, plan.action, plan.order)
      if (
        check.head !== plan.head ||
        check.branch !== plan.branch ||
        check.order.join() !== plan.order.join() ||
        check.replay.join() !== plan.replay.join()
      )
        throw Error(g.t('HEAD or selected range changed. Review again.'))
      const b: Backup = {
        ref: plan.backup,
        order: plan.order,
        before: plan.head,
        branch: plan.branch,
        action: plan.action,
        phase: 'pending',
      }
      this.guard()
      await g.run(['update-ref', b.ref, b.before, '0'.repeat(b.before.length)], write)
      // A ledger failure must never leave the caller without the name of the durable ref.
      try {
        await this.save(b)
      } catch (e) {
        throw Error((e as Error).message + '\n' + g.t('Backup: {0}', b.ref))
      }
      let runningBatch = false
      try {
        if (plan.action === 'squash') b.after = await squash(g, plan, message, this.guard)
        else {
          await clean(g)
          await collisions(g, plan.order)
          await checkPosition(g, b.branch, b.before)
          this.guard()
          runningBatch = true
          await g.run([plan.action, ...(plan.action === 'revert' ? ['--no-edit'] : []), ...plan.order], write)
          runningBatch = false
          b.after = await verifyBatch(g, b.before, b.branch, b.order.length)
        }
        await clean(g)
        if ((await g.line(['rev-parse', 'HEAD'])) !== b.after || (await currentBranch(g)) !== b.branch)
          throw Error(g.t('Unexpected branch or HEAD after operation.'))
        b.phase = 'done'
        await this.save(b)
        return b
      } catch (e) {
        try {
          if (runningBatch) await this.rememberConflict(b)
          else {
            b.phase = 'failed'
            await this.save(b)
          }
        } catch {
          throw Error(
            (e as Error).message +
              '\n' +
              g.t('The operation stopped. Verify the repository and backup at {0}.', b.ref)
          )
        }
        throw Error((e as Error).message + '\n' + g.t('Backup: {0}', b.ref))
      }
    })
  }
  async pending(b: Backup) {
    if (!b.paused?.identity || !(await this.matches(b))) return false
    return b.paused.identity === (await identity(this.git))
  }
  private async matches(b: Backup) {
    if (b.action === 'squash' || b.phase !== 'pending') return false
    const state = await markers(this.git)
    const marker = b.action === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD'
    if ([...state].some((name) => name !== marker && name !== 'sequencer')) return false
    if (state.has('sequencer')) {
      const dir = await this.git.line(['rev-parse', '--absolute-git-dir'])
      const head = await readFile(join(dir, 'sequencer', 'head'), 'utf8').catch(() => '')
      if (head.trim() !== b.before) return false
      const todo = await readFile(join(dir, 'sequencer', 'todo'), 'utf8').catch(() => '')
      const expected = b.action === 'revert' ? 'revert' : 'pick'
      const commands = todo.split('\n').filter((l) => l && !l.startsWith('#'))
      if (
        !commands.length ||
        commands.some((l) => {
          const [cmd, sha] = l.split(' ')
          return cmd !== expected || !sha || !b.order.some((id) => id.startsWith(sha))
        })
      )
        return false
    }
    if (state.has(marker)) return b.order.includes(await this.git.line(['rev-parse', '--verify', marker]))
    return state.has('sequencer')
  }
  async recover(ref: string, mode: 'continue' | 'abort' | 'restore') {
    const g = this.git
    return exclusive(g, async () => {
      this.guard()
      const entry = this.ledger.read().find((r) => r.ref === ref)
      if (!entry || !/^refs\/git-stave\/backups\/\d+-[0-9a-f]{8}$/.test(ref)) throw Error(g.t('Invalid backup'))
      const b = { ...entry }
      const head = await g.line(['rev-parse', 'HEAD'])
      if ((await currentBranch(g)) !== b.branch || (await g.line(['rev-parse', ref])) !== b.before)
        throw Error(g.t('Branch or backup changed.'))
      if (mode === 'restore') {
        if (!b.after || head !== b.after || b.phase !== 'done')
          throw Error(g.t('HEAD changed. Restore blocked to protect new commits.'))
        await clean(g)
        await collisions(g, [], b.before)
        if (b.action !== 'squash' && (await verifyBatch(g, b.before, b.branch, b.order.length)) !== head)
          throw Error(g.t('Unexpected branch or HEAD after operation.'))
        const result = 'refs/git-stave/results/' + ref.split('/').pop()
        if (await g.line(['for-each-ref', '--contains=' + head, '--format=%(refname)', 'refs/remotes']))
          throw Error(g.t('A remote-tracking ref contains the result. Restore blocked.'))
        await preserveResult(g, result, head)
        await clean(g)
        await checkPosition(g, b.branch, head)
        this.guard()
        // Never reset whichever branch happens to be current. A two-tree
        // checkout preserves local edits; only advance the named branch if it
        // still points to our recorded result. Never force a rollback on failure.
        try {
          if (b.action !== 'squash') await g.run(['read-tree', '-m', '-u', head, b.before], write)
          const [target, index] = await Promise.all([
            g.line(['rev-parse', b.before + '^{tree}']),
            g.line(['write-tree']),
          ])
          if (target !== index) throw Error(g.t('Tree mismatch. Original branch untouched.'))
          await checkPosition(g, b.branch, head)
          this.guard()
          await g.run(
            ['update-ref', '-m', 'git-stave: restore', 'refs/heads/' + b.branch, b.before, head],
            write
          )
        } catch (e) {
          throw Error(
            (e as Error).message +
              '\n' +
              g.t(
                'Restore interrupted. Check git status before proceeding. Both commits are retained at {0}.',
                ref + ' · ' + result
              )
          )
        }
        await checkPosition(g, b.branch, b.before)
        await clean(g)
        b.phase = 'restored'
      } else {
        if (!(await this.pending(b)) || !(await ancestor(g, b.before, head)))
          throw Error(g.t('No matching operation in progress.'))
        if (!b.paused || head !== b.paused.head)
          throw Error(g.t('Cannot verify the paused operation. Check git status.'))
        if (mode === 'abort' && head !== b.before)
          await preserveResult(g, 'refs/git-stave/partial/' + ref.split('/').pop() + '-' + short(head), head)
        await visibleIndex(g)
        await collisions(g, b.order, mode === 'abort' ? b.before : undefined)
        await verifyResolution(g, b.paused, mode)
        await checkPosition(g, b.branch, head)
        if (!(await this.pending(b)))
          throw Error(g.t('Cannot verify the paused operation. Check git status.'))
        this.guard()
        try {
          await g.run([b.action, '--' + mode], write)
        } catch (e) {
          // Do not turn the user's staged resolution into a new abort baseline
          // when a hook fails. Only a new sequencer step may replace it.
          if (
            mode === 'continue' &&
            (await this.matches(b)) &&
            (await g.line(['rev-parse', 'HEAD'])) !== head
          )
            await this.rememberConflict(b)
          throw e
        }
        delete b.paused
        if (mode === 'continue') {
          b.after = await verifyBatch(g, b.before, b.branch, b.order.length)
          b.phase = 'done'
        } else {
          await checkPosition(g, b.branch, b.before)
          b.phase = 'aborted'
        }
        await clean(g)
      }
      await this.save(b)
      return b
    })
  }
}
