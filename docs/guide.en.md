# Git Stave user guide

[Overview](../README.md) · [简体中文](guide.md) · [Search](#search-commits) · [Backups and recovery](#backups-and-recovery)

## Get started

[Install Git Stave](https://marketplace.visualstudio.com/items?itemName=codemarker0.git-stave) in VS Code 1.96 or later, or use the command line.

```sh
code --install-extension codemarker0.git-stave
```

For offline installation, choose **Extensions → … → Install from VSIX** or run `code --install-extension ./git-stave.vsix`. Use Git 2.41 or later for best results. In WSL or a remote SSH session, install the extension and Git on the workspace host.

On first use, the Git Stave walkthrough shows you how to open the graph, find a commit and review a change. It respects the VS Code setting `workbench.welcomePage.walkthroughs.openOnInstall`.

Open a trusted Git repository and click **Git Stave** on the left side of the status bar to open the commit graph. Click it again to return to the same tab. You can also run **Git Stave: Open Commit Graph** from the Command Palette or click the graph icon in the Source Control toolbar.

Git Stave uses the Git installation on the workspace host. It does not run Git in untrusted workspaces, fetch, push, build a background index or collect telemetry.

**Language** follows the VS Code display language. Chinese language packs use Simplified Chinese. All other languages use English. Run **Configure Display Language** and restart VS Code to change languages. Commit messages, file contents and Git's own diagnostics are shown as received.

## Search commits

Use the branch, author, date and path menus in the toolbar. The date menu offers today, the last 7 or 30 days and custom ranges. Press `Ctrl+F` or `⌘F` to edit keywords without losing those filters. Click a filter chip to remove it.

You can also type a complete query. Put double quotes around values containing spaces.

| Find | Query |
| --- | --- |
| Redis changes by one author, excluding merges | `author:"Alex Li" path:internal/diagnosis/ redis -is:merge` |
| Your commits in the first quarter of 2026 | `@me after:2026-01-01 before:2026-04-01` |
| A file on the history reachable from main | `branch:main file:"src/components/History Panel.vue"` |
| A commit by SHA prefix | `sha:7ac219e` |

Plain text matches the full commit message literally, ignoring case. Multiple values for one field match any of those values. Different fields must all match. Dates use the author timestamp and the calendar on the workspace host. The start date is inclusive and the end date is exclusive.

- **Filter** shows matching commits. The result count updates as history loads. Choose **Show in full graph** on a result to see its context. Press `Esc` to return to your previous scroll position.
- **Find** keeps the graph visible while you step through matches.
- **Show Path History** is available when you right-click a file or directory in Explorer. Paths are literal and relative to the repository root. Search the old path separately for changes before a rename.

The default view includes locally available branches and tags. It excludes stashes, internal backup refs and unreachable objects. A shallow clone can only show the history it contains.

## Trace a line and review changes

Place the cursor on a saved, committed line. Hover over its attribution or right-click and select **Show Line in Commit Graph** to open the commit, file and highlighted line.

Use `gitStave.inlineBlame` to choose `auto`, `on` or `off`. Auto hides Git Stave's annotation when VS Code's built-in Git annotation is enabled. **Toggle Inline Blame** changes only the current workspace.

| Action | Result |
| --- | --- |
| Click a commit | Expand the files and diff just below the row. Click again to collapse. |
| Press ↑ or ↓, then Enter or Space | Move between commits and toggle details |
| Use arrow keys in the file list or double-click a file | Move between files or open VS Code’s diff editor |
| Shift-click a range | Review the combined changes and export a single net patch |
| Ctrl-click or ⌘-click individual commits | Toggle selection. For separate commits, review changes individually and export their patches in sequence. File counts use unique paths. |

For a merge, Git Stave compares against the first parent by default. Choose another parent in the inspector. Load binary patches on demand.

### Customize the view

Open **Branch navigator** to favorite branches and pin lanes. Use the arrow on a merge row to fold an eligible side branch. **Layout** controls first-parent history, the inspector, columns and row height.

Drag a divider to resize, double-click to reset it or focus it and use the arrow keys. Details scroll with the selected commit. In narrow windows, use the file dropdown to switch between changes.

## Organize local commits

Save your work and make sure nothing else is writing to the repository. Check the repository, target branch, original HEAD, order and backup ref. Expand **Source changes** to see file paths. The counts describe the selected commits. Revert applies changes in reverse. VS Code asks you to confirm the action and target again before writing.

Git Stave blocks writes if this window has unsaved files in the repository or the index has `assume-unchanged` or `skip-worktree` entries. This can affect sparse checkouts. Use a full checkout for these operations. When exporting a patch, choose a new file name to avoid overwriting an existing file.

### Squash

Shift-click two or more consecutive local commits, check their combined diff and choose **Squash**. Edit the new commit message and review any later commits that will be replayed. Squashing changes the IDs of both the selected and replayed commits.

![Squash preview on main showing the four commits in execution order, the new message and the backup ref](images/squash-en.png)

The selection must be on the current branch's first-parent chain. It cannot include a root or merge commit, and later commits must not include merges. A local-only repository is supported. If remotes exist, configure a verifiable upstream. Git Stave checks existing remote-tracking refs and blocks ranges already contained in them. Check the current remote state yourself before rewriting history.

Git Stave works in a temporary detached worktree, replays later commits, verifies trees and parents, and updates the branch only if it still points to the original HEAD. The result shows both commit IDs.

### Cherry-pick and Revert

Cherry-pick applies commits in dependency order. Revert undoes them in reverse order. The entire batch is rejected if it contains a merge, a Cherry-pick target already reachable from HEAD, or a Revert target outside the current branch's history.

## Backups and recovery

Before writing, Git Stave checks the branch, HEAD, working tree, index, untracked files, ignored files at risk of being overwritten, shallow history and ongoing Git operations. It takes a repository lock and saves the original HEAD under `refs/git-stave/backups/`. Git hooks and signing requirements still apply.

- **Resolve conflicts.** Open **More actions → Recovery & backups** or run **Git Stave: Manage Backups and Pending Operations**. Resolve and stage only the files in conflict, then continue. Git Stave checks for untracked files, unstaged edits and unrelated staged changes. After a restart, reopen the original workspace.
- **Abort a paused operation.** The original conflict contents and index must still match. Save edited resolutions separately before handling a manual abort. If earlier steps created commits, Git Stave retains the partial result under `refs/git-stave/partial/` before aborting. For older or unverifiable sessions, inspect `git status` and finish manually.
- **Restore a backup.** You can restore a successful operation only if the branch and HEAD match the recorded result and no new work is at risk. A remote-tracking ref containing the result blocks restoration. The result is saved under `refs/git-stave/results/`. If a check blocks restoration, inspect the backup with `git show <backup-ref>` before proceeding manually.
- **Interrupted restore.** If files changed before the branch could move, inspect `git status`, `git diff --cached` and both saved refs. Copy important files elsewhere before proceeding. Git Stave does not force a rollback.
- **Check a stale lock.** After an interruption, inspect the process ID in `git-stave-write.lock` in the common Git directory. Check the actual Git state and verify that no linked worktree is writing before handling the lock. Backups are retained until removed manually.

**Backup scope.** Run `git for-each-ref refs/git-stave/` to list saved refs. These local refs protect committed history. Keep separate backups of uncommitted work and protect against repository or disk loss.

[0.1.5 safety test report (中文)](qa-0.1.5.md) · [Recovery tests](../tests/recovery.test.ts) · [Process exit tests](../tests/interruption.test.ts)

## Limits and development

Selection and replay are each limited to 500 commits. Diffs above 800 KB or 6,000 lines load on demand as unified patch text up to 8 MB. Exported patches are limited to 32 MB. Blame is disabled for files above roughly 6 million characters or 150,000 lines.

Use Node.js 22.12 or later, npm and Chrome. The project is tested on Node.js 24. Run these commands from the repository root.

```sh
npm ci
npm run build
npm run check
npm run lint
npm test
npm run test:ui
npm run test:host
npm run bench
npm run package
npm run test:full
```

Press F5 to launch an Extension Development Host. `npm run dev` opens a browser preview with the same components and sample repository used for the documentation screenshots. Try `?lang=en`, `?theme=light&lang=zh-CN`, `?theme=high-contrast` or `?error=1`. The production bundle excludes the preview and sample data.

Set `CHANNEL=msedge` to test the browser UI in Edge or `VSCODE_EXECUTABLE` to select a VS Code executable. Packaging writes `git-stave.vsix` at the repository root. The full host test installs that package into an isolated environment with a temporary profile and test repositories. Screenshots are saved under `artifacts/screenshots/` and performance data under `artifacts/bench.json`.
