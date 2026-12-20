# AGENTS.md

给在本仓库工作的 agent 与贡献者的说明。改代码前先读这里，再读 `docs/`。

## 三个东西的关系（先分清）

- **DeepSeek Harness（DSH）**：宿主与插件运行时（Cordis + Loader + Host/Client）。它提供事件、服务、会话、审批、shell、存储、连接和插件 Config（profile 的 `cordis.patch.yml`）。
- **Hooks（Claude Code hooks）**：一套 Claude Code 形状的 hooks 契约——事件名、`matcher`、stdin JSON、退出码/JSON 输出与决策语义。它是被参考的协议，不是 DSH 内置功能，也不是可直接搬用的运行时。
- **dsh-hooks（本仓库 `@will2zhaoyc/dsh-hooks`）**：专门面向 DSH 的第三方 Host 插件，把 hooks 契约映射到 DSH 自己的事件与服务上。它**不是** DSH 内置 hooks，也**不是** Claude Code 桥接器（不读 `~/.claude/settings.json`，不依赖 Claude Code adapter）。配置是 `dsh-hooks` 插件行的 DSH Cordis Config；具体策略脚本在仓库之外（如 `~/.dsh/hooks/`）。

## 不按某个版本假定：先核对实时源码与文档

DSH、Claude Code hooks 和本仓库都在演进。**禁止**凭记忆、旧文档或某台机器上已安装的 DSH 快照推断 API。开发或测试前，重新获取并核对三者：

1. **DSH（以上游当前源码/目标版本为准）**
   - 源码与文档：`github.com/deepseek-ai/deepseek-harness` 的 `docs/`、`packages/`（各包 `src/*.ts`、`README.md`、API catalog 等）；npm 上的 `@deepseek-ai/dsh*` 包。
   - 重点核对：事件签名与 `@mode`（emit / serial / waterfall）、`PreToolDecision` / `PostToolDecision` / `ApprovalOutcome` 等类型、Config schema（字段是否 `.volatile()`）、可选服务 `connection` 的可用性与降级行为。
   - 本机安装目录（macOS 应用内的 `app.asar`、`dsh` CLI、`~/.dsh`）只是**当时的版本快照**，只能证明“本机实测版本”，不能当上游 API 的权威来源。把实际验证的 DSH 版本和日期写进 `docs/VERIFICATION.md`。
2. **Hooks 契约（Claude Code）**
   - 查最新的官方 hooks 文档与参考实现，不要假定事件支持、输出字段或退出码语义不变。
   - 只实现 DSH 当前能力能真实承载的部分；DSH 做不到的写成明确限制，DSH 额外提供的能力标成 DSH 扩展。
3. **本仓库 dsh-hooks**
   - 先看 `package.json`（`version`、`engines.dsh`、`dsh.client`、`exports`）、`README.md`、`docs/DETAIL.md`、`docs/zh.md`、`CHANGELOG.md`、`docs/ISSUES.md`、`docs/VERIFICATION.md`、`docs/TEST-MATRIX.md`，以及 `index.js` / `client.js`。
   - 确认 `engines.dsh` 声明范围与已实机验证的版本范围是否一致；不要在没有 DSH 源码依据时新增或改变事件映射。

## 开发约束

- 所有 hook 决策必须有失败策略：默认 fail-open；只有显式 `exit 2` / `deny` / `onFailure: "block"` 才 fail-closed。DSH 不具备的能力（如 `PreToolUse` / `PermissionRequest` 的 `updatedInput` 改写）不要伪装成支持。
- 可选服务一律做可选注入与降级：没有 `connection` 或浏览器界面的 CLI profile 仍必须能加载插件。
- DSH 扩展字段（`systemPrompt`、`env`、DSH 专用输出字段等）在文档里明确标为 DSH 扩展；Claude Code 兼容形状尽量保持。
- 配置从 0.2.0 起只来自插件 Config，不要再引入外部 `~/.dsh/hooks.json` 或 `DSH_HOOKS_CONFIG`。
- 具体规则保持外置（用户自己的 hook 脚本），插件只做通用引擎；不要为某个用户策略改包名或重装流程。
- 改 Config schema 保持默认值和后向兼容；调整 `engines.dsh` 前先对照真实 DSH API 差异并补实机验证。
- 注意本机环境：macOS 由 Homebrew、mise、OrbStack 管理开发环境，不要引入野生指令程序；DSH bash 工具里的 hook 继承 workspace-write 沙箱（写 `~/.dsh` 可能 `EPERM`，测试日志放 `/tmp` 等）。

## 测试与发布

- 基本检查：`npm ci && npm test`，以及 `node --check index.js && node --check client.js`。
- 新增或改动的事件/服务集成必须在真实安装的 DSH 上做实机验证：备份并恢复 profile 配置，记录探针证据，把 DSH 版本、日期、通过项和剩余限制写进 `docs/VERIFICATION.md`。
- 同步更新相关文档：`CHANGELOG.md`、`README.md`、`docs/zh.md`、`docs/DETAIL.md`、`docs/TEST-MATRIX.md`、`docs/ISSUES.md`。
- 文档和注释只保留可验证的行为、兼容性、设计与测试证据；不要提交会话过程、个人交接草稿、未验证的推测或临时探针。
- 发布前运行 `npm run check:release`；`npm publish` 会由 `prepublishOnly` 再跑检查与测试，不要用 `--ignore-scripts` 绕过。
