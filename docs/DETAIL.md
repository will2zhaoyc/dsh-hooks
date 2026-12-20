# DSH 钩子

一个运行在 DSH Host 上的插件：它用 DSH Config（Cordis Config）配置，在 DSH 的事件和
服务上实现 Claude Code 形状的 hooks，并通过注入的 `ctx.shell` 执行命令。它**不是**
DSH 内置的 hooks，也**不是** Claude Code 桥接器。按事件和 matcher 执行命令，把退出码/
JSON 映射成 DSH 的放行、拒绝、询问、阻断、输出替换或上下文注入。

当前版本：**0.5.0**，支持 DSH `>=0.3.0-rc.4 <0.4.0`。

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
- **PostToolUse 输出替换（DSH 扩展）**：`PostToolUse`（成功）与
  `PostToolUseFailure` 的 JSON stdout 支持 `hookSpecificOutput.content`
  （非空字符串或 1–64 个内容块数组），替换工具结果内容。
- **配置诊断（0.5.0）**：`collectHookHints()` / `validateHookConfig()` 给出带路径与
  严重级别的结构化提示；`hookConfigWarnings()` 在插件应用时记录诊断。
- **更多 Notification（0.5.0）**：`permission_prompt`、`question`、
  `idle_prompt`、`error` 四类来源；`matcher` 匹配 `notification_type`。
- **实时事件推送（0.5.0）**：会话面板用 SSE 接收快照与增量更新，旧 GET
  轮询路由保留并在 SSE 不可用时自动回退。
- **持久化审计（0.5.0，可选）**：默认关闭；开启后把与内存视图相同的截断事件
  元数据按 JSONL 写入 DSH state 目录或自定义目录，带大小/日期轮转、保留期与总量
  清理、`0600/0700` 权限和只读查询路由。
- **DSH 增强**：内联 `systemPrompt` 常驻提示词（`systemPromptOrder`，默认 995）、
  `env` 注入（如 `BASH_ENV`）、DSH 的 `ask` 审批决策，以及 `idleNotification` /
  `audit` 配置。
- **策略外置**：具体规则在 `~/.dsh/hooks/toolchain-guard.mjs`；改规则不需要
  改插件名或重装插件。
- **会话面板**：在 Web 会话面板中显示当前会话的 Hook 事件列表、结果计数和
  单条事件的 Hook 运行明细。

## 能力边界

| Claude Code | DSH 映射 | 能否阻断 / 特殊能力 |
|---|---|---|
| `SessionStart` | `agent/created` | 不能阻止创建，只能注入上下文（支持纯文本 stdout） |
| `UserPromptSubmit` | `agent/pre-step` | 能拒绝提示或追加上下文（支持纯文本 stdout） |
| `PreToolUse` | `tools/pre-execute` | 能 `deny` / `ask`；不能改写 `tool_input` |
| `PermissionRequest` | `approval/request`（`prepend`） | hook `allow` → `allowed-once`，`deny` → `rejected`；无决策/exit 2 交回 UI；不能改写 `updatedInput` |
| `PostToolUse` | `tools/post-execute`（成功） | 能阻断结果、追加上下文或替换 `content`；调用并合并下游 `next()` 决策 |
| `PostToolUseFailure` | `tools/post-execute`（`isError:true`） | 能阻断、追加上下文或替换 `content`；仅配置了该事件时接管失败调用，否则回落 `PostToolUse` |
| `Stop` | `agent/turn-stopping` | 能通过 steer 强制继续一轮；`onFailure` 无效 |
| `SubagentStart` | `subagent/start` | 只能观察 |
| `SubagentStop` | `subagent/end` | 只能观察；`onFailure` 无效 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `approval/request` UI 兜底、`user-questions/request`、`agent/status` 空闲、`agent/error` | 只能观察；`notification_type` 为 `permission_prompt` / `question` / `idle_prompt` / `error` |

DSH 的 `approval/request` 载荷不带工具参数，本插件在 `tools/pre-execute` 时按
`tool_call_id` 缓存最近 200 个调用的参数，在 `PermissionRequest` 中补出
`tool_input`。`SubagentStart` / `SubagentStop` 的 matcher 匹配 provider，
`PreCompact` 的 matcher 匹配 `manual` / `auto`，`Notification` 的 matcher 匹配
`notification_type`。

### PostToolUse 输出替换

- 解析 `hookSpecificOutput.content`：非空字符串包装成单个 text block；数组要求
  1–64 个对象块，每个块带非空字符串 `type`，`text` 块还要求字符串 `text`；
  其余块原样透传。
- 同一事件多个 hook 并行结束后按配置顺序汇总：任何 `block` 优先；第一个有效
  `content` 生效；无效 `content` 按无效输出处理（`onFailure: "block"` 则阻断，
  否则记 error 并忽略）。
- 即使采用替换，仍 `await next()` 保留下游决策链：下游 `kind === "block"` 时直接
  返回下游 block；下游为 accept 时返回 `{ ...rest, kind: "accept", content,
  additionalContexts? }`，其中丢弃下游 `value`（DSH 不允许同时带 `content` 和
  `value`），并保留下游 `additionalContexts` 与本事件 hook 注入的上下文。
- 若上游结果是带 `error.info.name === "HookDeniedError"` 的 `PreToolUse` 拒绝，
  hook 的 `content` 替换不生效，保留 DSH 生成的纠错文本；相关 run 记为 `observed`，
  原因注明 `replacement skipped for upstream HookDeniedError`。显式 `block` 是另一条
  决策路径，仍由该 hook 提供阻断反馈。
- 事件结果记为 `replaced`（优先级：`blocked` > `asked` > `timeout` > `error` >
  `replaced` > `context` > `observed`），面板显示“已替换输出”并使用 brand 色状态点。

### Notification 来源

- `permission_prompt`：`PermissionRequest` hook 没有 allow/deny 决策、即将
  `return next()` 交给 UI 时发出；载荷附 `tool_name`、`tool_use_id`、`reason`，
  `title` 为 `Approval requested: <tool>`，`message` 取 `reason` 或默认文案。
- `question`：以 `{ prepend: true }` 监听 `user-questions/request`
  （`(request, next)`），清除空闲计时器、汇总问题后立即 `return next()`，不抢占
  提问，也不会被先注册的远程回答器遮蔽；载荷附 `question_count` 和来自
  `wait.callId` 的 `tool_use_id`。
- `idle_prompt`：`agent/status` 为 `idle` 且 `idleNotification.enabled === true`
  时启动计时器（`delaySeconds` 默认 60 秒）；回到 `running`、`agent/pre-step`、
  `agent/disposed`、提问和 error 都会取消计时器；触发前再次检查 `agent.status`
  仍为 `idle`，计时器 `unref()`。
- `error`：`agent/error` 发出，`message` 为错误消息，附 `turn`、`step`。
- `emitNotification` 统一构造 Claude Code 形状载荷（`hook_event_name:
  "Notification"`、`session_id`、`cwd`、`notification_type`、`title`、
  `message`、扩展字段、`dsh_profile`），跑匹配 hook 并按观察事件记录日志。
  `dsh_profile` 与审计 `profile` 通过 `ctx.get('profileContext').name` 解析，
  仅在无该上下文时回退到 Host 的 `process.env.DSH_PROFILE`；`DSH_PROFILE` 是
  `dsh-shell-env` 每次 shell 执行注入的变量，不能当作 Host 进程环境保证。

## 配置方式（0.5.0）

插件不注册配置 slot，也不提供自己的配置页；Plugins 页只用于查看、安装或启用
bundle。配置直接编辑 profile 的 `cordis.patch.yml` 中 `dsh-hooks` 条目的 `config`，
字段与示例见 [README](../README.md) 和
[`examples/toolchain/config.patch.yml`](../examples/toolchain/config.patch.yml)。

- `enabled`、`hooks`、`systemPrompt` 在 Host Config schema 上声明 `.volatile()`，
  读取时通过 `cosmokit.volatile.write` symbol 识别并 `.get()` 当前值，因此 DSH
  更新这些字段后无需重装插件即可生效。`systemPrompt` section 始终注册，其 getter
  在 `enabled: false` 时返回空；`env` 的安装/撤销由 `loader/volatile-update` 驱动。
- `collectHookHints(hooks)` 产生结构化 hints：未知事件 warning；`hooks` 组非数组、
  非法 matcher 正则、不支持 `type`（只支持 `command`）、空命令、非正
  `timeout`/`timeoutMs`、非法 `onFailure`、非布尔 `async`/`once` 为 error；超过
  600 秒/600000ms 上限为 warning；同事件重复 handler 为 warning。
- `validateHookConfig(hooks) => { valid, hints }` 返回同样的规则结果；
  `hookConfigWarnings(config)` 复用同一套 hints 转为字符串，供插件激活时记录警告。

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
  `--dsw-alias-*` 主题变量；`replaced` 状态点使用 brand 色。
- 数据来自 Host 的每会话有界内存日志（`createHookEventLog`）：最多 200 条
  事件、100 个会话（LRU），每个条目只保留事件名、对象、结果、耗时、Hook
  脚本名、截断后的原因/上下文（400 字符）和时间戳；不保存提示词、工具输入
  或 stdout。Host 进程重启会清空日志；它不写会话日志。
- 查询与推送接口：
  - `GET /api/dsh-hooks/session?sessionId=…&limit=…`：默认 50、最大 200，
    `cache-control: no-store`，返回 `{ ok, sessionId, total, retained, revision,
    counts, events }`。
  - `GET /api/dsh-hooks/session/stream?sessionId=…&limit=…`：SSE，
    `text/event-stream; charset=utf-8`、`cache-control: no-store, no-transform`、
    `x-accel-buffering: no`。连接先发 `event: snapshot`（与 GET 相同载荷），随后
    每次 `record` 发 `event: update`（`ok`、`sessionId`、`event`、`total`、
    `retained`、`revision`、`counts`），每 20 秒发 `: ping`。`request.signal`
    abort、流 `cancel` 或消费者积压（`desiredSize <= -64`）时关闭流、清理定时器并
    退订。缺少 `sessionId` 返回 400。
  - 客户端用 fetch 读取事件流并解析 SSE 帧，按 revision 连续合并 `events`；若
    路由 404/405/501 或 content-type 不是事件流则回退到每 2 秒轮询 GET 路由；
    revision 跳号时取消当前流并立即重连拿新快照；断线按 500ms→8s 退避重连；
    失败时保留上次数据并显示带“重试”的错误行（首次失败只显示错误行）。
- 所有 `/api/dsh-hooks/*` 路由通过可选的 `connection` 服务用
  `connection.fetch.register` 注册；CLI profile 没有该服务时不注册。
- 结果取值：`allowed`、`blocked`、`asked`、`context`、`replaced`、`timeout`、
  `error`、`observed`。`enabled: false` 时不记录事件，分区自然不显示。

## 审计日志（0.5.0）

`lib/audit-log.js` 提供 `createAuditLog({config, profile, env, warn, now})`，
返回 `{ enabled, directory, record, query, flush, prune, dispose }`。

- 默认关闭；`audit.enabled !== true` 时所有方法为空操作且不创建目录。目录解析：
  `audit.path` 非空时展开 `~` 并 resolve；否则 `$DSH_HOME/state/dsh-hooks/audit`
  （缺省 `~/.dsh/state/dsh-hooks/audit`）。
- 文件名 `audit-<profile>-<YYYY-MM-DD>-<part>.jsonl`，日期按 UTC，profile 来自
  `options.profile ?? env.DSH_PROFILE ?? 'default'` 并净化非法字符；插件传入
  `ctx.get('profileContext').name`，shell-only 的 `DSH_PROFILE` 只是回退。目录在
  写入前创建并 `chmod 0700`，文件 `0600`（`openSync` 后 `chmod`/`fchmod`）。
  这是对配置目录本身的操作，包括用户指定的已有目录，因此 `audit.path` 应指向
  专用目录，不要指向共享目录或 `~`、`/tmp` 等宽目录。
- `record(sessionId, event)` 同步构造并排队串行追加一行 JSON：`v:1`、`at`、
  `sessionId`、`profile`、可选 `id`、`event`、可选 `subject`（120 字符截断）、
  `outcome`、`durationMs`、可选 `reason`（400 字符截断，`includeReason:false`
  省略）、`runs` 最多 64 项（`hook` 80 字符截断、`outcome`、`durationMs`、可选
  `code`/`timedOut`/`reason`）。不写提示词、工具输入或 stdout。写失败只 `warn`
  一次并吞掉，不影响 hook。
- 轮转：当前文件写入前若 `size > 0 && size + lineBytes > maxFileBytes` 则关闭并
  打开 `part + 1`；跨 UTC 日期切新文件；单条记录本身超过上限时独占一个文件。
- `query({sessionId, limit, cursor, before})` 读取匹配 `^audit-.*\.jsonl$` 的文件，
  容忍坏行/非 v1。每条内部记录带 `(at, 文件名, 行号)`，按 at 降序、文件名降序、
  行号降序稳定排序；结果只返回原对象。返回 `{ entries, hasMore, nextCursor?,
  nextBefore? }`，`nextCursor` 是 `c1.` 前缀的不透明字符串，`nextBefore` 是同一
  值的兼容别名；后续传 `cursor`（或把 `before` 传成字符串游标）严格继续。数字
  `before` 仍保留旧版 `at < before` 语义。游标可跨同 at 记录、跨文件和同 at
  追加后的翻页无重无漏；`limit` 限制在 1..200。
- `prune()` 按 mtime 删除超过 `retentionDays` 的文件（跳过当前打开文件），再按
  mtime 从旧到新删除直到总量不超过 `maxTotalBytes`（同样跳过当前打开文件）。
  `apply()` 启动时尽力调用一次；插件销毁时 `dispose()` 等待队列并关闭句柄，幂等。
- 路由 `GET /api/dsh-hooks/audit?sessionId=…&limit=…&cursor=…`（`handleAuditRequest`）
  校验参数并返回 `{ ok, enabled, sessionId, entries, hasMore, nextCursor?,
  nextBefore? }`；`before` 接受数字时间戳或游标。非法 `cursor` 返回 400；关闭时
  返回 `enabled:false` 空列表；每次请求扫描审计文件，成本由保留期与总量上限约束。

## 配置

在 profile 的 `~/.dsh/profiles/<profile>/cordis.patch.yml` 中，为 `dsh-hooks`
插件行设置 `config`（DSH 的 Cordis Config）。字段：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` 时跳过 hooks、`env`、`systemPrompt`、通知和事件记录 |
| `hooks` | object | `{}` | 按事件名分组的 Claude Code 形状 hooks |
| `env` | object | `{}` | 额外环境变量，只在 Host 未设置该变量时写入；禁用或销毁时恢复，重新启用时再写入 |
| `systemPrompt` | string | `''` | 内联的常驻系统提示词；空字符串不添加 section |
| `systemPromptOrder` | number | `995` | system prompt section 的顺序 |
| `idleNotification` | object | `{ enabled: false, delaySeconds: 60 }` | 空闲通知 |
| `audit` | object | 见 README | 可选的持久化 JSONL 审计日志 |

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

- `matcher` 是正则或 `*`：`SessionStart` 匹配来源，工具类事件匹配工具名，
  `SubagentStart` / `SubagentStop` 匹配 provider，`PreCompact` 匹配 `manual` / `auto`，
  `Notification` 匹配 `notification_type`。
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
- `systemPrompt` 是内联文本，不是文件路径。`env` 写入 Host 尚未设置的变量；
  `enabled: false` 时撤销、插件销毁时恢复，重新启用时再写入；禁用会同时跳过事件、
  `env`、提示词、通知和事件记录。
- 配置是插件行的 DSH Config，由 DSH 随插件加载。它不再来自单独的外部文件，也不会
  在每个事件上重读。`enabled` / `hooks` / `systemPrompt` 是 `.volatile()` 字段，
  DSH 更新它们时无需重装插件；`loader/volatile-update` 会同步 `env` 的安装/撤销。

完整的示例配置见
[`examples/toolchain/config.patch.yml`](../examples/toolchain/config.patch.yml)。

## 安全

Hook 通过注入的 `ctx.shell` 以 Host 权限运行，并继承 DSH 执行器的策略（shell 选择、
超时、审批等）。插件 Config 中的命令和 `~/.dsh/hooks/` 下的脚本应视为可信代码。它
不是沙箱；shell 执行失败或脚本非阻断错误默认放行，只有明确 `exit 2`、
`permissionDecision: "deny"`，或 `onFailure: "block"` 下的超时/异常退出/非法 JSON
才会拦截。`async: true` 在后台运行，不会阻塞当前动作。审计日志默认关闭，只记录
截断后的 hook 事件元数据（与内存视图相同），不记录提示词、工具输入或 stdout；
文件权限 `0600`、目录 `0700`，读取路由与其他 `/api/dsh-hooks/*` 一样需要经过
DSH 的已认证 connection。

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
