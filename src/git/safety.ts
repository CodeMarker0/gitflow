import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pathName } from '../protocol'
import type { Git } from './cli'
import { currentBranch } from './history'

export interface Pause {
  head: string
  identity: string
  conflicts: string[]
  otherEntries: string
  originalIndex: string
  worktree: string
}

const hash = () => createHash('sha256')
const parts = (data: string) => data.split('\0').filter(Boolean)
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

export async function visibleIndex(g: Git) {
  // Keep only the status byte of each NUL-delimited record, even when a
  // path spans chunks. git status alone skips these files.
  let first = true
  for await (const chunk of g.stream(['ls-files', '-v', '-z'])) {
    let pos = 0
    while (pos < chunk.length) {
      const flag = chunk[pos]
      if (first && (flag === 83 || (flag >= 97 && flag <= 122)))
        throw Error(
          g.t(
            'Cannot verify files marked assume-unchanged or skip-worktree. Use a full checkout before writing.'
          )
        )
      const end = chunk.indexOf(0, pos)
      first = end !== -1
      if (!first) break
      pos = end + 1
    }
  }
  if (!first) throw Error(g.t('Incomplete Git record'))
}

export async function checkPosition(g: Git, branch: string, head: string) {
  const [current, tip] = await Promise.all([currentBranch(g), g.line(['rev-parse', 'HEAD'])])
  if (current !== branch || tip !== head)
    throw Error(g.t('Branch or HEAD changed. Review the repository again.'))
}

export async function verifyBatch(g: Git, before: string, branch: string, count: number) {
  const head = await g.line(['rev-parse', 'HEAD'])
  const rows = (
    await g.line(['rev-list', '--first-parent', '--parents', '--max-count=' + count, head, '--'])
  ).split('\n')
  if (
    rows.length !== count ||
    rows.some((row) => row.split(' ').length !== 2) ||
    rows.at(-1)?.split(' ')[1] !== before
  )
    throw Error(g.t('Unexpected branch or HEAD after operation.'))
  await checkPosition(g, branch, head)
  return head
}

// Identical SHAs do not establish ownership: the user could have aborted the
// original operation and started the same command again from a terminal.
export async function identity(g: Git) {
  const dir = await g.line(['rev-parse', '--absolute-git-dir'])
  const state = hash().update(dir)
  for (const key of [
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'sequencer/head',
    'sequencer/todo',
    'sequencer/opts',
    'sequencer/abort-safety',
  ]) {
    const path = join(dir, key)
    try {
      const s = await lstat(path, { bigint: true })
      if (!s.isFile() || s.size > 8_000_000n)
        throw Error(g.t('Cannot verify the paused operation. Check git status.'))
      state
        .update([key, s.dev, s.ino, s.birthtimeNs, s.ctimeNs, s.mtimeNs, s.size].join(':'))
        .update(await readFile(path))
    } catch (e) {
      if (!missing(e)) throw e
    }
  }
  return state.digest('hex')
}

async function indexState(g: Git, allowed?: string[]) {
  // ls-files emits either one stage-0 entry or the unmerged stages for a
  // given path. Retain only paths that were actually in conflict.
  const exceptions = new Set(allowed)
  const unmerged = new Set<string>()
  const original = hash(),
    rest = hash()
  for await (const [row] of g.records(['ls-files', '--stage', '-z'], 1)) {
    const pos = row.indexOf('\t')
    const path = row.slice(pos + 1)
    if (pos < 1 || path.includes('\uFFFD'))
      throw Error(g.t('Cannot verify the paused operation. Check git status.'))
    original.update(row).update('\0')
    if (row[pos - 1] !== '0') {
      if (!pathName.safeParse(path).success)
        throw Error(g.t('Cannot verify the paused operation. Check git status.'))
      unmerged.add(path)
    } else if (!exceptions.has(path)) rest.update(row).update('\0')
  }
  return { conflicts: [...unmerged], originalIndex: original.digest('hex'), otherEntries: rest.digest('hex') }
}

// Compare contents, not only timestamps. Never follow a conflicted symlink.
async function conflictFiles(g: Git, paths: string[]) {
  const result = hash()
  for (const path of paths) {
    if (!pathName.safeParse(path).success)
      throw Error(g.t('Cannot verify the paused operation. Check git status.'))
    const file = join(g.cwd, path)
    result.update(path).update('\0')
    const s = await lstat(file).catch((e) => {
      if (!missing(e)) throw e
    })
    if (!s) {
      result.update('absent')
      continue
    }
    result.update(String(s.mode)).update('\0')
    if (s.isSymbolicLink()) result.update(await readlink(file, { encoding: 'buffer' }))
    else if (s.isFile()) {
      const content = hash()
      for await (const buf of createReadStream(file)) content.update(buf)
      result.update(content.digest())
    } else throw Error(g.t('Cannot verify the paused operation. Check git status.'))
  }
  return result.digest('hex')
}

export async function capturePause(g: Git): Promise<Pause> {
  const [head, index, id] = await Promise.all([g.line(['rev-parse', 'HEAD']), indexState(g), identity(g)])
  const worktree = await conflictFiles(g, index.conflicts)
  return { head, ...index, identity: id, worktree }
}

export async function verifyResolution(g: Git, paused: Pause, mode: 'abort' | 'continue') {
  const [index, others, modified] = await Promise.all([
    indexState(g, paused.conflicts),
    g.run(['ls-files', '--others', '--exclude-standard', '-z']),
    g.run(['diff-files', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', '--']),
  ])
  if (index.otherEntries !== paused.otherEntries)
    throw Error(g.t('Protecting unrelated changes. Move them aside before continuing or aborting.'))
  if (others) throw Error(g.t('Move untracked files to safety before continuing or aborting.'))
  if (mode === 'continue' && index.conflicts.length)
    throw Error(g.t('Stage all conflict resolutions before continuing.'))
  const unresolved = new Set(index.conflicts)
  if (parts(modified).some((path) => !unresolved.has(path)))
    throw Error(g.t('Unstaged edits found. Save and stage only your conflict resolutions.'))
  if (
    mode === 'abort' &&
    (index.originalIndex !== paused.originalIndex ||
      (await conflictFiles(g, paused.conflicts)) !== paused.worktree)
  )
    throw Error(g.t('Conflict files have changed. Back up your edits before aborting manually in Git.'))
}
