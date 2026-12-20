# DSH hooks（中文）

[English](../README.md) | 中文

面向 DeepSeek Harness（DSH）的 Host 插件：在 DSH 的事件与服务上实现 Claude Code
形状的 hooks，**不是** DSH 内置 hooks，也**不是** Claude Code 桥接器。hooks 配置在
`dsh-hooks` 插件行的 DSH Config（Cordis Config）中，按事件/matcher 通过注入的
`ctx.shell` 执行命令，把退出码和 JSON 映射成 DSH 的放行、拒绝、询问、阻断或上下文
注入。

当前版本：**0.5.0**。支持 DSH `>=0.3.0-rc.4 <0.4.0`。0.5.0 在原有引擎上增加了
`PostToolUse` / `PostToolUseFailure` 的输出 `content` 替换、四类 `Notification`
来源、会话面板的 SSE 事件推送（保留 GET 轮询兜底），以及可选的持久化 JSONL
审计日志。新增 API 已按本机 DSH `0.3.0-rc.4` 源码核对。2026-12-20 的更新增加了
回归测试，并实测了真实 payload 的 `dsh_profile`、`enabled`/`env`/`systemPrompt`
实时切换、审计分页/权限与拒绝原因保护、真实提问弹窗及通知、成功/失败的通用输出替换，
以及 re-apply 后的 SSE 实时更新，见
[VERIFICATION.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/VERIFICATION.md) 与 [TEST-MATRIX.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/TEST-MATRIX.md)。
自动化测试 83 个（12 hook-runner、47 event-handler、16 audit、5 client、3 example）。
变更见 [CHANGELOG.md](../CHANGELOG.md)，见 [TEST-MATRIX.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/TEST-MATRIX.md) 和
[ISSUES.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/ISSUES.md)。

## 安装

包版本：`@will2zhaoyc/dsh-hooks@0.5.0`：

```sh
npm install @will2zhaoyc/dsh-hooks@0.5.0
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
| `PostToolUse` | `tools/post-execute`（成功） | 阻断结果、追加 context，或用 DSH 扩展替换 `content`；调用并合并下游 `next()` 决策 |
| `PostToolUseFailure` | `tools/post-execute`（`isError: true`） | 阻断、追加 context 或替换 `content`；仅在已配置时运行，否则仍由 `PostToolUse` 覆盖失败调用 |
| `Stop` | `agent/turn-stopping` | 通过 steer 继续；带防循环；`onFailure` 无效 |
| `SubagentStart` | `subagent/start` | 只能观察；DSH 事件为 emit-only |
| `SubagentStop` | `subagent/end` | 只能观察；DSH 事件为 emit-only；`onFailure` 无效 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `approval/request` 交给 UI、`user-questions/request`、`agent/status` 空闲、`agent/error` | 只能观察；`notification_type` 为 `permission_prompt`、`question`、`idle_prompt`、`error` |

### PostToolUse 输出替换（DSH 扩展）

`PostToolUse`（成功）和 `PostToolUseFailure` 的 JSON stdout 支持
`hookSpecificOutput.content`：

- 非空字符串 → 一个 `{ type: "text", text }` 内容块；
- 1–64 个内容块数组，每个块必须是带非空字符串 `type` 的对象；`text` 块需要字符串
  `text`；
- 配置顺序中第一个**有效**的替换生效；`block` 仍然优先；无效 `content`
  （空字符串、空数组、超过 64 块、非法块）按无效输出处理：默认记为 error 且不生效，
  `onFailure: "block"` 时阻断；
- 有替换时仍会调用下游 `next()`：下游 `block` 仍然胜出；下游
  `additionalContexts` 保留；替换生效时丢弃下游 `value`（DSH 的
  `PostToolDecision` 不能同时带 `content` 和 `value`）；
- `PreToolUse` 的拒绝会变成带 `HookDeniedError` 信息的失败结果；后续 hook
  的 `content` 替换会被跳过（该 run 记为 `observed` 并注明跳过原因）；显式的
  post-hook `block` 仍按自身约定提供阻断反馈；
- 事件结果记为 `replaced`，面板显示“已替换输出”，并计入 `counts.replaced`。

### Notification 来源

`Notification` 仍是只观察事件，`matcher` 匹配 `notification_type`：

| `notification_type` | 触发点 | 关键载荷 |
|---|---|---|
| `permission_prompt` | `approval/request` 中 `PermissionRequest` 没有 allow/deny 决策、即将交给 UI 时 | `tool_name`、`tool_use_id`、`reason`，`title` 为 `Approval requested: <tool>` |
| `question` | 每次 `user-questions/request`（`prepend` 监听后立即 `next()`，不抢占提问且不被远程回答器遮蔽） | `title` 取第一条问题的 `header`（缺省 `Question`），`message` 为问题文本拼接，`question_count`、`tool_use_id`（来自 `wait.callId`） |
| `idle_prompt` | `agent/status` 变为 `idle` 且 `idleNotification.enabled: true`，等待 `delaySeconds` 后仍空闲 | `title` 为 `Waiting for input`；`running`、`agent/pre-step`、`agent/disposed`、提问和 error 都会取消计时器 |
| `error` | `agent/error` | `message` 为错误消息，附带 `turn`、`step` |

载荷除通用字段外还带 `title`、`message` 与上述扩展字段。

## 配置

在 profile 的 `cordis.patch.yml` 中，为 `dsh-hooks` 插件行设置 `config`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` 时跳过 hooks、`env`、`systemPrompt`、通知和事件记录 |
| `hooks` | object | `{}` | 按事件名分组的 Claude Code 形状 hooks |
| `env` | object | `{}` | 额外环境变量，只在 Host 未设置该变量时写入；`enabled` 变为 false 或插件销毁时恢复，重新启用时再写入 |
| `systemPrompt` | string | `''` | 内联的常驻系统提示词；空字符串不添加 section |
| `systemPromptOrder` | number | `995` | system prompt section 的顺序 |
| `idleNotification` | object | `{ enabled: false, delaySeconds: 60 }` | 空闲通知：agent 保持空闲 `delaySeconds` 秒后发出 `idle_prompt` |
| `audit` | object | 见下 | 可选的持久化 JSONL 审计日志 |
| `audit.enabled` | boolean | `false` | 默认关闭，不创建目录 |
| `audit.path` | string | `''` | 审计目录；空则用 `$DSH_HOME/state/dsh-hooks/audit`（默认 `~/.dsh/state/dsh-hooks/audit`）。写入时会把配置的已有目录收紧到 `0700`，请使用专用目录 |
| `audit.retentionDays` | number | `30` | 启动时删除 mtime 早于该天数的审计文件 |
| `audit.maxFileBytes` | number | `10485760` | 单文件超过该字节数时轮转到下一个 part |
| `audit.maxTotalBytes` | number | `104857600` | 审计目录总量超过该字节数时从最旧文件开始删除 |
| `audit.includeReason` | boolean | `true` | 设为 `false` 时审计记录不写截断后的原因 |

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
    idleNotification:
      enabled: false
      delaySeconds: 60
    audit:
      enabled: false
      path: ''
      retentionDays: 30
      maxFileBytes: 10485760
      maxTotalBytes: 104857600
      includeReason: true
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
  `SubagentStop` 匹配 provider，`PreCompact` 匹配触发方式（`manual` / `auto`），
  `Notification` 匹配 `notification_type`。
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
- `systemPrompt` 是内联文本，不是文件路径。`env` 写入 Host 尚未设置的变量，
  `enabled: false` 时撤销、插件销毁时恢复，重新启用时重新写入；
  `enabled: false` 会同时跳过事件、`env`、提示词、通知和事件记录。
- `enabled`、`hooks`、`systemPrompt` 是 `.volatile()` 字段，DSH 更新这些字段时无需
  重装插件；`loader/volatile-update` 会同步安装或撤销 `env`。
- 配置由 DSH 随插件加载，不再读取单独的外部文件，也不在每个事件重读。

### 配置方式与诊断

插件不提供自己的配置页，也不注册配置 slot。Plugins 页中 `dsh-hooks` 只显示 bundle
及其组件；配置直接编辑 profile 的 `cordis.patch.yml` 中 `dsh-hooks` 条目的
`config` 字段，字段见上表和 [README](../README.md)。插件 Config 由 DSH 随插件加载。

Host 导出 `collectHookHints()` 与 `validateHookConfig()` 供调用方获取带路径的诊断，
`hookConfigWarnings()` 在插件应用时报告格式有误的配置。诊断覆盖未知事件、matcher
非字符串或非法正则、`hooks` 组非数组、不支持 `type`（仅支持 `command`）、空命令、
非正/超上限的 `timeout` / `timeoutMs`、非法 `onFailure`、非布尔 `async` / `once`，
以及同一事件内重复 handler。

完整的示例配置见
[`examples/toolchain/config.patch.yml`](../examples/toolchain/config.patch.yml)。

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
  `allowed`、`blocked`、`asked`、`context`、`replaced`、`timeout`、`error`、
  `observed`。`asked` 显示为“已请求确认”，是历史记录，不跟踪之后审批的实际结果；
  `replaced` 显示为“已替换输出”；`async: true` 的 hook 在完成后单独记一行。
- Host 为每个会话保存有上限的内存日志：200 条事件、100 个会话（最近最少使用
  的会话先淘汰）。条目只包含事件名、对象、结果、耗时、hook 脚本名、截断后的
  原因或上下文（400 字符）和时间戳，不保留提示词、工具输入或 stdout。日志在
  Host 进程重启后清空，不写入会话日志。
- 浏览器通过需要认证的精确路由
  `GET /api/dsh-hooks/session?sessionId=…&limit=…`（默认 50，最大 200；
  `cache-control: no-store`）读取当前会话列表。响应包含生命周期 `total`、
  内存 `retained` 数、覆盖保留事件的 `counts`，以及最新在前的 `events`。该路由只在可选的
  `connection` 服务存在时注册，所以 CLI profile 不受影响。
- 实时更新改用精确路由
  `GET /api/dsh-hooks/session/stream?sessionId=…&limit=…`：
  `text/event-stream; charset=utf-8`、`cache-control: no-store, no-transform`、
  `x-accel-buffering: no`。连接后先发一条 `event: snapshot`（载荷与 GET 会话路由
  相同），之后每个新事件发一条 `event: update`（`ok`、`sessionId`、`event`、
  `total`、`retained`、`revision`、`counts`），每 20 秒发一条 `: ping` 注释。
  请求 abort、流被 cancel、消费者积压过多或插件释放时关闭流并退订。浏览器用 fetch 流读取并
  按 `revision` 连续合并；如果流路由不可用（404/405/501）或返回的不是事件流，
  自动回退到每 2 秒轮询 GET 路由；revision 跳号会重连拿新快照，重连退避从
  500ms 增至 8s。流或轮询失败时保留上次列表并显示“重试”提示，首次失败只显示提示。

## 审计日志

持久化审计默认关闭（`audit.enabled: false`），关闭时不创建目录。开启后，每个 hook
事件作为一行 JSON 追加到 `audit-<profile>-<YYYY-MM-DD>-<part>.jsonl`，目录为
`audit.path` 或 `$DSH_HOME/state/dsh-hooks/audit`（默认
`~/.dsh/state/dsh-hooks/audit`）。记录字段：`v: 1`、`at`、`sessionId`、`profile`、
可选 `id`、`event`、可选 `subject`、`outcome`、`durationMs`、可选截断 `reason`，
以及 `runs`（`hook`、`outcome`、`durationMs`，可选 `code` / `timedOut` /
`reason`）。不写提示词、工具输入或 stdout。

- 目录以 `0700` 创建，写入时也把已有目录收紧到 `0700`；文件以 `0600` 追加；
  写入串行排队，写失败只警告一次且不影响
  hook 执行。
- 按 UTC 日期和 `maxFileBytes` 轮转 part；单条记录本身超过上限时独占一个文件。
- `prune()` 在插件启动时尽力执行，也导出给调用方：先删除 mtime 早于
  `retentionDays` 的文件，再按最旧优先删除直到总量不超过 `maxTotalBytes`；
  跳过当前打开的文件。
- `audit.includeReason: false` 时不记录任何 reason（顶层和 runs）。
- 读取路由 `GET /api/dsh-hooks/audit?sessionId=…&limit=…&cursor=…`：`sessionId`
  必填（最长 256），`limit` 默认 50、上限 200；返回 `{ ok, enabled, sessionId,
  entries, hasMore, nextCursor? }`，`hasMore` 时把 `nextCursor` 作为下一次的
  `cursor`。游标包含记录时间和审计文件位置，时间戳相同的记录不会漏；`nextBefore`
  是同一不透明游标的兼容别名。`before` 仍接受旧版数字 `at` 排他上界，也接受游标。
  跳过坏行和非 v1 记录；关闭时返回 `enabled: false` 和空列表。缺少/过长
  `sessionId` 或非法游标/时间戳返回 400。该路由每次请求扫描审计文件，
  读取成本由保留期和总量上限约束；路由与其他 `/api/dsh-hooks/*` 一样挂在需要认证的
  Host connection 上，审计目录应按敏感运维数据保护。

## 安全

Hook 通过注入的 `ctx.shell` 以 Host 权限运行，并继承 DSH 执行器的策略（shell 选择、
超时、审批等）。插件 Config 中的命令和 `~/.dsh/hooks/` 下的脚本应视为可信代码。它
不是沙箱；shell 执行失败或脚本非阻断错误默认放行，只有明确 `exit 2`、
`permissionDecision: "deny"`，或 `onFailure: "block"` 下的超时/异常退出/非法 JSON
才会拦截。`async: true` 在后台运行，不会阻塞当前动作。审计日志只保留与内存事件
视图相同的截断元数据，不记录提示词、工具输入或 stdout；默认关闭。

## 关闭

在 **Plugins** 中禁用/移除 `dsh-hooks`；或在 profile 的 `cordis.patch.yml` 的
`dsh-hooks` 行 `config` 中设 `enabled: false`。后者会跳过 hooks、`env`、
`systemPrompt`、通知和事件记录。

## 从 0.1.x 迁移

0.2.0 是破坏性配置迁移。

- 0.1.x 从 `~/.dsh/hooks.json`（或 `DSH_HOOKS_CONFIG` 指定的文件）读取配置。0.2.0
  不再读取这些位置，也不再支持 `systemPromptFile`；配置改为 profile
  `cordis.patch.yml` 中 `dsh-hooks` 插件行的 `config`（DSH Cordis Config）。
- 把旧的 `hooks`（保持 Claude Code 形状）、`env`、`enabled`、`systemPromptOrder`
  移入 `config`；旧的 `version` 字段不再需要。
- 把 `systemPromptFile` 指向文件的内容内联到 `systemPrompt`：

  ```yaml
  config:
    systemPrompt: |-
      ## Toolchain policy (macOS)
      ...
  ```

- 不再按事件重读，也不在每次组装时读取文件：`hooks` 和 `systemPrompt` 都是插件
  Config 的一部分。`env` 仍在插件激活时写入未设置的变量，销毁时恢复。
- 命令执行从 `node:child_process` 改为注入的 `ctx.shell`
  （`inject = ['tools', 'systemPrompt', 'shell']`）；命令带 `DSH_HOOKS=1`，并继承
  执行器的 shell 选择与策略。hook 超时仍按 `timeout`/`timeoutMs` 处理，非阻断错误
  仍会放行。
- 可运行示例见
  [`examples/toolchain/config.patch.yml`](../examples/toolchain/config.patch.yml)。

## 版本历史

0.5.0 增加 `PostToolUse` / `PostToolUseFailure` 输出 `content` 替换、四类
`Notification` 来源（`permission_prompt`、`question`、`idle_prompt`、`error`）、
会话面板 SSE 事件推送（保留 GET 轮询兜底）以及可选的持久化 JSONL 审计日志和
读取路由；`enabled` / `hooks` / `systemPrompt` 改为 volatile 配置字段，新增
`idleNotification` 和 `audit` 配置；`engines.dsh` 调整为
`>=0.3.0-rc.4 <0.4.0`。配置位于 profile 的 `cordis.patch.yml`，没有插件自带的
配置表单。测试从 51 增至 83；真机验证覆盖真实提问、通用输出替换和 SSE UI，
见 [VERIFICATION.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/VERIFICATION.md)。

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

83 个测试（12 hook-runner、47 event-handler、16 audit、5 client、3 example）；
命令 hook 的测试使用 `test/shell.mjs` 的 fake shell；`npm test` 通过
`scripts/test.mjs` 移除继承的 `DSH_PROFILE` 和 `DSH_HOME`，在 DSH shell 中运行结果一致；
CI 在 Node 22/24 上跑同一套命令。

`npm publish` 会先运行 `npm run check:release` 和 `npm test`；CI 也运行同一项检查。DSH 的 `PreToolUse` 发布守卫（`examples/toolchain/release-guard.mjs`）只额外保护经过 DSH 的命令，终端直接执行 `npm publish` 仍依赖 npm 自身拦截。详见 [RELEASE.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/RELEASE.md)。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
