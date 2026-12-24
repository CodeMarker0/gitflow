# Git Flow

在 VS Code 编辑器标签页中浏览本地 Git 提交图、搜索完整历史、逐文件检查差异，并整理尚未发布的提交。默认跟随 VS Code 的简体中文或英文界面。扩展在工作区宿主中调用 Git，无需登录，无遥测，不执行 fetch、推送或后台建索引。

## 安装和启动

使用 VS Code 1.96 或更高版本，在扩展视图中搜索 `@id:codemarker0.gitflow-history-graph` 并安装，或运行 `code --install-extension codemarker0.gitflow-history-graph`。

离线安装时，在扩展视图的“…”菜单选“从 VSIX 安装”，选择仓库根目录的 `gitflow.vsix`。也可在终端执行 `code --install-extension ./gitflow.vsix`。工作区宿主需要可执行的 Git，建议使用 Git 2.41 或更高版本。远程环境请在对应的 WSL 或 SSH 工作区安装，并在该环境配置 Git。

打开受信任的仓库，从命令面板执行 **Git Flow: 打开提交图**（Open Commit Graph），也可点击源代码管理工具栏的提交图图标。工作区不受信任时，扩展拒绝运行 Git。

## 三个常用流程

1. **从一个关键词找到原始上下文**。按 Ctrl+F 或 Cmd+F，输入 `author:"Alex Li" path:internal/diagnosis/ redis -is:merge`。默认筛选本地已获取的分支和标签，加载中的计数会持续更新。选择匹配行的定位按钮进入完整图，按 Esc 返回结果和原滚动位置。切换到“查找”可保留原图并逐项跳转。资源管理器中右键文件或目录可直接查看路径历史。
2. **追溯一行代码**。把光标置于已保存且已提交的非空行，悬停行尾或在编辑器右键选择“在提交图中查看此行”。选中来源提交和文件后查看高亮行。用上下键移动提交，Enter 打开检查区。文件列表支持方向键，双击打开原生 Diff 预览。设置 `gitflow.inlineBlame` 为 `auto`、`on` 或 `off`。自动模式尊重内置 Git 的行尾标注设置。命令切换只更新当前工作区。
3. **整理六条本地提交中的四条**。Shift 连选，Ctrl/Cmd 切换单行。查看净变更、文件、完整消息后选择 Squash。确认目标分支、执行顺序、将重放的后续提交、备份引用和消息。提交图会显示旧、新 HEAD。非连续选择按各提交单独比较，文件数按路径去重。导出的连续补丁为净差异，离散补丁为逐提交差异拼接。

### 搜索与布局

- 支持 `@me after:2026-01-01 before:2026-04-01`、`branch:main file:"src/components/History Panel.vue"`、`sha:7ac219e`。after 包含当天，before 不含当天，按宿主本地日历解释作者时间。普通词按完整消息做不区分大小写的字面量匹配。同字段取并集，不同字段取交集。分支条件指定查询起点，路径按字面量解析。日期、作者、路径和分支也可通过筛选菜单调整。
- 点击左上角打开分支导航，星标收藏，图钉调整轨道优先级。点击合并行的箭头折叠可隐藏的侧支。布局菜单可切换第一父链、检查区、列和行高。宽度超过 1500 px 可左右分栏，小于 680 px 点击提交进入详情，Esc 返回。
- 拖动分隔线改变尺寸，双击复位，聚焦后可使用方向键。行和图共用滚动坐标，仅绘制视口范围。查看合并默认对比第一父，可切换父节点。二进制文件可按需查看 Git 二进制补丁。
- 默认排除 stash、内部备份和不可达对象。浅克隆仅展示本地边界内历史，路径查询不跨重命名前的旧路径自动追踪。

## 写入与恢复

操作前请确认没有其他程序同时修改仓库。扩展检查 HEAD、分支、工作区、暂存区、未跟踪及可能被覆盖的忽略文件、浅克隆边界和进行中的 Git 操作。每个仓库使用独占锁，先在 `refs/gitflow/backups/` 保存旧 HEAD。写入需要预览确认及 VS Code 原生确认。扩展保留仓库钩子和签名要求。凭据、签名或钩子失败时请查看提示。

- Squash 仅接受当前分支第一父链上至少两条连续的非根普通提交，后续历史不得包含 Merge。使用临时分离工作树提交，逐条重放后续树并核对父链和树 ID，最后按旧 HEAD 条件更新分支。本地无远端可用。有远端时需配置可核验的上游，拒绝远端跟踪引用已包含的区间。扩展只能判断本地已有信息，无法证明远端此刻的状态。
- Cherry-pick 按依赖顺序，Revert 按逆序。选择包含 Merge、已应用的 Cherry-pick 或当前分支无法到达的 Revert 时，整批拒绝并说明原因。
- 若出现冲突，使用“更多 → 恢复与备份”或命令“管理备份和未完成的操作”，打开冲突文件，解决并暂存后继续，也可确认中止。重启后请在原工作区恢复。成功操作仅在当前分支、HEAD 与记录一致且没有新工作时允许还原。还原会保存结果引用到 `refs/gitflow/results/`。若保护检查拒绝操作，请使用 `git show <备份引用>` 审查备份后手动处理。
- 备份不自动删除。异常断电可能留下 Git 公共目录中的 `gitflow-write.lock`，请先核实文件中的进程号及实际 Git 状态，确认所有关联工作树都没有进行中的写入后再处理遗留锁。

## 开发与验收

使用 Node.js 22.12+（本次使用 24）、npm 和本地 Chrome。从仓库根目录执行以下命令。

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
npm run test:host -- --installed
npm run test:host -- --installed --write
npm run test:host -- --installed --memory=10000
npm run test:host -- --installed --memory=100000
```

F5 启动独立扩展开发宿主。`npm run dev` 启动共用组件的浏览器预览，可添加 `?theme=light&lang=zh`、`?theme=high-contrast` 或 `?error=1`。预览入口及测试数据不进入生产包。浏览器测试用 Playwright 控制本机 Chrome，环境变量 `CHANNEL` 可改为 `msedge`。实机测试支持用 `VSCODE_EXECUTABLE` 指定 VS Code 可执行文件，使用临时用户目录、扩展目录和 Git 仓库。截图保存在 `artifacts/screenshots/`，性能记录在 `artifacts/bench.json`。

首版选择和重放各限 500 条。普通 Diff 超过 800 KB 或 6000 行需按需加载，手动加载超大差异时以原始统一补丁文本显示，上限 8 MB，补丁上限 32 MB。大于约 600 万字符或 15 万行的文件停用 Blame。详细测试方法、实测数据及限制见仓库 `docs/acceptance.md`。

## English quick start

Run `code --install-extension codemarker0.gitflow-history-graph` or install the local VSIX and open a trusted Git folder. Run **Git Flow: Open Commit Graph**. Search messages with Ctrl/Cmd+F, combine author, date and literal paths, or use Find for in-graph navigation. Right-click a saved line to trace it to its introducing commit. Shift-select a range to inspect the net diff before previewing a write. Use **Manage Backups and Pending Operations** in the original workspace for conflict recovery. No fetch, push or network service is required by the extension.
