# DSH hooks（中文）

[English](../README.md) | 中文

面向 DeepSeek Harness（DSH）的 Host 插件：在 DSH 的事件与服务上实现 Claude Code
形状的 hooks，**不是** DSH 内置 hooks，也**不是** Claude Code 桥接器。hooks 配置在
`dsh-hooks` 插件行的 DSH Config（Cordis Config）中，按事件/matcher 通过注入的
`ctx.shell` 执行命令，把退出码和 JSON 映射成 DSH 的放行、拒绝、询问、阻断或上下文
注入。

当前版本：**0.4.0**。支持 DSH `>=0.2.2-rc.5 <0.4.0`；0.4.0 的新增接线按本机
`0.3.0-rc.4` 的 DSH 事件 API（`approval/request`、`tools/post-execute`、
`subagent/start`、`session/event`）核对，并在该版本上完成实机验证。51 个
自动化测试（12 hook-runner、35 event-handler、3 example、1 client）；0.4.0
实机结果与限制见 [VERIFICATION.md](VERIFICATION.md)；见
[TEST-MATRIX.md](TEST-MATRIX.md) 和 [ISSUES.md](ISSUES.md)。变更见
[CHANGELOG.md](../CHANGELOG.md)。

## 安装

包版本：`@will2zhaoyc/dsh-hooks@0.4.0`：

```sh
npm install @will2zhaoyc/dsh-hooks@0.4.0
# 或：npm install @will2zhaoyc/dsh-hooks@latest
```

也可以把仓库目录作为本地 bundle 安装（link）：

- **Plugins** > **Add plugin**，选择仓库目录；或
- 在支持 `plugin_manager` 的 agent 里，用 `install_bundle` 指向该目录。

本地安装是 link，移动源码目录需要重新安装。

## 示例

[`examples/toolchain`](../examples/toolchain/guide.md) 是作者自己的 macOS
Homebrew + mise + OrbStack 配置：PreToolUse 守卫、SessionStart 项目提示、
BASH_ENV 自动激活 mise，以及常驻 policy。把脚本复制到 `~/.dsh/hooks/`，再把
`config.patch.yml` 的 `dsh-hooks` 条目并入 profile 的 `cordis.patch.yml`，按自己的
机器改包名列表即可。

## 能力

| Claude Code | DSH | 能力 |
|---|---|---|
| `SessionStart` | `agent/created` | 注入 `additionalContext` 或纯文本 stdout；不能阻止创建 |
| `UserPromptSubmit` | `agent/pre-step` | 拒绝提示词，或追加 context / 纯文本 stdout |
| `PreToolUse` | `tools/pre-execute` | deny / ask / allow；不能改写参数 |
| `PermissionRequest` | `approval/request`（`prepend`） | 在 UI 审批前裁决：`allow` → `allowed-once`，`deny` → `rejected`；不支持 `updatedInput` |
| `PostToolUse` | `tools/post-execute`（成功） | 阻断结果或追加 context；调用并合并下游 `next()` 决策 |
| `PostToolUseFailure` | `tools/post-execute`（`isError: true`） | 阻断或追加 context；仅在已配置时运行，否则仍由 `PostToolUse` 覆盖失败调用 |
| `Stop` | `agent/turn-stopping` | 通过 steer 继续；带防循环；`onFailure` 无效 |
| `SubagentStart` | `subagent/start` | 只能观察；DSH 事件为 emit-only |
| `SubagentStop` | `subagent/end` | 只能观察；DSH 事件为 emit-only；`onFailure` 无效 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `agent/error` | 只能观察 |

## 配置

在 profile 的 `cordis.patch.yml` 中，为 `dsh-hooks` 插件行设置 `config`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` 时跳过 hooks、`env` 和 `systemPrompt` |
| `hooks` | object | `{}` | 按事件名分组的 Claude Code 形状 hooks |
| `env` | object | `{}` | 额外环境变量，只在 Host 未设置该变量时写入，插件销毁时恢复 |
| `systemPrompt` | string | `''` | 内联的常驻系统提示词；空字符串不添加 section |
| `systemPromptOrder` | number | `995` | system prompt section 的顺序 |

示例：

```yaml
- id: dsh-hooks
  name: '@will2zhaoyc/dsh-hooks'
  config:
    enabled: true
    hooks:
      SessionStart:
        - matcher: '*'
          hooks:
            - type: command
              command: node "$HOME/.dsh/hooks/session-start.mjs"
              timeout: 10
      PreToolUse:
        - matcher: bash
          hooks:
            - type: command
              command: node "$HOME/.dsh/hooks/toolchain-guard.mjs"
              timeout: 10
    env:
      BASH_ENV: ~/.dsh/hooks/mise-bash-env.sh
    systemPrompt: |-
      ## Toolchain policy (macOS)
      Follow the policy in ~/.dsh/AGENTS.md.
    systemPromptOrder: 995
```

- `hooks` 的值是 `{ matcher, hooks }` 分组数组。每个 handler 为
  `{ type: "command", command, timeout? }`，还支持可选字段：`once`（每个会话最多运行一次）、
  `async`（后台运行，不参与决策）、`onFailure`（默认 `"continue"`；设为 `"block"` 时，
  超时、异常退出码或非法 JSON 都按阻断处理）。不支持的 `type`（例如 `prompt`）和非法
  matcher 正则会跳过并给出警告。
- 匹配的 hook 并行执行，重复的 command handler 会去重，决策按配置顺序汇总；
  `PreToolUse` 取最严格的决策：`deny` > `ask` > allow。`async: true` 不参与决策，
  完成后在会话面板中单独记一行事件。
- `matcher` 是正则或 `*`：`SessionStart` 匹配来源，`PreToolUse` / `PostToolUse` /
  `PostToolUseFailure` / `PermissionRequest` 匹配工具名，`SubagentStart` /
  `SubagentStop` 匹配 provider，`PreCompact` 匹配触发方式（`manual` / `auto`）。
- `timeout` 单位是秒；也支持 `timeoutMs`；默认 10 秒（仅 `async: true` 时默认用
  600 秒上限）。
- 命令通过注入的 `ctx.shell` 执行，cwd 是会话目录，stdin 是 JSON 事件，并带
  `DSH_HOOKS=1`、`DSH_HOOK_EVENT`、`DSH_HOOK_SESSION_ID`、`DSH_PROJECT_DIR`；
  shell 选择和策略由 DSH 执行器决定，hook 继承该策略。
- 退出 `0` 放行；退出 `2` 阻断并用 stderr 作为原因；其他退出码是非阻断错误，
  除非配置了 `onFailure: "block"`。`SessionStart` 与 `UserPromptSubmit` 的纯文本
  stdout 会按 Claude Code 语义注入上下文。
- `PermissionRequest` 读取 `hookSpecificOutput.decision.behavior`（`"allow"` 或
  `"deny"` + `message`）：allow 直接以 `allowed-once` 认领本次审批，deny 返回
  `rejected`；没有决策或退出码 `2`（按 Claude Code 约定不视为决策）时继续交给 UI 审批。
  `tool_input` 从之前缓存的 `PreToolUse` 调用补齐，因为 DSH 的 `approval/request`
  本身不带参数；`updatedInput` 不支持。
- `systemPrompt` 是内联文本，不是文件路径。`env` 在插件激活时写入 Host 尚未设置的
  变量，插件销毁时恢复；`enabled: false` 会同时跳过事件、`env` 和提示词。
- 配置由 DSH 随插件加载，不再读取单独的外部文件，也不在每个事件重读。

完整字段和事件映射见 [README.md](../README.md)。

## 会话面板

在 Web profile 中，`dsh-hooks` 会在会话面板（Conversation 标题旁的头
部开关）里增加一个**钩子事件**分区。分区按当前会话读取，切换会话时事件列表
也随之切换。

- 摘要行显示已加载的事件数，以及拦截、确认请求、异常的次数；旧事件被淘汰后，
  计数显示为“最近 N / M 次事件”，结果计数覆盖内存中保留的行。
- 事件按最新在前排列：显示 hook 事件名与对象（如 `PreToolUse · bash`）、
  结果和本地时间。点击一行可展开每个 hook 的运行结果：脚本名、结果、耗时、
  退出码，以及截断后的原因或注入的上下文；完整存储文本随展开显示。
- 列表显示 5 条，剩余 2 条及以上时使用会话面板自带的折叠控件。结果取值为
  `allowed`、`blocked`、`asked`、`context`、`timeout`、`error`、`observed`。
  `asked` 显示为“已请求确认”，是历史记录，不跟踪之后审批的实际结果；
  `async: true` 的 hook 在完成后单独记一行。
- Host 为每个会话保存有上限的内存日志：200 条事件、100 个会话（最近最少使用
  的会话先淘汰）。条目只包含事件名、对象、结果、耗时、hook 脚本名、截断后的
  原因或上下文（400 字符）和时间戳，不保留提示词、工具输入或 stdout。日志在
  Host 进程重启后清空，不写入会话日志。
- 浏览器通过需要认证的精确路由
  `GET /api/dsh-hooks/session?sessionId=…&limit=…`（默认 50，最大 200；
  `cache-control: no-store`）读取当前会话列表。响应包含生命周期 `total`、
  内存 `retained` 数、覆盖保留事件的 `counts`，以及最新在前的 `events`。该路由只在可选的
  `connection` 服务存在时注册，所以 CLI profile 不受影响。分区在挂载期间每
  2 秒轮询一次；没有事件或 `enabled: false` 时不渲染任何内容。轮询失败时保留
  上次加载的列表并显示带“重试”的提示；首次加载失败则只显示该提示。

## 版本历史

0.4.0 补齐与 Claude Code 对齐、且 DSH 事件模型支持的能力：并行执行与 handler 去重、
`once` / `async` / `onFailure` 字段、DSH hook 环境变量、`SessionStart` /
`UserPromptSubmit` 纯文本上下文、`PostToolUseFailure`、接入 `approval/request` 的
`PermissionRequest`（带缓存的 `tool_input`）、`SubagentStart`，并修复 `PostToolUse`
注入 context 时跳过下游 `tools/post-execute` 决策的问题。测试从 34 个增至 51 个。
DSH `0.3.0-rc.4` 实机测试还修复了非零退出仍采信 JSON 输出、以及 subagent 使用
Host process cwd 的问题。
已知边界不变：`updatedInput` 仍无法改写；`SubagentStart` / `SubagentStop` /
`PreCompact` / `SessionEnd` / `Notification` 只能观察。

0.3.0 在会话面板中加入钩子事件分区，并增加每会话有界的 Hook 事件内存日志与
需要认证的会话路由；hook 决策与配置保持不变。

0.2.0 是破坏性配置迁移：配置从外部 JSON 文件改为 DSH 插件行 `config`，命令改由
`ctx.shell` 执行；迁移步骤见 [DETAIL.md](DETAIL.md) 和
[CHANGELOG.md](../CHANGELOG.md)。

## 开发

```sh
npm ci
npm test
```

34 个测试（8 hook-runner、22 event-handler、3 example、1 client）；命令 hook 的测试使用
`test/shell.mjs` 的 fake shell；CI 在 Node 22/24 上跑同一套命令。

`npm publish` 会先运行 `npm run check:release` 和 `npm test`；CI 也运行同一项检查。DSH 的 `PreToolUse` 发布守卫（`examples/toolchain/release-guard.mjs`）只额外保护经过 DSH 的命令，终端直接执行 `npm publish` 仍依赖 npm 自身拦截。详见 [RELEASE.md](RELEASE.md)。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
