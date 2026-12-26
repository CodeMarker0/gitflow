# Git Stave

在 VS Code 中浏览 Git 提交图，从一行代码追溯到整次改动。

[**安装扩展**](https://marketplace.visualstudio.com/items?itemName=codemarker0.git-stave) · [使用指南](docs/guide.md) · [English](README.md) · [反馈问题](https://github.com/CodeMarker0/git-stave/issues)

![选中 main 分支上的 Redis 超时修复，下方同时显示 6 个变更文件和逐行差异](docs/images/history.png)

## 查看和整理提交

打开受信任的 Git 仓库，点击底部状态栏左侧的 **Git Stave** 即可打开提交图。也可以在命令面板运行 **Git Stave: 打开提交图**。

- **查看改动** · 点击一条提交，在该行下方查看变更文件和差异，再点一次收起。
- **追溯代码** · 右键单击已提交的代码，选择「在提交图中查看此行」。
- **对比改动** · 按住 `Shift` 连选提交，查看净变化。双击文件打开原生差异视图。
- **整理提交** · Squash、Cherry-pick 和 Revert 均可预览执行顺序，写入前会[自动备份](docs/guide.md#写入与恢复)。

## 按作者、目录和关键词搜索

在顶部工具栏选择分支、作者、日期或路径，再按 `Ctrl+F` 或 `⌘F` 输入关键词。也可以直接输入完整的搜索条件。

```text
author:"Alex Li" path:internal/ redis
```

![浅色主题下的搜索结果，作者、路径和关键词三个条件均可单独移除](docs/images/search.png)

点击结果行的定位按钮查看完整提交图，按 `Esc` 返回原来的搜索位置。

---

VS Code 1.96+ · 本地 Git · 简体中文 / English · 无需登录 · 无遥测
