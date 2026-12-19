# dsh-hooks 0.5.0 真机实测交接文档

更新日期：2026-12-19
仓库：`/Users/leo/Documents/deepseek-harness/plugins/dsh-hooks`
版本头：`package.json` / `package-lock.json` 为 `0.5.0`
支持 DSH：`>=0.3.0-rc.4 <0.4.0`
发布状态：本次只做了本地代码与文档更新，**没有执行 npm / GitHub 发布**。

## 0. 交接摘要

0.5.0 把下面 5 项改动合成一个版本，已在 `main` 上完成本地提交、合并与自动化验证：

1. 配置界面校验提示（Plugins 页 `dsh-hooks` 配置表单 + `POST /api/dsh-hooks/validate`）
2. `PostToolUse` / `PostToolUseFailure` 支持用 `hookSpecificOutput.content` 替换输出
3. 更多 `Notification` 来源（`permission_prompt` / `question` / `idle_prompt` / `error`）
4. 会话面板事件推送用 SSE 替代每 2 秒轮询（保留旧 GET 轮询兜底）
5. 可选的持久化 JSONL 审计日志 + 读取路由

**重要：0.5.0 只完成了自动化单测与 DSH 0.3.0-rc.4 源码级核对，没有在本机 DSH Desktop 上做实机验证。**
下文的“实测清单”就是需要真机测试同事执行的步骤；`docs/VERIFICATION.md` 中 0.4.0 及更早的实机记录仅是历史记录，不代表 0.5.0 已实测。

自动化结果（已在仓库执行）：

- `node --check index.js`、`node --check client.js`、`node --check lib/audit-log.js` 通过
- `npm test`：**78 个测试全部通过**（12 hook-runner、43 event-handler、12 audit module、8 client module、3 toolchain example）
- `npm run check:release` 在干净 worktree 上通过（主工作树提交 `AGENTS.md` 后工作区也已干净，可直接复跑，见第 5 节）

相关文件：

| 文件 | 说明 |
|---|---|
| `index.js` | Host 端：Config schema、volatile 读取、校验 hints、`content` 替换、Notification 四类来源、event log 订阅、SSE/validate/audit 路由、audit 接线 |
| `client.js` | 浏览器端：配置表单、校验与保存、SSE 事件流 + 轮询兜底、`replaced` 结果展示与文案/样式 |
| `lib/audit-log.js` | 审计日志模块：目录解析、JSONL 追加、轮转、查询、清理、权限 |
| `test/events.test.mjs` | 新增 Host 测试：validate route、content 替换、Notification 来源、event log subscribe、SSE、audit route |
| `test/audit.test.mjs` | 审计模块 12 个单测 |
| `test/client.test.mjs` | 客户端配置表单/SSE 合并与兜底/文案等 8 个测试 |
| `package.json` / `package-lock.json` | 0.5.0、`engines.dsh`、`files` 加 `lib`、`dsh.client.inject` 加 plugin-manager/settings、test script 加 `test/audit.test.mjs` |
| `README.md`、`docs/zh.md`、`docs/DETAIL.md`、`docs/TEST-MATRIX.md`、`docs/ISSUES.md`、`docs/VERIFICATION.md`、`CHANGELOG.md` | 0.5.0 文档同步 |
| `locale/en.json`、`locale/zh.json` | 插件描述更新 |

`git log --oneline -5` 应能看到：

- 主线上的 Host 改动、文档与合并提交
- 来自 worktree 的两个功能提交：`feat: 0.5.0 client config section, configuration validation, and SSE event stream`、`feat(audit): add 0.5.0 audit log module with rotation, query, prune`

## 1. 变更总览与实现方式

### 1.1 配置界面校验提示

**做了什么**

- Plugins 页的 `dsh-hooks` 插件行新增原生配置页（`plugins.row.config` slot，key `@will2zhaoyc/dsh-hooks#dsh-hooks`）。
- 表单可编辑 `enabled`、`hooks`（JSON 文本）、`systemPrompt`，并注明 `env`、`systemPromptOrder`、`idleNotification`、`audit` 只在 YAML 修改。
- 表单带本地 JSON 校验 + 防抖 250ms 的服务端校验提示；错误阻止保存，警告只提示。
- 新增 `POST /api/dsh-hooks/validate`，请求 `{ "hooks": { ... } }`，响应：
  `{ ok: true, valid: boolean, hints: [{ path, message, severity: "error" | "warning" }] }`。
  坏 JSON / 非对象请求体返回 400；`hooks` 不是对象返回 `valid: false` 和 `config.hooks` 提示。

**大致怎么实现的**

- `index.js`：
  - `enabled`、`hooks`、`systemPrompt` 在 Config schema 上声明 `.volatile()`，读取时通过 `cosmokit.volatile.write` symbol 识别并 `.get()` 当前值（`configValue` / `configEnabled` / `configHooks` / `configSystemPrompt`），因此配置页保存后可即时生效。
  - 给 Config 字段补了 `.description()`；新增 `idleNotification` 与 `audit` schema 段。
  - `collectHookHints(hooks)` 产生结构化 hints：未知事件 warning；`hooks` 组非数组、非法 matcher 正则、不支持 `type`（只支持 `command`）、空命令、非正 `timeout`/`timeoutMs`、非法 `onFailure`、非布尔 `async`/`once` 为 error；超过 600 秒/600000ms 上限为 warning；同事件重复 handler 为 warning。
  - `validateHookConfig(hooks) => { valid, hints }`；旧的 `hookConfigWarnings(config)` 复用同一套 hints 转为字符串，保持原有警告行为。
  - `handleValidateRequest(request)` 注册在 `/api/dsh-hooks/validate`（`methods: ['POST']`，`requestBody: 'buffered'`）。
- `client.js`：
  - 通过可选 `ctx.inject(['configForms'], ...)` 注册 `plugins.row.config`，用
    `inject: () => ({ settings: scope.configForms.get('dsh-hooks') })` 把 config form 句柄传给 `ConfigSection`。
  - 组件监听 `settings.getSnapshot()` / `settings.subscribe()`，草稿来自 snapshot 的 `enabled` / `hooks` / `systemPrompt`；本地解析 JSON 和对象检查，通过后 250ms 防抖 fetch 校验接口，`AbortController` 取消过期请求。
  - 保存调用 `settings.mutate([{op:'set',path:['enabled'],value}, {op:'set',path:['hooks'],value}, {op:'set',path:['systemPrompt'],value}], snapshot.revision)`；`mutate` 返回 `false` 时保留草稿显示“保存被拒绝”，抛异常显示保存失败。
  - 可编辑状态要求 `snapshot.writable === true`；只读、保存中、本地 JSON 错误、存在 error hint 或校验不可用时保存按钮禁用。
  - 中文/英文文案（`config.*`）在 `client.js` 内置 EN/ZH 字典中；`summary` 视图返回 `Hook configuration`。
- `package.json`：`dsh.client.inject` 增加 `@deepseek-ai/dsh-client-ui-plugin-manager` 和 `@deepseek-ai/dsh-client-ui-settings`；顶层 `inject` 仍保持 `['slots', 'locale']`，保证缺少 `configForms` 时旧会话面板仍可工作。

**真机实测要点（详见第 2.1 节）**

- 配置页能否在 Plugins 页出现、能否读取现有配置、校验提示路径/级别是否正确、保存是否写回 YAML 并即时生效。

### 1.2 `PostToolDecision` 替换输出 `content`

**做了什么**

- `PostToolUse`（成功）和 `PostToolUseFailure` 的 hook JSON stdout 支持 DSH 扩展：
  ```json
  { "hookSpecificOutput": { "hookEventName": "PostToolUse", "content": "新的输出文本" } }
  ```
  或 `content` 为内容块数组（1–64 个对象块，每个块有非空字符串 `type`；`text` 块还要求字符串 `text`）。
- 无效 `content`（空字符串、空数组、超过 64 块、非法块）默认按非阻断错误处理，不改变原输出；`onFailure: "block"` 时阻断。
- 同一事件多个匹配 hook：`block` 优先；配置顺序中第一个有效 `content` 生效；同时仍调用下游 `next()` 并保留下游 `additionalContexts`；若下游 `block` 仍然胜出；采用替换时丢弃下游 `value`（DSH `PostToolDecision` 不能同时传 `content` 和 `value`）。
- 事件结果新增 `replaced`，事件日志 `counts.replaced` 计数；优先级
  `blocked > asked > timeout > error > replaced > context > observed`。
- 会话面板新增 `replaced` 结果，显示 `Output replaced` / `已替换输出`，状态点用 brand 色。

**大致怎么实现的**

- `index.js`：`replacementContent(output)` 解析并校验 `hookSpecificOutput.content`；PostToolUse loop 中记录替换内容与 `replaced` run；block 优先；事件后 `await next()`，若下游 block 直接返回，否则返回 `{ ...rest, kind: 'accept', content: replaceContent, ...(additionalContexts.length > 0 ? { additionalContexts } : {}) }`（从下游 accept 决策中解构丢弃 `value`）。
- 纯文本 stdout 在 PostToolUse/PostToolUseFailure 仍然不会替换输出（与 Claude Code 语义一致）；只有 JSON 里的 `hookSpecificOutput.content` 生效。
- `client.js`：结果集合加入 `replaced`，EN `Output replaced` / ZH `已替换输出`，CSS `[data-outcome='replaced']` 用 brand 色。

**真机实测要点（详见第 2.2 节）**

- 真实 DSH 工具调用后输出是否被替换；`PostToolUseFailure` 是否同样可替换；无效内容 / `onFailure` 行为；下游 context 和 `value` 被丢弃时 DSH 是否正常接受；面板 `replaced` 行与 `counts.replaced`。

### 1.3 更多 `Notification` 来源

**做了什么**

`Notification` 的 `matcher` 匹配 `notification_type`，目前有四类来源：

| `notification_type` | 触发时机 | 额外载荷 |
|---|---|---|
| `permission_prompt` | `approval/request` 中 `PermissionRequest` hook 没有给出 allow/deny 决策、即将交给 UI 时 | `tool_name`、`tool_use_id`、`reason` |
| `question` | `user-questions/request` 监听器（先清空闲计时器，汇总问题后立即 `next()`，不抢占提问） | `question_count`、`tool_use_id`（`wait.callId`） |
| `idle_prompt` | `agent/status` 变为 `idle` 且 `idleNotification.enabled === true`，等待 `delaySeconds` 后仍空闲 | 无额外字段；`title: "Waiting for input"` |
| `error` | `agent/error` | `turn`、`step` |

- `permission_prompt` 在 `PermissionRequest` hook 已 allow/deny 时不发；只有交给 UI 的路径发。
- `idle_prompt` 默认关闭（`idleNotification.enabled: false`，默认 `delaySeconds: 60`）；`running`、`agent/pre-step`、`agent/disposed`、提问和 error 都会取消计时器；触发前再次检查 `agent.status === 'idle'`；计时器 `unref()`。
- 所有 Notification 载荷都包含 `hook_event_name: 'Notification'`、`session_id`、`cwd`、`notification_type`、`title`、`message`、`dsh_profile` 以及上表扩展字段。

**大致怎么实现的**

- `index.js`：`emitNotification({ agent, sessionId, cwd, notificationType, title, message, extra })` 构造载荷，异步 `runHooks(config, 'Notification', notificationType, payload, ...)`，用观察型结果 `observerRuns` + `recordHookEvent` 记录日志（subject = `notificationType`）。
- `approval/request`：在 denied/allowed 都不命中、`return next()` 之前调用 `emitNotification(... permission_prompt ...)`。
- 新增 `ctx.on('user-questions/request', (request, next) => { clearIdleTimer; emitNotification(...question...); return next() })`（监听器不阻塞提问）。
- 新增 `ctx.on('agent/status', ({ agent, status }) => ...)`；`agent/pre-step`、`agent/disposed`、`approval`/`question`/`error` 路径维护 `idleTimers` Map。
- `agent/error` 改用 `emitNotification`（type `error`），`message` 取错误消息，附 `turn`/`step`，并清空闲计时器。

**真机实测要点（详见第 2.3 节）**

- 逐个触发四类来源，确认 hook 收到 `notification_type`、matcher 生效、`permission_prompt` 不在 hook 已裁决时出现、`idle_prompt` 延迟和取消符合预期。

### 1.4 SSE 事件推送替代 2 秒轮询

**做了什么**

- 新增精确路由 `GET /api/dsh-hooks/session/stream?sessionId=…&limit=…`：
  - 响应头：`content-type: text/event-stream; charset=utf-8`、`cache-control: no-store, no-transform`、`x-accel-buffering: no`。
  - 建立后先发 `event: snapshot`，data 与旧的 `GET /api/dsh-hooks/session` 响应相同（`ok`、`sessionId`、`total`、`retained`、`revision`、`counts`、`events`）。
  - 之后每次事件日志 `record` 发 `event: update`，data 为 `{ ok, sessionId, event, total, retained, revision, counts }`。
  - 每 20 秒发 `: ping` 注释保持连接。
  - 请求 `request.signal` abort、流 `cancel` 或消费者积压（`desiredSize <= -64`）时关闭流、清定时器并退订。
  - `sessionId` 缺失/过长返回 400（与 GET 路由共用校验）。
- 浏览器端：
  - 使用 fetch 读取事件流，解析 SSE 帧并按 `revision` 连续合并 `events`（最新在前，最多 200 条）；快照设置初始数据。
  - 路由 404/405/501 或 `content-type` 不是 `text/event-stream` 时回退到原来的每 2 秒 GET 轮询。
  - `revision` 跳号或收到 update 时没有本地快照数据会取消当前流并重连拿新快照；断线重连退避 500ms → 8s，收到 snapshot 后重置。
  - 流/轮询失败保留上次数据并显示带“重试”的提示；首次失败只显示错误行。
  - 旧 `GET /api/dsh-hooks/session` 路由保留，用于回退与外部读取。
- Host 事件日志 `createHookEventLog` 新增 `subscribe(sessionId, listener)` 返回取消订阅函数，`record` 后通知 `{ sessionId, event, total, retained, revision, counts }`，`dispose` 清空 listeners。

**大致怎么实现的**

- `index.js`：`handleSessionEventsStreamRequest(request, eventLog, { heartbeatMs })` 使用 `ReadableStream`；`apply` 中通过 `connection.fetch.register` 注册 4 条路由（旧 session GET、session/stream GET、validate POST、audit GET）。
- DSH 的 `$events` 转发白名单是构建期固定的，插件无法追加，所以用 exact route + 流式 Response；DSH 的 webserver 默认 compression 为 none，仍加 `no-transform` 防止代理/压缩缓冲。
- `client.js`：`HooksSection` 的 `useEffect` 中 `connect()` fetch 流读取；`handleFrame` 处理 snapshot/update、`revision <= current` 丢弃、跳号重连；`startPolling()` 保留原 2 秒 GET 轮询作为兜底。

**真机实测要点（详见第 2.4 节）**

- 浏览器 Network 里能看到 `/stream` 长连接，事件发生后秒级出现 update；空闲 >20s 仍保持连接；断网/刷新能重连；不再每 2 秒发 GET；确认前端在流异常时回退轮询。

### 1.5 可选持久化审计日志

**做了什么**

- `config.audit`（默认关闭）：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `false` | 默认关闭，关闭时不创建目录、不写文件 |
| `path` | string | `''` | 审计目录；空则用 `$DSH_HOME/state/dsh-hooks/audit`（默认 `~/.dsh/state/dsh-hooks/audit`），支持 `~` 展开 |
| `retentionDays` | number | `30` | 启动时清理 mtime 早于该天数的文件 |
| `maxFileBytes` | number | `10485760`（10 MiB） | 单文件写入前超过该大小则轮转到下一个 part |
| `maxTotalBytes` | number | `104857600`（100 MiB） | 目录总量超限时从最旧文件开始删除 |
| `includeReason` | boolean | `true` | `false` 时顶层与 runs 都不写截断 reason |

- 文件名 `audit-<profile>-<YYYY-MM-DD>-<part>.jsonl`（日期按 UTC；profile 来自 `DSH_PROFILE`，缺省 `default`，非法字符替换为 `_`）。
- 目录创建 `0700`，文件 `0600`（打开后显式 chmod）。
- 每条事件一行 JSON：`{ v: 1, at, sessionId, profile, id?, event, subject?, outcome, durationMs, reason?, runs: [{ hook, outcome, durationMs, code?, timedOut?, reason? }] }`；`subject` 截断 120、`reason` 截断 400、`hook` 截断 80、runs 最多 64 个；不写提示词、工具输入或 stdout。
- 写入串行排队；写失败只 `warn` 一次并吞掉，不影响 hook 执行；`dispose()` flush 后关句柄且幂等。
- 按大小/日期轮转；单条记录本身超过上限时独占一个文件。
- `prune()` 在插件启动时尽力调用：按 mtime 删过期文件，再按最旧优先删除直到总量 ≤ `maxTotalBytes`；跳过当前打开的文件。
- 新增读取路由 `GET /api/dsh-hooks/audit?sessionId=…&limit=…&before=…`：
  - `sessionId` 必填（≤256），`limit` 默认 50、上限 200，`before` 为可选数字（`at` 排他上界）；非法参数 400。
  - 返回 `{ ok: true, enabled: true, sessionId, entries, hasMore, nextBefore? }`，按 `at` 新→旧，容忍坏行/非 v1 记录；关闭时返回 `{ ok: true, enabled: false, sessionId, entries: [], hasMore: false }`。
  - 每次请求扫描审计文件，成本由保留期与总量上限约束。

**大致怎么实现的**

- 独立模块 `lib/audit-log.js`（已加入 `package.json` 的 `files`）：`createAuditLog({ config, profile, env, warn, now })` 返回 `{ enabled, directory, record, query, flush, prune, dispose }`；`resolveAuditDirectory` 解析目录；`record` 构造记录并串行 enqueue；`query` 读匹配 `^audit-.*\.jsonl$` 的文件并过滤排序；`prune` 清理。
- `index.js`：`apply` 中创建 `auditLog`，通过 `createHookEventLog({ onRecord: (sessionId, event) => auditLog.record(sessionId, event) })` 把每个事件镜像到审计日志；初始化时调用 `auditLog.prune()`，插件销毁的 effect 中清理 `idleTimers` 并 `auditLog.dispose()`；注册 `/api/dsh-hooks/audit` 路由（`handleAuditRequest`）。

**真机实测要点（详见第 2.5 节）**

- 默认关闭不建目录；开启后文件/目录权限、记录字段、不包含隐私内容；轮转、清理、`includeReason:false`、查询路由和分页；重启后清理生效。

## 2. 真机实测清单（给实测同事）

建议在已安装 DSH `0.3.0-rc.4` 的 Desktop profile（如 `desktop`）上测试。**动手前务必备份 profile 配置并记录 sha256**：

```sh
cp ~/.dsh/profiles/desktop/cordis.patch.yml /tmp/cordis.patch.yml.pre-0.5.0
shasum -a 256 ~/.dsh/profiles/desktop/cordis.patch.yml
```

安装方式：把仓库目录作为本地 bundle link（**Plugins > Add plugin** 选仓库目录，或 `plugin_manager` 的 `install_bundle`），确认列表显示 0.5.0 且 `fiberPhase: active`；如果之前是 npm 安装的 0.4.0，先移除/替换为本地 link。注意：测完恢复 profile 配置后要 reload 插件/重启 DSH Desktop 验证原配置仍正常。

> 提示：hook 脚本通过会话 shell 沙箱运行，往 `~/.dsh` 写 probe log 可能 `EPERM`；探针脚本的日志一律写 `/tmp/dsh-hooks-live/...`。审计日志由 Host 进程写，不受 shell 沙箱约束，但测试时也建议把 `audit.path` 指到 `/tmp/dsh-hooks-audit-live`，避免污染真实 state 目录。

### 2.1 配置界面与校验提示

1. 打开 **Plugins**，找到 `dsh-hooks` 行，确认出现 **Configure** 入口并能打开配置页：
   - 能看到 `Enabled` 复选框、`Hooks` JSON 文本域、`System prompt` 文本域；
   - 能看到提示 `env and systemPromptOrder are YAML-only settings...`（中文对应文案）；
   - 校验通过时显示 “Validation passed.” / “校验通过” 之类成功状态，保存按钮可用。
2. 负向校验测试（编辑 `Hooks` 文本域，等 ~250ms 看提示）：
   - 输入 `{` → 本地提示 JSON 错误，保存禁用；
   - 输入 `[]` 或 `"x"` → 提示 `Hooks must be a JSON object.`，保存禁用；
   - 输入：
     ```json
     {
       "PreToolUse": [
         {
           "matcher": "(",
           "hooks": [
             { "type": "prompt", "command": "x" },
             { "type": "command", "command": "  ", "timeout": -1, "onFailure": "stop" },
             { "type": "command", "command": "node a.mjs", "timeout": 900, "once": "yes" }
           ]
         }
       ],
       "Bogus": []
     }
     ```
     预期：error hints 覆盖 `hooks.PreToolUse[0].matcher`、`hooks.PreToolUse[0].hooks[0].type`、`...hooks[1].command`、`...hooks[1].timeout`、`...hooks[1].onFailure`、`...hooks[2].once`；warning hints 覆盖 `...hooks[2].timeout`（超过 600s 上限）和 `hooks.Bogus`（未知事件）；保存禁用。
   - 输入两个完全相同的 command handler → 出现 duplicate warning；只有 warning 时保存按钮应可用。
   - 输入合法 hooks（例如 `{"PreToolUse":[{"matcher":"bash","hooks":[{"type":"command","command":"node a.mjs"}]}]}`）→ 校验通过，保存按钮可用。
3. 保存与实时生效：
   - 修改 `Enabled`（或给 `systemPrompt` 加一行标记文本）并保存；成功提示出现；
   - 检查 profile 的 `cordis.patch.yml` 中 `dsh-hooks` 行 `config` 已写入新值；
   - **不重装插件**：禁用后马上触发一次工具调用，确认 hook 不再执行/面板不再记录事件；重新启用后恢复；
   - 修改 `hooks` 后触发一次匹配调用，确认新 hooks 生效（或需要 reload 才能生效？若需 reload 请记录，这说明 volatile 字段热更新没按预期工作）。
4. 只读/异常状态（可选）：若能把 profile 文件设为只读或模拟配置服务不可用，保存应禁用或提示不可写/校验不可用，不应崩溃。
5. 如果有条件，确认没有 `configForms` 的环境（如 CLI profile）插件仍能加载，只是没有配置表单。

**需要反馈**：配置页截图、每条 hint 实际文案、保存后 YAML diff、是否需要 reload 才生效、任何控制台错误。

### 2.2 PostToolUse 输出 `content` 替换

1. 在 `/tmp/dsh-hooks-live/` 准备探针脚本（示例）：
   ```js
   // /tmp/dsh-hooks-live/post-replace.mjs
   import { readFileSync } from 'node:fs'
   const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
   process.stdout.write(JSON.stringify({
     hookSpecificOutput: {
       hookEventName: input.hook_event_name,
       content: 'LIVE_REPLACED_OUTPUT_0_5_0',
     },
   }))
   ```
   以及在配置中临时加：
   ```yaml
   PostToolUse:
     - matcher: bash
       hooks:
         - type: command
           command: node /tmp/dsh-hooks-live/post-replace.mjs
   ```
   （注意：如果原 profile 已有 `toolchain-guard` 等 hooks，临时加到同一 `config.hooks` 下或另加组；测完恢复。）
2. 发起一个 bash 工具调用（例如 `echo ORIGINAL_OUTPUT`）：
   - 预期工具结果内容显示为 `LIVE_REPLACED_OUTPUT_0_5_0`（而不是 `ORIGINAL_OUTPUT`）；
   - 会话面板出现该 `PostToolUse · bash` 行，结果为 `已替换输出` / `Output replaced`，汇总 `counts.replaced` 增加；展开看到 run 结果为 `已替换输出`；
   - 现有 hook 上下文（例如其他 hook 返回 `additionalContext`）仍能进入后续模型步骤，不应丢失。
3. `PostToolUseFailure` 替换：在 `PostToolUseFailure` 配置同一个脚本（或构造失败调用——例如不存在的工具参数/失败的 `read`），确认失败结果内容同样可被替换。
4. 数组内容块：把脚本 `content` 换成 `[{ "type": "text", "text": "LIVE_BLOCK_ARRAY" }]`，确认工具结果变为该文本。
5. 无效内容：把 `content` 改为 `42` 或 `""` 或 `[]`，确认默认不阻断（原结果保留），事件面板该 run 记为 error；再加 `onFailure: "block"` 后确认调用被阻断并提示与 content 有关的错误。
6. 与下游/阻断优先级（如条件允许）：同时配置一个返回 `additionalContext` 的 hook 与替换 hook，确认两者兼容；如果某 hook 返回 `block` 或 exit 2，确认仍是 block 优先。
7. **特别关注**：替换时下游 `value` 被丢弃；若 DSH 消费工具结果时依赖 `value` 出现异常（界面无输出/模型收不到结果/报错），请记录为缺陷并保留会话日志。

**需要反馈**：工具结果截图/文本、面板 `replaced` 行截图、错误内容/`onFailure` 的实现结果、是否出现 `content` 与 `value` 相关问题。

### 2.3 Notification 四类来源

1. 在 `/tmp/dsh-hooks-live/notify.mjs` 写探针（log 到 `/tmp/dsh-hooks-live/notify.log`，写完整 stdin JSON 即可，参考 `test/events.test.mjs` 的 `logScript` 写法），配置 `Notification` matcher（可先用 `*`，再分别用 `permission_prompt` / `question` / `idle_prompt` / `error` 测 matcher）：
   ```yaml
   Notification:
     - matcher: '*'
       hooks:
         - type: command
           command: node /tmp/dsh-hooks-live/notify.mjs
   ```
2. **`permission_prompt`**（审批交 UI）：
   - 临时让某工具调用需要审批（例如配置一个 `PreToolUse` hook 返回 `ask`，或触发 DSH 原生审批工具）；
   - 若同时配置了 `PermissionRequest` hook 且它返回 no decision（退出 0 无输出）→ 应交给 UI 并记录一条 `notification_type: "permission_prompt"`、`tool_name`、`tool_use_id`、`reason` 的载荷；
   - 再让 `PermissionRequest` hook 返回 `allow`（`{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}`）→ 不应产生 `permission_prompt` 载荷；
   - 点击 UI 的允许/拒绝完成调用。
3. **`question`**：
   - 触发 `ask_user_question`（提问）工具，或任何走 `user-questions/request` 的交互；
   - 预期 DSH 提问 UI 正常出现（没有被我们的监听器卡住或抢占），探针收到 `notification_type: "question"`、`title`（第一条问题 header）、`message`（问题文本拼接）、`question_count`、`tool_use_id`；
   - 回答后会话继续正常。
4. **`idle_prompt`**：
   - 在 profile 配置中临时加：
     ```yaml
     idleNotification:
       enabled: true
       delaySeconds: 3
     ```
   - reload 后发起一轮对话并让它进入空闲；等待约 3–5 秒，确认探针收到 `notification_type: "idle_prompt"`、`title: "Waiting for input"`；
   - 再测取消：空闲等待期间立刻发消息让 agent 变 running（或进行提问/触发 error），确认不会收到迟到的 `idle_prompt`；
   - 测完恢复 `idleNotification.enabled: false`（或删除临时配置）。
5. **`error`**：
   - 复现一次 `agent/error`（例如 0.4.0 实机那样把默认模型临时设为不存在的 id，或触发其它错误）；
   - 确认收到 `notification_type: "error"`、`message` 为错误文本、`turn` / `step` 存在；
   - 确认 error 后空闲计时器被清除。
6. matcher 验证：把 `Notification` matcher 设为 `question` 时，只有 question 载荷触发探针；设为 `*` 时四类都触发。确认 `Notification` 仍只观察，不影响审批/提问 UI 行为。

**需要反馈**：每类载荷的完整 JSON、matcher 实际匹配结果、空闲计时器取消情况、提问 UI 是否正常。

### 2.4 SSE 推送

1. 配置至少一个会触发事件的 hook（如 `PreToolUse`），打开一个 Session，打开 Session 面板的 **钩子事件** 分区；同时打开浏览器 DevTools > Network（筛选 `stream` 或 `/api/dsh-hooks/`）。
2. 确认面板挂载后发出 `GET /api/dsh-hooks/session/stream?sessionId=…&limit=200`：
   - 请求处于 pending/streaming，响应头 `content-type: text/event-stream; charset=utf-8`、`cache-control: no-store, no-transform`；
   - 控制台/响应里能看到 `event: snapshot`（首次）和随后的 `event: update`；
   - 触发一次工具调用，面板行应**立即**（远小于 2 秒）出现，而不是等轮询窗口；Network 里不应再出现每 2 秒一次的 `GET /api/dsh-hooks/session?...` 轮询请求。
3. 保持 Session 空闲 >20 秒，确认连接不中断（应有 `: ping` 注释或连接保持）。
4. 刷新页面或切换 Session 再切回来：
   - 旧连接关闭，新连接建立并收到新的 `event: snapshot`；
   - 事件列表与当前 Session 一致，不串会话。
5. 回退逻辑（可选但建议）：
   - 临时把 Stream 路由不可用（例如通过代理/拦截或临时改 client 路由名测试，不要留改动）→ 面板应回退到每 2 秒轮询 `GET /api/dsh-hooks/session`，功能仍可用；
   - 或直接确认旧 GET 路由单独请求正常返回 JSON 且带 `cache-control: no-store`。
6. 断流重连：模拟网络抖动/断开后恢复，确认按退避重连并拿到新快照；revision 跳号时不会丢最后列表或卡死。
7. 同时检查 `PostToolUse` 的 `replaced` 更新能否实时推送到面板（与 2.2 联合测试）。

**需要反馈**：DevTools 截图（请求头/事件帧）、事件出现延迟观感、是否还有 GET 轮询、长连接保持/重连情况、面板是否 RT 更新 `replaced`。

### 2.5 审计日志

1. 默认关闭验证：不配置 `audit` 时，检查默认目录 `~/.dsh/state/dsh-hooks/audit` 不应因为插件加载而新建（如果之前不存在）。
2. 临时在 profile 配置中加：
   ```yaml
   audit:
     enabled: true
     path: /tmp/dsh-hooks-audit-live
     retentionDays: 30
     maxFileBytes: 1200
     maxTotalBytes: 5000
     includeReason: true
   ```
   删除旧目录 `rm -rf /tmp/dsh-hooks-audit-live`，reload 插件/重启 DSH。
3. 触发若干 hook 事件（例如多次 `PreToolUse` bash 调用，包含一次阻断/一次 context/一次替换更好），然后检查 `/tmp/dsh-hooks-audit-live`：
   - `ls -la`：目录权限应为 `drwx------`（0700），文件权限 `-rw-------`（0600）；
   - 文件名形如 `audit-desktop-YYYY-MM-DD-1.jsonl`（profile 名来自 `DSH_PROFILE`，日期按 UTC）；
   - 文件内容是每行一条 JSON：`v:1`、`at`、`sessionId`、`profile`、`event`、`subject`、`outcome`、`durationMs`、`runs` 等；**不包含** prompt 文本、`tool_input` 或 stdout；
   - 3 个事件左右后（视记录大小）应出现 `-2.jsonl` 轮转（`maxFileBytes: 1200` 下可能部分文件由 2–3 条记录组成，单条记录大于 1200 字节时可能独占一个文件，属预期）。
4. 查询路由：在已认证的 DSH Web 页面（DevTools Console 或 Network 请求）调用（把 `sessionId` 换成当前会话 id）：
   ```js
   await (await fetch('api/dsh-hooks/audit?sessionId=<SESSION_ID>&limit=2')).json()
   ```
   预期：
   - 返回 `{ ok: true, enabled: true, sessionId, entries, hasMore, nextBefore? }`，`entries` 新→旧，`limit` 生效；
   - 若 `hasMore: true`，用 `before=<nextBefore>` 再请求，得到更旧的一页且不重复；
   - 缺少 `sessionId` 请求返回 400；`before=abc` 返回 400；
   - 临时把 `audit.enabled` 设为 `false` 并 reload 后，同一请求返回 `{ ok: true, enabled: false, entries: [], hasMore: false }`。
5. 隐私开关：把 `includeReason` 设为 `false` 并 reload，再触发一次带 reason 的事件（如阻断），确认顶层与 `runs[].reason` 都不存在。
6. 清理：
   - 保留期：在 `/tmp/dsh-hooks-audit-live` 里放一个旧 mtime 的 `audit-desktop-2020-01-01-1.jsonl`（`touch -t 202001010000`），reload 插件/重启 Host，确认启动时被删除（默认保留 30 天；若想更快可设 `retentionDays: 0` 但注意当前打开文件会被跳过）；
   - 总量：用 `maxTotalBytes: 5000` 多生成几个 part（或放几个较大文件），重启后确认最旧文件被删到总量 ≤ 上限（当前打开文件可能保留）。
7. 默认目录（可选）：在确保不影响真实数据的前提下（例如设置 `DSH_HOME=/tmp/dsh-home-audit-test` 或临时把 `audit.path` 留空），确认默认写 `$DSH_HOME/state/dsh-hooks/audit`；测完删除 `/tmp/dsh-hooks-audit-live` 并恢复配置。

**需要反馈**：`ls -la`、文件名列表、抽样 JSON 行、权限、查询与分页结果、轮转/清理观察、是否发现隐私字段泄漏。

## 3. 新接口与配置速查

### 路由（都只在可选 `connection` 服务存在时注册）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/dsh-hooks/session?sessionId=&limit=` | 旧会话事件列表；默认 50，最大 200；`cache-control: no-store` |
| GET | `/api/dsh-hooks/session/stream?sessionId=&limit=` | SSE：`snapshot` 后增量 `update`，20s `: ping`；头含 `text/event-stream`、`no-store, no-transform`、`x-accel-buffering: no` |
| POST | `/api/dsh-hooks/validate` | body `{ hooks }`；返回 `{ ok, valid, hints }`；坏 JSON/非对象 400 |
| GET | `/api/dsh-hooks/audit?sessionId=&limit=&before=` | 审计 JSONL 查询；`sessionId` 必填；`limit` 1..200 默认 50；`before` 排他时间戳；返回 `{ ok, enabled, sessionId, entries, hasMore, nextBefore? }` |

### Host 导出（`index.js`）

新增：`collectHookHints(hooks)`、`validateHookConfig(hooks)`、`handleSessionEventsStreamRequest(request, eventLog, options?)`、`handleValidateRequest(request)`、`handleAuditRequest(request, auditLog)`。`lib/audit-log.js` 导出 `createAuditLog`、`resolveAuditDirectory`。

### 配置字段（0.5.0 相关）

- `enabled` (volatile, default true)
- `hooks` (volatile, default {})
- `systemPrompt` (volatile, default '')
- `idleNotification: { enabled: false, delaySeconds: 60 }`
- `audit: { enabled: false, path: '', retentionDays: 30, maxFileBytes: 10485760, maxTotalBytes: 104857600, includeReason: true }`
- 其余 `env`、`systemPromptOrder: 995` 不变；`env`、`systemPromptOrder`、`idleNotification`、`audit` 为 YAML-only。

## 4. 已知限制与需要特别留意的假设

- **全部 0.5.0 功能未实机验证**，上文的源码级核对不能替代真机验证。
- 配置页依赖 DSH `0.3.0-rc.4` 的 `configForms` 与 `plugins.row.config` slot；`inject: () => ({ settings: scope.configForms.get('dsh-hooks') })` 的注入形态如果和真实 slot 渲染不一致，配置页可能空白/报错，请优先反馈截图和控制台报错。
- 配置页保存后依赖 `.volatile()` 字段热更新；若必须重载插件/重启 DSH 才生效，请记录。
- `user-questions/request` 监听器是否能在 root 作用域收到所有会话的提问请求是源码推断，需实测确认 `question` 通知和提问 UI 都正常。
- `agent/status` 的 idle/running 事件时序决定 `idle_prompt`；若空闲触发过早/过晚或不取消，请记录事件顺序（可在探针里记录 `notification_type`、时间和当前 `agent.status`）。
- SSE 能否穿过 DSH 内置 HTTP bridge 且不被缓冲是重点观察项；如果事件延迟明显（例如 2 秒才到）或连接很快断开，请抓 Network 响应头和 timing。旧 GET 轮询仍保留，面板在流不可用时应能回退。
- `content` 替换时丢弃下游 `value` 是按 DSH 源码里 `PostToolDecision` 不能同时带 `value` 与 `content` 的约束实现的；真实工具消费者是否接受缺少 `value` 的决策需实机确认。
- 审计功能只保存截断后的元数据（不含提示词/工具输入/stdout），但本身仍是本地敏感运维日志；默认关闭，测试完请清理临时目录并恢复配置。
- 审计写失败只警告一次且不阻断 hooks；`prune()` 跳过当前打开文件，跨启动才清理；查询每次扫描审计文件，由 `retentionDays` / `maxTotalBytes` 限制规模。
- `engines.dsh` 已提高到 `>=0.3.0-rc.4 <0.4.0`；0.2.x 不再声明支持（代码仍保留可选 `connection`/`connection.fetch` 降级）。
- 本地的 `AGENTS.md` 已作为仓库说明文件提交（`docs: add AGENTS.md contributor guidance`），工作区保持干净。

## 5. 测试与发布检查复跑

```sh
cd /Users/leo/Documents/deepseek-harness/plugins/dsh-hooks

node --check index.js
node --check client.js
node --check lib/audit-log.js

npm ci
npm test        # 预期 78 tests, 78 pass

# check:release 要求 git 工作区干净；当前仓库已提交 AGENTS.md 且工作区干净，可直接运行：
npm run check:release
# 如果工作区有未提交改动，改用干净 worktree：
# git worktree add /tmp/dsh-hooks-release-check HEAD
# (cd /tmp/dsh-hooks-release-check && npm run check:release)
# git worktree remove /tmp/dsh-hooks-release-check
```

## 6. 测试后恢复与回滚

1. 恢复 profile 配置到备份并比较 sha256：
   ```sh
   cp /tmp/cordis.patch.yml.pre-0.5.0 ~/.dsh/profiles/desktop/cordis.patch.yml
   shasum -a 256 ~/.dsh/profiles/desktop/cordis.patch.yml
   ```
   重新加载插件/重启 DSH Desktop，确认原来的 `toolchain-guard` 仍拦截 `brew install --dry-run node`，且探针日志不再新增。
2. 删除临时文件：`/tmp/dsh-hooks-live/`、`/tmp/dsh-hooks-audit-live/`、临时脚本；如果测了空闲通知/审计，确认 profile 中临时字段已去掉或恢复 `enabled: false`。
3. 若需要回滚插件版本：在 Plugins 中移除本地 link，重装已发布的 `@will2zhaoyc/dsh-hooks@0.4.0`（本次没有发布 0.5.0）。
4. 本次未创建任何定时任务或后台服务；探针 hook 恢复配置后即失效。

## 7. 需要实测同事反馈的内容

- DSH 版本、profile 名、安装方式（local link / 其他）
- 5 项功能各自的通过/失败结论；失败时附：操作步骤、预期/实际、截图或控制台报错、相关会话 ID/时间点、探针日志片段
- 配置页保存是否立即生效（无需 reload）以及 YAML 实际写入内容
- SSE Network 截图/响应头、是否有回退轮询
- 审计文件列表/权限/样例记录与查询结果
- 任何文档与真实行为不一致之处（请标明是代码缺陷还是文档需要修订）