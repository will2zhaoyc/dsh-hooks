# DSH 钩子

一个运行在 DSH Host 上的插件：它用 DSH Config（Cordis Config）配置，在 DSH 的事件和
服务上实现 Claude Code 形状的 hooks，并通过注入的 `ctx.shell` 执行命令。它**不是**
DSH 内置的 hooks，也**不是** Claude Code 桥接器。按事件和 matcher 执行命令，把退出码/
JSON 映射成 DSH 的放行、拒绝、询问、阻断或上下文注入。

## 它能做什么

- **事件覆盖**：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、
  `PostToolUse`、`PostToolUseFailure`、`PermissionRequest`、`Stop`、
  `SubagentStart`、`SubagentStop`、`PreCompact`、`SessionEnd`、
  `Notification`。
- **配置兼容**：`hooks` 数组、`matcher` 正则、`type: "command"`、`timeout`、
  `once`、`async`、`onFailure`、`exit 2` + stderr、
  `hookSpecificOutput.permissionDecision` 等写法与 Claude Code 一致。
- **执行语义**：同一事件匹配的 hook 并行执行，重复 handler 去重；`PreToolUse`
  按 `deny` > `ask` > allow 汇总；`async` 后台运行、不参与决策；`onFailure:
  "block"` 可让超时/异常退出/非法 JSON 按阻断处理；`SessionStart` /
  `UserPromptSubmit` 的纯文本 stdout 注入上下文。
- **DSH 增强**：内联 `systemPrompt` 常驻提示词（`systemPromptOrder`，默认 995）、
  `env` 注入（如 `BASH_ENV`），以及 DSH 的 `ask` 审批决策。
- **策略外置**：具体规则在 `~/.dsh/hooks/toolchain-guard.mjs`；改规则不需要
  改插件名、重装插件或重启 DSH。
- **会话面板**：在 Web 会话面板中显示当前会话的 Hook 事件列表、结果计数和
  单条事件的 Hook 运行明细。

## 能力边界

| Claude Code | DSH 映射 | 能否阻断 |
|---|---|---|
| `SessionStart` | `agent/created` | 不能阻止创建，只能注入上下文（支持纯文本 stdout） |
| `UserPromptSubmit` | `agent/pre-step` | 能拒绝提示或追加上下文（支持纯文本 stdout） |
| `PreToolUse` | `tools/pre-execute` | 能 `deny` / `ask`；不能改写 `tool_input` |
| `PermissionRequest` | `approval/request`（`prepend`） | hook `allow` → `allowed-once`，`deny` → `rejected`；无决策/exit 2 交回 UI；不能改写 `updatedInput` |
| `PostToolUse` | `tools/post-execute`（成功） | 能阻断结果或追加上下文；调用并合并下游 `next()` 决策 |
| `PostToolUseFailure` | `tools/post-execute`（`isError:true`） | 能阻断或追加上下文；仅配置了该事件时接管失败调用，否则回落 `PostToolUse` |
| `Stop` | `agent/turn-stopping` | 能通过 steer 强制继续一轮；`onFailure` 无效 |
| `SubagentStart` | `subagent/start` | 只能观察 |
| `SubagentStop` | `subagent/end` | 只能观察；`onFailure` 无效 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `agent/error` | 只能观察 |

DSH 的 `approval/request` 载荷不带工具参数，本插件在 `tools/pre-execute` 时按
`tool_call_id` 缓存最近 200 个调用的参数，在 `PermissionRequest` 中补出
`tool_input`。`SubagentStart` / `SubagentStop` 的 matcher 匹配 provider，
`PreCompact` 的 matcher 匹配 `manual` / `auto`。

## 会话面板可视化

Web profile 中，插件会在会话面板（Conversation 标题旁的头部开关）注册一个
**钩子事件**分区，`order: 120`（Change requests 之后）。分区只读取当前
`sessionId` 的事件，切换会话时列表随之切换；没有事件时不渲染，空分区由面板
隐藏。

- 摘要行：已加载事件数（被淘汰后显示“最近 N / M 次事件”）以及 `blocked`、
  `asked`、`error`/`timeout` 次数。`asked` 的文案是“已请求确认”，不假装是
  仍在等待的审批数量。
- 事件行：按最新在前显示事件名与对象（如 `PreToolUse · bash`）、结果、本地
  时钟时间，以及事件结果/原因摘要。点击一行展开该次事件的每个 Hook 运行：
  脚本名（取命令中的脚本 basename 并截断）、结果、耗时、退出码和原因/上下文。
- 列表先显示 5 条；只有当折叠会隐藏至少 2 条时，才使用会话面板提供的
  `conversation.session.panel.fold` 控件。样式沿用面板的
  `data-session-panel-row` / `data-row-part` 行结构，颜色只引用
  `--dsw-alias-*` 主题变量。结果文字使用 `label-primary/secondary`；
  `state-*` 色调只放在装饰性的状态点（旁边始终有结果文字）。
- 数据来自 Host 的每会话有界内存日志（`createHookEventLog`）：最多 200 条
  事件、100 个会话（LRU），每个条目只保留事件名、对象、结果、耗时、Hook
  脚本名、截断后的原因/上下文（400 字符）和时间戳；不保存提示词、工具输入
  或 stdout。Host 进程重启会清空日志；它不写会话日志，也不是持久化审计。
- 浏览器每 2 秒读取
  `GET /api/dsh-hooks/session?sessionId=…&limit=…`（默认 50，最大 200，
  `cache-control: no-store`）。路由通过可选的 `connection` 服务用
  `connection.fetch.register` 注册；CLI profile 没有该服务时不注册。响应为
  `{ ok, sessionId, total, retained, revision, counts, events }`：`total` 是
  本会话累计记录数，`retained` 是内存中保留的数量，`counts` 覆盖保留的事件，
  `events` 最新在前。浏览器一次读取至多 200 条。轮询失败会保留上次列表并显示
  带“重试”的重试提示（首次失败也显示提示），不会静默把旧数据当成最新。
  分区使用 `conversation.session.panel.section` 注册，`locale` 提供中英文
  文案。
- 结果取值：`allowed`、`blocked`、`asked`、`context`、`timeout`、`error`、
  `observed`。`enabled: false` 时不记录事件，分区自然不显示。

## 配置

在 profile 的 `~/.dsh/profiles/<profile>/cordis.patch.yml` 中，为 `dsh-hooks`
插件行设置 `config`（DSH 的 Cordis Config）。字段：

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

- `matcher` 是正则或 `*`：`SessionStart` 匹配来源，工具类事件匹配工具名，
  `SubagentStart` / `SubagentStop` 匹配 provider，`PreCompact` 匹配 `manual` / `auto`。
- `timeout` 单位是秒；也支持 `timeoutMs`；默认 10 秒（`async: true` 未显式指定时
  默认 600 秒上限）。
- 退出 `0` 放行；退出 `2` 阻断并用 stderr 作为原因；其他退出码视为非阻断错误，
  除非 handler 配置 `onFailure: "block"`（对超时、非 0/2 退出和非法 JSON 生效，
  但 `Stop` / `SubagentStop` 与观察型事件除外）。`once: true` 每个会话只运行一次；
  `async: true` 后台运行、不参与决策，完成后在事件日志中单独记一行。
- 命令通过注入的 `ctx.shell` 执行，cwd 是会话目录，stdin 是 JSON 事件，并带
  `DSH_HOOKS=1`、`DSH_HOOK_EVENT`、`DSH_HOOK_SESSION_ID`、`DSH_PROJECT_DIR`；
  shell 选择和策略由 DSH 执行器决定，hook 继承该策略。
- 事件上匹配的多个 hook 并行执行，重复 handler 去重；`PreToolUse` 决策优先级为
  `deny` > `ask` > allow。非法的 `type` / matcher 会在插件激活时给出警告并跳过。
- `systemPrompt` 是内联文本，不是文件路径。`env` 在插件激活时写入 Host 尚未设置的
  变量，插件销毁时恢复；`enabled: false` 会同时跳过事件、`env` 和提示词。
- 配置是插件行的 DSH Config，由 DSH 随插件加载。它不再来自单独的外部文件，也不会
  在每个事件上重读。

完整的示例配置见
[`examples/toolchain/config.patch.yml`](../examples/toolchain/config.patch.yml)。

## 安全

Hook 通过注入的 `ctx.shell` 以 Host 权限运行，并继承 DSH 执行器的策略（shell 选择、
超时、审批等）。插件 Config 中的命令和 `~/.dsh/hooks/` 下的脚本应视为可信代码。它
不是沙箱；shell 执行失败或脚本非阻断错误默认放行，只有明确 `exit 2`、
`permissionDecision: "deny"`，或 `onFailure: "block"` 下的超时/异常退出/非法 JSON
才会拦截。`async: true` 在后台运行，不会阻塞当前动作。

## 关闭

在 **Plugins** 中禁用/移除 `dsh-hooks`；或在 profile 的 `cordis.patch.yml` 的
`dsh-hooks` 行 `config` 中设 `enabled: false`。后者会跳过 hooks、`env` 和
`systemPrompt`。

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
