# Git Stave 发布流程

[GitHub Actions](https://github.com/CodeMarker0/git-stave/actions/workflows/publish.yml) 在推送到 `master` 时运行类型检查、Lint、真实 Git 测试和 Chrome 界面测试，生成并检查 VSIX，构建产物保留 30 天。Windows 作业下载同一份 VSIX、校验摘要、在独立 VS Code 1.96.4 中安装并测试多仓库、原生 Diff、Blame、写入与恢复。构建及安装版测试都通过后，才允许发布。只有来自本仓库的版本标签才能进入发布作业。发布作业验证 VSIX 的 SHA-256 后使用 OIDC 提交同一个文件。

## 首次授权

按照[微软的可信发布说明](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace)，在 [Visual Studio Marketplace 管理页](https://marketplace.visualstudio.com/manage) 选择与 `package.json` 一致的发布者，在 **Trusted Publishing → Create** 创建策略。

| 字段 | 值 |
| --- | --- |
| Publisher ID | `codemarker0` |
| Policy name | `Git Stave` |
| Repository owner | `CodeMarker0` |
| Repository | `git-stave` |
| Workflow | `publish.yml` |
| Environment | 留空 |

仓库改名后，核对 Marketplace 信任策略中的仓库名是否为 `git-stave`。`package.json` 中的发布者为 `codemarker0`，扩展 ID 为 `codemarker0.git-stave`。

仅发布作业拥有申请短期 OIDC 身份的权限。无需配置长期令牌。仓库管理员应限制可推送版本标签和修改工作流的人员。

## 发布版本

在已合并目标代码的 `master` 上执行以下命令。后续发布可使用 `npm version patch` 或 `minor` 生成新版本和对应的标签。

```sh
npm version patch
git push origin master
git push origin "v$(node -p "require('./package.json').version")"
```

标签须与 `package.json` 完全匹配，且对应提交须属于远端 `master` 历史。若仅缺少商店授权，配置完成后在原标签的 Actions 运行页点击 **Re-run failed jobs**。若产物已过期，可从 **Run workflow** 选择原标签重新构建。手动选择分支仅执行验证。发布完成后在 [Marketplace](https://marketplace.visualstudio.com/items?itemName=codemarker0.git-stave) 核对版本。
