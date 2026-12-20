# 发布检查

这里有三层防线，避免再次出现“代码已发、README 还写着准备中”的问题。

## 1. `prepublishOnly`（硬门）

`npm publish` 会先运行：

```sh
npm run check:release && npm test
```

`npm run check:release` 检查：

- git 工作区必须干净（文档和代码都先提交）；
- `package.json`、`package-lock.json`、README、docs/zh、CHANGELOG、TEST-MATRIX、ISSUES、VERIFICATION 的版本一致；
- 当前文档不能出现 `in preparation`、`not yet published`、`准备中`、`尚未发布`；
- 发布所需示例文件存在。

任何一项失败都会中止发布。`npm publish` 本身也会被 npm 阻止；注意 `npm publish --ignore-scripts` 会绕过 `prepublishOnly`。

### npm 包内容

`package.json` 的 `files` 使用白名单，不能直接写整个 `docs` 目录。会被发布的
文档是仓库根目录的 `README.md`、`CHANGELOG.md`，以及 `docs/DETAIL.md`（插件详情）
和 `docs/zh.md`（中文 README）；示例文档属于 `examples`。仅维护者使用的
`docs/ISSUES.md`、`docs/TEST-MATRIX.md`、`docs/VERIFICATION.md`、
`docs/RELEASE.md`、`docs/MARKETPLACE.md`、`docs/ASSETS.md` 保留在仓库，不进入 npm
包。已发布的 README 和中文文档用 GitHub 链接引用这些内部记录。npm 还会自动
收录名为 `README` 的文件，因此内部资产说明放在 `docs/ASSETS.md`，不要放回
`assets/README.md`。

发布前用 `npm pack --dry-run --json` 查看实际文件清单，确认其中只有上列文档。

## 2. CI

`.github/workflows/test.yml` 在 push / PR 时运行同一项 `npm run check:release` 和 `npm test`，防止文档不一致的提交进入主线。

## 3. DSH `PreToolUse`（agent 侧提前拦截）

`examples/toolchain/release-guard.mjs` 是一个 DSH hook，安装在 `~/.dsh/hooks/` 后，通过 profile 的 `hooks.PreToolUse` 匹配 `npm|pnpm|yarn|bun publish` 命令。

它只会在 `@will2zhaoyc/dsh-hooks` 仓库里运行 release check 和测试；失败时退出码为 `2`，DSH 会拒绝此次命令。

这一层只保护**经过 DSH bash 工具执行的命令**，不保护在终端里直接执行的 `npm publish`；终端发布依赖第 1 层。三层都在时，agent 能在命令真正执行前看到失败原因，而人工终端发布仍由 npm 自己拦截。
