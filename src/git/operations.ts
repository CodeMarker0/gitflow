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
  paused?: { head: string; paths: string[] }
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
  if (locks.has(common)) throw Error(g.t('A write is already in progress.', '已有写操作进行中。'))
  locks.add(common)
  try {
    const path = join(common, 'gitflow-write.lock')
    const file = await open(path, 'wx').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'EEXIST')
        throw Error(
          g.t(
            'Repository locked. Check other windows and gitflow-write.lock.',
            '仓库正在使用中，请检查其他窗口和 gitflow-write.lock。'
          )
        )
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
  if ((await markers(g)).size)
    throw Error(g.t('Finish the active Git operation first.', '请先完成正在进行的 Git 操作。'))
  if (await g.run(['status', '--porcelain=v1', '--ignore-submodules=none', '--untracked-files=all', '-z']))
    throw Error(
      g.t(
        'Commit or stash all changes, including untracked files, first.',
        '请先提交或贮藏工作区、暂存区及未跟踪文件。'
      )
    )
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
    throw Error(
      g.t('An ignored file may be overwritten. Move it first.', '操作可能覆盖忽略文件，请先移走该文件。')
    )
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
      throw Error(
        g.t(
          'Cannot verify the local range. Check tracking branch and remote history.',
          '无法确认本地提交边界，请检查上游及远端跟踪历史。'
        )
      )
    if (await g.line(['for-each-ref', '--contains=' + first.id, '--format=%(refname)', 'refs/remotes']))
      throw Error(g.t('A remote-tracking ref contains this range.', '远端跟踪引用已包含该提交范围。'))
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
    throw Error(g.t('Check out a local branch first.', '请先检出本地分支。'))
  if (m.shallow)
    throw Error(
      g.t('Cannot establish safe ancestry in a shallow repository.', '浅克隆无法确认完整祖先关系，禁止写入。')
    )
  await clean(g)
  const selected = await items(g, ids, signal)
  if (selected.some((c) => c.parents.length > 1))
    throw Error(
      g.t('Merge selected. Specify a mainline manually in Git.', '包含合并提交，请在 Git 中手动指定主线。')
    )
  let order: string[] = [],
    replay: string[] = [],
    message = ''
  if (action === 'squash') {
    const chain = linearOrder(selected)
    if (!chain || chain.length < 2 || !chain[0].parents.length)
      throw Error(
        g.t('Select at least two consecutive non-root commits.', '请选择至少两条连续且不含根提交的普通提交。')
      )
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
        g.t(
          'Range must lie on the current first-parent chain without later merges (max 500 replays).',
          '所选范围必须在当前分支第一父链，后续不能含合并，最多重放 500 条。'
        )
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
          action === 'revert' ? 'Not on this branch: ' : 'Already reachable from HEAD: ',
          action === 'revert' ? '当前分支不含以下提交：' : '当前分支已经包含：'
        ) + [...wanted].map(short).join(', ')
      )
    if (action === 'cherry-pick') order.reverse()
    await collisions(g, order)
  }
  signal?.throwIfAborted()
  return { action, order, head: m.head, branch: m.branch, replay, message }
}
const write = { write: true, env: { GIT_EDITOR: 'true' } }
async function squash(g: Git, plan: Plan, message: string) {
  if (!message.trim() || message.includes('\0'))
    throw Error(g.t('Enter a commit message.', '请输入提交信息。'))
  const [first, last] = await items(g, [plan.order[0], plan.order.at(-1)!])
  const base = first.parents[0]
  const directory = await mkdtemp(join(tmpdir(), 'gitflow-squash-'))
  const path = join(directory, 'work')
  const temp = new Git(path, g.bin, g.zh)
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
        throw Error(
          g.t(
            'Replayed tree or parent differs. Original branch untouched.',
            '重放树或父提交不一致，原分支未更新。'
          )
        )
      parent = tip
    }
    await clean(temp)
    if (
      (await g.line(['rev-parse', parent + '^{tree}'])) !==
      (await g.line(['rev-parse', plan.head + '^{tree}']))
    )
      throw Error('Tree mismatch')
    const fresh = await prepare(g, 'squash', plan.order)
    if (fresh.head !== plan.head || fresh.branch !== plan.branch)
      throw Error(g.t('HEAD changed during replay.', '重放期间 HEAD 已改变。'))
    await g.run(
      ['update-ref', '-m', 'gitflow: squash', 'refs/heads/' + plan.branch, parent, plan.head],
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
    readonly ledger: Ledger
  ) {}
  async preview(action: Action, ids: string[], signal?: AbortSignal) {
    const info = await prepare(this.git, action, ids, signal)
    const token = randomUUID()
    const plan = { ...info, token, backup: 'refs/gitflow/backups/' + Date.now() + '-' + token.slice(0, 8) }
    this.plans.clear()
    this.plans.set(token, structuredClone(plan))
    return plan
  }
  private async save(b: Backup) {
    const entries = this.ledger.read().filter((r) => r.ref !== b.ref)
    await this.ledger.write([b, ...entries])
  }
  private async rememberConflict(b: Backup) {
    if (!(await this.pending(b))) {
      b.phase = 'failed'
    } else {
      const head = await this.git.line(['rev-parse', 'HEAD'])
      // The sequencer has staged its clean changes and marked conflicted paths.
      // Only these paths may be resolved by a later Continue or Abort.
      const paths = (
        await this.git.run(['diff', '--cached', '--name-only', '--no-renames', '-z', head, '--'])
      )
        .split('\0')
        .filter(Boolean)
      b.paused = { head, paths }
    }
    await this.save(b)
  }
  async execute(token: string, message: string) {
    const g = this.git
    const plan = this.plans.get(token)
    this.plans.delete(token)
    if (!plan) throw Error(g.t('Expired preview. Review again.', '预览已失效，请重新检查。'))
    return exclusive(g, async () => {
      const check = await prepare(g, plan.action, plan.order)
      if (
        check.head !== plan.head ||
        check.branch !== plan.branch ||
        check.order.join() !== plan.order.join() ||
        check.replay.join() !== plan.replay.join()
      )
        throw Error(
          g.t('HEAD or selected range changed. Review again.', 'HEAD 或所选范围已变化，请重新预览。')
        )
      const b: Backup = {
        ref: plan.backup,
        order: plan.order,
        before: plan.head,
        branch: plan.branch,
        action: plan.action,
        phase: 'pending',
      }
      await g.run(['update-ref', b.ref, b.before, '0'.repeat(b.before.length)], write)
      await this.save(b)
      try {
        if (plan.action === 'squash') b.after = await squash(g, plan, message)
        else {
          await clean(g)
          if ((await g.line(['rev-parse', 'HEAD'])) !== b.before || (await currentBranch(g)) !== b.branch)
            throw Error(g.t('Branch changed before execution.', '执行前分支已改变。'))
          await g.run([plan.action, ...(plan.action === 'revert' ? ['--no-edit'] : []), ...plan.order], write)
          b.after = await g.line(['rev-parse', 'HEAD'])
        }
        await clean(g)
        if ((await g.line(['rev-parse', 'HEAD'])) !== b.after || (await currentBranch(g)) !== b.branch)
          throw Error(g.t('Unexpected branch or HEAD after operation.', '操作后分支或 HEAD 异常。'))
        b.phase = 'done'
        await this.save(b)
        return b
      } catch (e) {
        await this.rememberConflict(b)
        throw Error((e as Error).message + '\n' + g.t('Backup: ', '备份：') + b.ref)
      }
    })
  }
  async pending(b: Backup) {
    if (b.action === 'squash' || b.phase !== 'pending') return false
    const state = await markers(this.git)
    const marker = b.action === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD'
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
      const entry = this.ledger.read().find((r) => r.ref === ref)
      if (!entry || !/^refs\/gitflow\/backups\/\d+-[0-9a-f]{8}$/.test(ref)) throw Error('Invalid backup')
      const b = { ...entry }
      const head = await g.line(['rev-parse', 'HEAD'])
      if ((await currentBranch(g)) !== b.branch || (await g.line(['rev-parse', ref])) !== b.before)
        throw Error(g.t('Branch or backup changed.', '分支或备份已改变。'))
      if (mode === 'restore') {
        if (!b.after || head !== b.after || b.phase !== 'done')
          throw Error(
            g.t(
              'HEAD changed. Restore blocked to protect new commits.',
              'HEAD 已改变，为保护新提交，禁止恢复。'
            )
          )
        await clean(g)
        await collisions(g, [], b.before)
        await g.run(
          ['update-ref', 'refs/gitflow/results/' + ref.split('/').pop(), head, '0'.repeat(head.length)],
          write
        )
        await g.run(['reset', '--keep', b.before], write)
        if ((await g.line(['rev-parse', 'HEAD'])) !== b.before) throw Error('Restore verification failed')
        await clean(g)
        b.phase = 'restored'
      } else {
        if (!(await this.pending(b)) || !(await ancestor(g, b.before, head)))
          throw Error(g.t('No matching operation in progress.', '未检测到对应的操作。'))
        if (!b.paused || head !== b.paused.head)
          throw Error(
            g.t(
              'Cannot verify the paused operation. Check git status.',
              '无法核实暂停时的状态，请检查 git status。'
            )
          )
        const affected = new Set(b.paused.paths)
        for (const side of [['--cached'], []]) {
          const changes = (
            await g.run(['diff', ...side, '--name-only', '--no-renames', '-z', head, '--'])
          ).split('\0')
          if (changes.some((p) => p && !affected.has(p)))
            throw Error(
              g.t(
                'Protecting unrelated changes. Move them aside before continuing or aborting.',
                '发现无关改动，请先单独保留这些改动，再继续或中止。'
              )
            )
        }
        const unresolved = await g.run(['ls-files', '-u', '-z'])
        if (mode === 'continue' && unresolved)
          throw Error(g.t('Stage all conflict resolutions before continuing.', '请先解决所有冲突并暂存。'))
        try {
          await g.run([b.action, '--' + mode], write)
        } catch (e) {
          // A successful step may stop at another conflict. Record its new paths.
          if (await this.pending(b)) await this.rememberConflict(b)
          throw e
        }
        delete b.paused
        if (mode === 'continue') {
          b.after = await g.line(['rev-parse', 'HEAD'])
          b.phase = 'done'
        } else {
          if ((await g.line(['rev-parse', 'HEAD'])) !== b.before)
            throw Error(
              g.t(
                'Abort did not restore the original HEAD. Check git status.',
                '中止后未回到原 HEAD，请检查 git status。'
              )
            )
          b.phase = 'aborted'
        }
      }
      await this.save(b)
      return b
    })
  }
}
