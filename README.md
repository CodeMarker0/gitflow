# Git Stave

Trace a line of code to its commit and review the diff alongside the Git graph in VS Code.

[**Install**](https://marketplace.visualstudio.com/items?itemName=codemarker0.git-stave) · [User guide](docs/guide.en.md) · [简体中文](README.zh-CN.md) · [Issues](https://github.com/CodeMarker0/git-stave/issues)

![The commit graph with a Redis timeout fix selected on main, its six changed files, and a line-by-line diff](docs/images/history-en.png)

## Explore history

Open a trusted Git repository and click **Git Stave** on the left side of the status bar to open the commit graph. You can also run **Git Stave: Open Commit Graph** from the Command Palette.

- **Inspect a commit.** Click a row to see its files and diff directly below it. Click again to collapse.
- **Trace a line.** Right-click a committed line and choose **Show Line in Commit Graph**.
- **Review a range.** Shift-click to see the combined diff. Double-click a file to open the diff editor.
- **Organize commits.** Preview Squash, Cherry-pick or Revert. Git Stave [backs up HEAD](docs/guide.en.md#backups-and-recovery) before writing.

## Combine search filters

Choose a branch, author, date or path in the toolbar. Press `Ctrl+F` or `⌘F` to add keywords. You can also type a complete query.

```text
author:"Alex Li" path:internal/ redis
```

![Search results in the light theme with separate filters for author, path and message](docs/images/search-en.png)

Choose **Show in full graph** to see nearby commits. Press `Esc` to return to your place in the results.

---

VS Code 1.96+ · Local Git · English / 简体中文 · No sign-in or telemetry
