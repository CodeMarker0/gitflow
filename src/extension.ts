import { localeFor, translate, type Message } from './i18n'
import * as v from 'vscode'
import { randomBytes, createHash } from 'node:crypto'
import { basename, relative, sep, resolve, dirname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { pathName } from './protocol'
import { Git } from './git/cli'
import { Operations, type Backup } from './git/operations'
import { metadata, history, authors } from './git/history'
import { patch } from './git/review'
import { savePatch } from './git/export'
import { summarize } from './summary'
import { Inspection } from './git/inspection'
import { blame, type Attribution } from './git/blame'
import { relative as ago } from './time'
import { envelope, type Target, type Meta, type Response, type Change } from './protocol'

interface NativeRepo {
  rootUri: v.Uri
  state: { HEAD?: { commit?: string; name?: string }; onDidChange: v.Event<void> }
}
interface API {
  git: { path: string }
  repositories: NativeRepo[]
  onDidOpenRepository: v.Event<NativeRepo>
  onDidCloseRepository: v.Event<NativeRepo>
}
const locale = localeFor(v.env.language)
const t = (message: Message, ...args: (string | number)[]) => translate(locale, message, ...args)
const error = (e: unknown) => (e instanceof Error ? e.message : String(e))
// Git for Windows reports long directory names even when the workspace was
// opened via an 8.3 alias. Expand directories only, never follow a file symlink.
function directory(path: string) {
  if (process.platform === 'win32' && /~\d+(?:[\\/]|$)/.test(path)) {
    try {
      return realpathSync.native(path)
    } catch {
      /* Directory may have just been closed. */
    }
  }
  return resolve(path)
}
const keyOf = (path: string) =>
  createHash('sha256')
    .update(process.platform === 'win32' ? directory(path).toLowerCase() : directory(path))
    .digest('hex')
    .slice(0, 24)
const command = 'gitStave.'
const here = (cwd: string, file: string) => relative(cwd, file).split(sep).join('/')
const trust = () => {
  if (!v.workspace.isTrusted) throw Error(t('Trust the workspace to run Git.'))
}

// VSIX and CLI installations can skip VS Code's automatic walkthrough.
async function welcome(context: v.ExtensionContext, graphOpen: () => boolean) {
  const { globalState, extension } = context
  // Hot installs can resolve package.nls strings in English even in a Chinese window.
  await v.commands.executeCommand('setContext', 'gitStave.welcomeLocale', locale)
  if (globalState.get<boolean>('welcomeShown')) return
  await globalState.update('welcomeShown', true)
  const settings = v.workspace.getConfiguration('workbench.welcomePage.walkthroughs')
  if (!settings.get('openOnInstall', true) || graphOpen()) return
  await v.commands.executeCommand('workbench.action.openWalkthrough', extension.id + '#welcome-' + locale)
}

export function activate(context: v.ExtensionContext) {
  const { subscriptions } = context
  const brand: string = context.extension.packageJSON.displayName
  let api: API | undefined
  let ready = false
  let panel: v.WebviewPanel | undefined, initial: Target | undefined
  const repos = new Map<string, Git>()
  const managers = new Map<string, Operations>()
  function manager(root: string, g: Git) {
    const key = 'backups.' + root
    if (!managers.has(root))
      managers.set(
        root,
        new Operations(
          g,
          {
            read: () => context.workspaceState.get<Backup[]>(key, []),
            write: (b) => context.workspaceState.update(key, b),
          },
          () => {
            trust()
            if (repos.get(root) !== g) throw Error(t('Repository closed'))
            for (const doc of [...v.workspace.textDocuments, ...v.workspace.notebookDocuments]) {
              if (!doc.isDirty || doc.uri.scheme !== 'file') continue
              const path = here(g.cwd, directory(doc.uri.fsPath))
              if (path !== '..' && !path.startsWith('../') && !/^[A-Za-z]:/.test(path))
                throw Error(t('Save or move unsaved changes in this repository before writing.'))
            }
          }
        )
      )
    return managers.get(root)!
  }
  const states = new Map<string, Meta>()
  // Start only for a known, trusted repo when creating a panel. Git's process
  // startup can overlap loading the Webview script and font. Never reuse across refreshes.
  let warm:
    { git: Git; controller: AbortController; start: number; data: Promise<Meta | undefined> } | undefined
  function discardWarm() {
    warm?.controller.abort()
    warm = undefined
  }
  async function initialMetadata(g: Git, signal: AbortSignal) {
    const candidate = warm
    if (!candidate || candidate.git !== g || Date.now() - candidate.start > 2000) {
      discardWarm()
      return metadata(g, signal)
    }
    const abort = () => candidate.controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const data = await candidate.data
      signal.throwIfAborted()
      if (data && !candidate.controller.signal.aborted) return data
      return metadata(g, signal)
    } finally {
      signal.removeEventListener('abort', abort)
      if (warm === candidate) warm = undefined
    }
  }
  let activeInspection: { root: string; session: Inspection } | undefined
  const changeKey = (f: Change) =>
    JSON.stringify([f.tip, f.base, f.path, f.old, f.status, f.add, f.del, f.submodule])
  const jobs = new Map<number, AbortController>()
  let files = new Set<string>()
  const cancel = () => {
    discardWarm()
    for (const job of jobs.values()) job.abort()
    jobs.clear()
  }
  const send = (res: Response, id = 0) => panel?.webview.postMessage({ id, res })
  const remember = (path: string) => {
    const key = keyOf(path)
    if (!repos.has(key)) repos.set(key, new Git(directory(path), api?.git.path, locale))
    return key
  }
  function locate(uri: v.Uri) {
    const file = join(directory(dirname(uri.fsPath)), basename(uri.fsPath))
    const entry = [...repos.entries()]
      .filter(([, g]) => {
        const p = here(g.cwd, file)
        return p !== '..' && !p.startsWith('../') && !/^[A-Za-z]:/.test(p)
      })
      .sort((a, b) => b[1].cwd.length - a[1].cwd.length)[0]
    if (!entry) throw Error(t('Open a file in a Git repository.'))
    return { repo: entry[0], g: entry[1], path: here(entry[1].cwd, file) }
  }
  async function discover() {
    trust()
    api ??= (await v.extensions.getExtension('vscode.git')?.activate())?.getAPI(1)
    for (const r of api?.repositories ?? []) remember(r.rootUri.fsPath)
    for (const dir of v.workspace.workspaceFolders ?? []) {
      if (dir.uri.scheme !== 'file' || repos.has(keyOf(dir.uri.fsPath))) continue
      try {
        remember(await new Git(dir.uri.fsPath, api?.git.path, locale).line(['rev-parse', '--show-toplevel']))
      } catch (e) {
        if (!error(e).includes('not a git repository')) throw e
      }
    }
  }
  async function init(id = 0, target?: Target) {
    const owner = panel
    await discover()
    if (panel !== owner) return
    send(
      { type: 'init', locale, repos: [...repos].map(([key, g]) => ({ key, name: basename(g.cwd) })), target },
      id
    )
  }

  // VS Code owns the open document text. Keep only the ability to fetch an
  // explicitly reviewed blob, never a second copy of up to 50 large files.
  const docs = new Map<string, () => Promise<string>>()
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider('git-stave-blob', {
      provideTextDocumentContent: (uri) => docs.get(uri.toString())?.() ?? '',
    }),
    v.workspace.onDidCloseTextDocument((doc) => docs.delete(doc.uri.toString()))
  )
  async function editor(g: Git, f: Change, signal: AbortSignal) {
    const blob = (rev: string | null, file: string, side: string) => {
      const uri = v.Uri.from({
        scheme: 'git-stave-blob',
        path: '/' + file,
        query: keyOf(g.cwd) + '-' + (rev ?? 'empty') + side,
      })
      const fetch = async () => {
        const text = rev ? await g.run(['cat-file', 'blob', rev + ':' + file], { max: 8000000, signal }) : ''
        if (text.includes('\0')) throw Error(t('Binary content'))
        return text
      }
      if (docs.size >= 50) docs.delete(docs.keys().next().value!)
      docs.set(uri.toString(), fetch)
      return uri
    }
    if (f.submodule || f.add < 0) throw Error(t('Use the in-panel patch for submodules or binary files.'))
    const left = blob(f.status === 'A' ? null : f.base, f.old, 'left')
    const right = blob(f.status === 'D' ? null : f.tip, f.path, 'right')
    signal.throwIfAborted()
    await v.commands.executeCommand(
      'vscode.diff',
      left,
      right,
      basename(f.path) + ' · ' + f.tip.slice(0, 8),
      { preview: true }
    )
  }

  async function handle(raw: unknown) {
    const msg = envelope.safeParse(raw)
    if (!msg.success) return
    const { id, root, req } = msg.data
    if (req.op === 'cancel') {
      jobs.get(req.key)?.abort()
      return
    }
    const ctl = new AbortController(),
      signal = ctl.signal
    jobs.get(id)?.abort()
    jobs.set(id, ctl)
    const emit = (res: Response) => {
      if (!signal.aborted) send(res, id)
    }
    try {
      trust()
      if (req.op === 'init') {
        const target = initial
        initial = undefined
        await init(id, target)
        signal.throwIfAborted()
        ready = true
        if (initial) {
          const next = initial
          initial = undefined
          await init(0, next)
        }
        return
      }
      const g = repos.get(root)
      if (!g) throw Error(t('Repository closed'))
      if (req.op === 'meta') {
        const meta = await initialMetadata(g, signal)
        signal.throwIfAborted()
        states.clear()
        states.set(root, meta)
        activeInspection = { root, session: new Inspection(g) }
        return emit({ type: 'meta', meta })
      }
      const m = states.get(root)
      if (!m || activeInspection?.root !== root) throw Error(t('Refresh repository'))
      const inspection = activeInspection.session
      switch (req.op) {
        case 'authors':
          return emit({ type: 'authors', names: await authors(g, m, signal) })
        case 'log':
          return await history(g, m, req, signal, emit)
        case 'review': {
          const data = await inspection.review(req.ids, req.parent, signal)
          signal.throwIfAborted()
          files = new Set(data.files.map((f) => root + changeKey(f)))
          return emit({ type: 'review', data })
        }
        case 'diff':
        case 'editor': {
          if (!files.has(root + changeKey(req.file))) throw Error(t('Reselect the commit.'))
          if (req.op === 'diff')
            return emit({ type: 'diff', ...(await inspection.diff(req.file, req.ignore, req.large, signal)) })
          await editor(g, req.file, signal)
          break
        }
        case 'copy':
          await v.env.clipboard.writeText(req.text)
          return emit({ type: 'notice', text: t('Copied'), refresh: false })
        case 'patch': {
          const uri = await v.window.showSaveDialog({
            defaultUri: v.Uri.file(g.cwd + '/changes.patch'),
            filters: { [t('Patch')]: ['patch'] },
          })
          if (uri) {
            if (
              uri.scheme !== 'file' ||
              v.workspace.textDocuments.some((d) => d.isDirty && d.uri.toString() === uri.toString())
            )
              throw Error(t('Choose a new patch file. Existing files and Git metadata are protected.'))
            const bytes = await patch(g, req.ids, signal)
            signal.throwIfAborted()
            trust()
            await savePatch(g, uri.fsPath, bytes)
          }
          break
        }
        case 'plan': {
          const plan = await manager(root, g).preview(req.action, req.ids, signal)
          if (plan.head !== m.head || plan.branch !== m.branch)
            throw Error(t('Branch or HEAD changed. Review the repository again.'))
          const data = await inspection.review(req.ids, 0, signal)
          return emit({ type: 'plan', plan, summary: summarize(plan, data) })
        }
        case 'apply': {
          const op = manager(root, g)
          const info = op.describe(req.token)
          const action =
            info.action === 'cherry-pick' ? 'Cherry-pick' : info.action === 'squash' ? 'Squash' : 'Revert'
          const label = t('Confirm {0}', action)
          const ok = await v.window.showWarningMessage(
            t('Apply {0} to {1} ({2})?', action, info.branch, info.head.slice(0, 10)),
            { modal: true, detail: g.cwd + '\n' + t('Selected commits · {0}', info.count) },
            label
          )
          if (ok !== label) return emit({ type: 'notice', text: t('Cancelled'), refresh: false })
          signal.throwIfAborted()
          trust()
          try {
            const b = await v.window.withProgress(
              {
                location: v.ProgressLocation.Notification,
                title: brand + ' · ' + t('Updating branch'),
              },
              () => op.execute(req.token, req.message)
            )
            const result = b.action + ' · ' + b.before.slice(0, 10) + ' → ' + b.after!.slice(0, 10)
            return emit({ type: 'notice', text: result, refresh: true, head: b.after })
          } catch (e) {
            const record = op.ledger.read()[0]
            if (record && (await op.pending(record))) {
              const label = t('Manage conflicts')
              void v.window
                .showWarningMessage(t('Git paused. Resolve and stage conflicts before continuing.'), label)
                .then((s) => {
                  if (s === label) void recover(root).catch((e) => v.window.showErrorMessage(error(e)))
                })
            }
            throw e
          }
        }
        case 'manage':
          await recover(root)
          return emit({ type: 'notice', text: '', refresh: true })
      }
      emit({ type: 'notice', text: '', refresh: false })
    } catch (e) {
      emit({ type: 'error', message: error(e) })
    } finally {
      if (jobs.get(id) === ctl) jobs.delete(id)
    }
  }

  function open(target?: Target) {
    if (panel) {
      panel.reveal()
      if (target) {
        if (ready) void init(0, target).catch((e) => send({ type: 'error', message: error(e) }))
        else initial = target
      }
      return
    }
    initial = target
    const dir = v.Uri.joinPath(context.extensionUri, 'dist')
    const p = (panel = v.window.createWebviewPanel('gitStave.graph', brand, v.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [dir],
      retainContextWhenHidden: true,
    }))
    p.iconPath = v.Uri.joinPath(context.extensionUri, context.extension.packageJSON.icon)
    const git = target ? repos.get(target.repo) : repos.values().next().value
    if (git && v.workspace.isTrusted) {
      const controller = new AbortController()
      warm = {
        git,
        controller,
        start: Date.now(),
        data: metadata(git, controller.signal).catch(() => undefined),
      }
    }
    const w = p.webview
    const nonce = randomBytes(18).toString('hex')
    const uri = (file: string) => w.asWebviewUri(v.Uri.joinPath(dir, file)).toString()
    const listener = w.onDidReceiveMessage(handle)
    p.onDidDispose(() => {
      listener.dispose()
      cancel()
      states.clear()
      files.clear()
      activeInspection = undefined
      managers.clear()
      ready = false
      panel = undefined
    })
    w.html =
      '<!DOCTYPE html><html lang="' +
      locale +
      '"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; font-src ' +
      w.cspSource +
      '; style-src ' +
      w.cspSource +
      " 'unsafe-inline'; script-src 'nonce-" +
      nonce +
      '\'"><link rel="stylesheet" href="' +
      uri('style.css') +
      '"></head><body><div id="app"></div><script type="module" nonce="' +
      nonce +
      '" src="' +
      uri('ui.js') +
      '"></script></body></html>'
  }
  subscriptions.push({ dispose: () => panel?.dispose() })
  const register = (name: string, run: (uri?: v.Uri) => unknown) =>
    subscriptions.push(
      v.commands.registerCommand(command + name, async (uri) => {
        try {
          await run(uri)
        } catch (e) {
          void v.window.showErrorMessage(brand + ' · ' + error(e))
        }
      })
    )
  async function recover(key?: string) {
    await discover()
    const root =
      key ??
      (repos.size === 1
        ? [...repos.keys()][0]
        : (await v.window.showQuickPick([...repos].map(([key, g]) => ({ key, label: g.cwd }))))?.key)
    if (!root) return
    const g = repos.get(root)
    if (!g) throw Error(t('Repository closed'))
    const op = manager(root, g)
    const entries = op.ledger.read()
    if (!entries.length) {
      void v.window.showInformationMessage(t('No Git Stave backups in this workspace.'))
      return
    }
    const phases: Record<Backup['phase'], string> = {
      pending: t('Pending'),
      done: t('Completed'),
      aborted: t('Aborted'),
      failed: t('Failed'),
      restored: t('Restored'),
    }
    const pick = await v.window.showQuickPick(
      entries.map((b) => ({
        label: b.branch + ' · ' + b.action + ' · ' + phases[b.phase],
        description: b.before.slice(0, 10) + (b.after ? ' → ' + b.after.slice(0, 10) : ''),
        detail: b.ref,
        b,
      })),
      { title: t('Recovery & backups') }
    )
    if (!pick) return
    const b = pick.b
    const pending = await op.pending(b)
    const choices = pending
      ? (['conflicts', 'continue', 'abort'] as const)
      : b.phase === 'done'
        ? (['restore'] as const)
        : ([] as const)
    if (!choices.length) {
      void v.window.showInformationMessage(
        t(
          b.phase === 'pending'
            ? 'Unverified operation. Inspect git status and the backup at {0}.'
            : 'No active operation. Backup retained at {0}',
          b.ref
        )
      )
      return
    }
    const labels = {
      conflicts: t('Open unresolved files'),
      continue: t('Continue'),
      abort: t('Abort the verified operation'),
      restore: t('Restore original HEAD'),
    }
    const answer = await v.window.showQuickPick(
      choices.map((mode) => ({ mode, label: labels[mode] })),
      { title: pick.label }
    )
    if (!answer) return
    if (answer.mode === 'conflicts') {
      const conflicts = (await g.run(['diff', '--name-only', '--diff-filter=U', '-z', '--']))
        .split('\0')
        .filter((p) => pathName.safeParse(p).success)
      if (conflicts.length) {
        const path = await v.window.showQuickPick(conflicts, { title: labels.conflicts })
        if (path)
          await v.window.showTextDocument(v.Uri.joinPath(v.Uri.file(g.cwd), ...path.split('/')), {
            preview: true,
          })
      } else await v.commands.executeCommand('workbench.view.scm')
      return
    }
    const label = answer.label
    if (
      (await v.window.showWarningMessage(
        label + ' · ' + b.branch,
        {
          modal: true,
          detail:
            g.cwd +
            '\n' +
            b.ref +
            '\n' +
            (answer.mode === 'restore'
              ? b.after?.slice(0, 10) + ' → ' + b.before.slice(0, 10)
              : b.action + ' · ' + t('Selected commits · {0}', b.order.length)),
        },
        label
      )) !== label
    )
      return
    trust()
    await op.recover(b.ref, answer.mode)
    send({ type: 'refresh' })
    void v.window.showInformationMessage(brand + ' · ' + label + ' ✓')
  }
  register('recover', () => recover())
  register('open', () => open())
  const status = v.window.createStatusBarItem('commitGraph', v.StatusBarAlignment.Left, 10)
  status.name = brand
  status.text = brand
  status.command = command + 'open'
  status.tooltip = t('Open Commit Graph')
  status.accessibilityInformation = { label: brand + ' · ' + status.tooltip, role: 'button' }
  subscriptions.push(status)
  status.show()
  void welcome(context, () => !!panel).catch((e) => console.warn(brand, error(e)))
  register('history', async (uri) => {
    await discover()
    const file = uri ?? v.window.activeTextEditor?.document.uri
    if (file) {
      const { repo, path } = locate(file)
      open({ repo, path })
    } else open()
  })

  let pending: AbortController | undefined, timer: NodeJS.Timeout | undefined, last: v.TextEditor | undefined
  let hoverInfo: { uri: string; line: number; hover: v.MarkdownString } | undefined
  subscriptions.push(
    v.languages.registerHoverProvider(
      { scheme: 'file' },
      {
        provideHover(doc, pos) {
          if (hoverInfo && hoverInfo.uri === doc.uri.toString() && hoverInfo.line === pos.line)
            return new v.Hover(hoverInfo.hover)
        },
      }
    )
  )
  const decoration = v.window.createTextEditorDecorationType({
    after: { color: new v.ThemeColor('descriptionForeground'), margin: '0 0 0 3em', fontStyle: 'italic' },
  })
  const active = () => {
    const opt = v.workspace.getConfiguration('gitStave').get<string>('inlineBlame', 'auto')
    return (
      opt === 'on' ||
      (opt === 'auto' && !v.workspace.getConfiguration('git').get('blame.editorDecoration.enabled', false))
    )
  }
  let cache:
    { file: string; version: number; first: number; last: number; rows: Map<number, Attribution> } | undefined
  async function lookup(ed: v.TextEditor, signal: AbortSignal) {
    trust()
    const doc = ed.document,
      ln = ed.selection.active.line + 1,
      version = doc.version
    if (doc.isDirty) throw Error(t('Save the file before tracing this line.'))
    if (doc.lineCount > 150000 || doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > 6000000)
      throw Error(t('File too large for line attribution.'))
    if (!doc.lineAt(ln - 1).text.trim()) throw Error(t('Choose a non-blank line.'))
    const { path, repo, g } = locate(doc.uri)
    const file = doc.uri.toString()
    if (!cache || cache.file !== file || cache.version !== version || cache.first > ln || cache.last < ln) {
      const first = Math.max(1, ln - 20),
        end = Math.min(ln + 20, doc.lineCount - (doc.lineAt(doc.lineCount - 1).range.isEmpty ? 1 : 0))
      const rows = await blame(g, path, first, end, signal)
      signal.throwIfAborted()
      cache = { file, version, first, last: end, rows }
    }
    const item = cache.rows.get(ln)
    if (
      !item ||
      doc.version !== version ||
      doc.isDirty ||
      ed.selection.active.line !== ln - 1 ||
      ed !== v.window.activeTextEditor
    )
      throw Error(t('Line is uncommitted or changed.'))
    return { item, repo, ln }
  }
  function schedule() {
    clearTimeout(timer)
    pending?.abort()
    hoverInfo = undefined
    if (last && !last.document.isClosed) last.setDecorations(decoration, [])
    const ed = (last = v.window.activeTextEditor)
    if (!active() || !ed || ed.document.uri.scheme !== 'file' || !v.workspace.isTrusted) return
    const ctl = (pending = new AbortController())
    timer = setTimeout(async () => {
      try {
        const { item, ln } = await lookup(ed, ctl.signal)
        if (ctl.signal.aborted) return
        const hover = new v.MarkdownString()
        hover.appendText(item.author + ' · ' + item.title + '\n\n')
        hover.appendMarkdown('[' + t('Show in commit graph') + '](command:gitStave.line)')
        hover.isTrusted = { enabledCommands: ['gitStave.line'] }
        hoverInfo = { uri: ed.document.uri.toString(), line: ln - 1, hover }
        const end = ed.document.lineAt(ln - 1).range.end
        ed.setDecorations(decoration, [
          {
            range: new v.Range(end, end),
            renderOptions: {
              after: {
                contentText: item.author + ' · ' + ago(item.date, locale) + ' · ' + item.title.slice(0, 120),
              },
            },
          },
        ])
      } catch {
        /* Inline blame stays quiet for unmapped lines. */
      }
    }, 350)
  }
  register('line', async () => {
    await discover()
    const ed = v.window.activeTextEditor
    if (!ed) return
    const { item, repo } = await lookup(ed, new AbortController().signal)
    open({ repo, id: item.id, path: item.path, line: item.line })
  })
  register('toggleBlame', () => {
    trust()
    return v.workspace
      .getConfiguration('gitStave')
      .update('inlineBlame', active() ? 'off' : 'on', v.ConfigurationTarget.Workspace)
  })
  subscriptions.push(
    decoration,
    v.workspace.onDidCloseTextDocument((doc) => {
      if (cache?.file === doc.uri.toString()) cache = undefined
    }),
    v.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === v.window.activeTextEditor) schedule()
    }),
    v.window.onDidChangeActiveTextEditor(schedule),
    v.workspace.onDidChangeConfiguration(schedule),
    v.workspace.onDidChangeTextDocument((e) => {
      if (e.document === last?.document) schedule()
    }),
    v.workspace.onDidSaveTextDocument((doc) => {
      if (cache?.file === doc.uri.toString()) cache = undefined
      if (doc === last?.document) schedule()
    })
  )
  const watchers = new Map<NativeRepo, v.Disposable>()
  let debounce: NodeJS.Timeout | undefined
  const watch = (r: NativeRepo) => {
    remember(r.rootUri.fsPath)
    if (watchers.has(r)) return
    const repoKey = keyOf(r.rootUri.fsPath)
    let head = r.state.HEAD?.commit,
      branch = r.state.HEAD?.name
    watchers.set(
      r,
      r.state.onDidChange(() => {
        const current = r.state.HEAD
        if (head === current?.commit && branch === current?.name) return
        head = current?.commit
        branch = current?.name
        if (warm?.git === repos.get(repoKey)) discardWarm()
        cache = undefined
        schedule()
        if (!states.has(repoKey)) return
        clearTimeout(debounce)
        debounce = setTimeout(() => {
          const active = states.get(repoKey)
          if (active && (active.head !== (head ?? '') || active.branch !== (branch ?? '')))
            send({ type: 'refresh' })
        }, 450)
      })
    )
  }
  async function start() {
    await discover()
    if (api) {
      api.repositories.forEach(watch)
      subscriptions.push(
        api.onDidOpenRepository((r) => {
          watch(r)
          if (panel && ready) void init().catch((e) => send({ type: 'error', message: error(e) }))
          schedule()
        }),
        api.onDidCloseRepository((r) => {
          watchers.get(r)?.dispose()
          watchers.delete(r)
          const key = keyOf(r.rootUri.fsPath)
          if (warm?.git === repos.get(key)) discardWarm()
          repos.delete(key)
          managers.delete(key)
          states.delete(key)
          if (activeInspection?.root === key) {
            activeInspection = undefined
            files.clear()
          }
          cache = undefined
          if (panel && ready) void init().catch((e) => send({ type: 'error', message: error(e) }))
        })
      )
    }
    schedule()
  }
  subscriptions.push(
    v.workspace.onDidGrantWorkspaceTrust(
      () =>
        void start()
          .then(() => (panel ? init() : undefined))
          .catch((e) => send({ type: 'error', message: error(e) }))
    ),
    {
      dispose: () => {
        clearTimeout(debounce)
        clearTimeout(timer)
        pending?.abort()
        watchers.forEach((d) => d.dispose())
      },
    }
  )
  if (v.workspace.isTrusted) void start().catch(() => {})
}
