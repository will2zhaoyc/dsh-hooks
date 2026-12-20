# Verification

Date: 2026-12-20 (Asia/Shanghai)
Version: `0.5.0`
Profile: `desktop`
Bundle: `@will2zhaoyc/dsh-hooks`
Install: local bundle link

## 0.5.0 复核（2026-12-20）

Running DSH: `0.3.0-rc.4`, profile `desktop`, linked checkout
`/Users/leo/Documents/deepseek-harness/plugins/dsh-hooks`. The plugin was
reloaded in the running Host. A temporary probe hook and audit config were
written only into the profile while testing; the original profile was restored
byte-for-byte (sha256 `4c352b41c33af9e90d5ad84e0747f37db5748594786e7dc0a160c36f74632dd9`)
and the guard denied the forbidden `brew install --dry-run node` after restore.
The same hash held after the final configuration-UI removal check. Temporary
probe files are outside the repo and were not part of the deliverable.

| Check | Result |
|---|---|
| Syntax | `node --check index.js`, `client.js`, `lib/audit-log.js`, `scripts/test.mjs` pass |
| Unit suite | `DSH_PROFILE=desktop DSH_HOME=/tmp/dsh-home-not-default npm test`: **83 tests, 83 pass, 0 fail** (12 hook-runner, 47 event-handler, 16 audit module, 5 client module, 3 toolchain example). `scripts/test.mjs` removes the inherited `DSH_PROFILE` and `DSH_HOME`, making this the same result outside DSH |
| Release preflight | `node scripts/check-release.mjs` passes on a temporary clean snapshot of the final working tree; the real checkout remains intentionally uncommitted |
| Package contents | `npm pack --dry-run --json` lists 22 files. The only packaged files under `docs/` are `docs/DETAIL.md` and `docs/zh.md`; `ISSUES`, `TEST-MATRIX`, `VERIFICATION`, `RELEASE`, `MARKETPLACE`, and `ASSETS` stay repository-only. All relative links in the six packaged Markdown files resolve to packaged files. |
| Configuration UI removed (CUA) | After reloading the linked plugin, opened **插件** → **查看 DSH 钩子** in the real Desktop window. The bundle description now says configuration is in its DSH Config and no longer advertises a form. **包含的组件** shows `共 1 个 · 1 运行中`; the component card has only the enable switch, with no Configure/configuration button, hook editor, format, save, or validation controls. The accessibility tree contains neither `钩子设置` nor a configuration-slot control. |
| Live hooks and SSE after removal | While the Session panel was open on this Session, the panel reported `2 次事件 · 1 次拦截`. A real Bash call (`printf 'config-ui-removed-live-check\n'`) succeeded and the panel changed to `3 次事件 · 1 次拦截` with a new `PreToolUse · bash 已放行 · 3 个钩子` row without navigation. The next shell had `BASH_ENV=/Users/leo/.dsh/hooks/mise-bash-env.sh`, and `brew install --dry-run node` was still denied by `toolchain-guard`. |
| Real PreToolUse payload | Temporary hook logged real stdin: `{"hook_event_name":"PreToolUse","session_id":"session-11c97…","cwd":"/Users/leo/Documents/deepseek-harness/plugins","tool_name":"bash","dsh_profile":"desktop",...}`. `profileContext.name` works even when the Host process has no shell-injected `DSH_PROFILE` |
| Live enabled toggle | A volatile-only profile edit made the probe stop receiving Bash events, removed `HOOKS_LIVE_ENV` / `BASH_ENV` from the next shell, and removed the DSH system prompt section; restoring `enabled: true` restored env, prompt, and hooks. |
| Audit hardening | Existing directory started `0755`; after a live write it was `0700`, file was `0600`, filename `audit-desktop-2026-12-20-1.jsonl`, and the sampled entry had `"profile":"desktop"`. Audit writes came from the real running hooks. Same-timestamp pagination is unit-tested (`nextCursor`/`nextBefore` two-page result 4/4, no duplicates) |
| Denial protection | A real `PreToolUse` hook denied with `LIVE_PRE_HOOK_DENIAL_20261220`. The bash tool returned `Error: LIVE_PRE_HOOK_DENIAL_20261220`, the marker file was not created, the probe confirmed `PostToolUse` ran with `tool_response.isError: true`, and the audit row was `outcome:"observed"` with `reason:"replacement skipped for upstream HookDeniedError"`. The replacement text `LIVE_POST_HOOK_OVERRIDE` did not appear |
| Live question Notification | The real `ask_user_question` card appeared for `DSH hooks live test` and returned `answers:[{id:"live-question-probe",selected:["已收到"]}]`. The temporary Notification probe received one payload with `hook_event_name:"Notification"`, `notification_type:"question"`, `dsh_profile:"desktop"`, `title:"DSH hooks live test"`, `message` and `question_count:1`. |
| Generic output replacement | A real Bash call returned `REPLACED_LIVE_TEXT_20261220` instead of its original stdout, followed by the separate injected `REPLACED_LIVE_CONTEXT_20261220`. The Session panel showed `PostToolUse · bash 已替换输出 · replace-success.mjs`. A real failing `read` returned `REPLACED_FAILURE_TEXT_20261220`; the probe payload had `isError:true` / `FsError`, and the panel showed `PostToolUseFailure · read 已替换输出 · replace-failure.mjs`. Audit had `outcome:"replaced"`. |
| Live SSE / re-apply | With the Session panel open, a new Bash call increased `39 次事件` to `41 次事件` and inserted fresh `PostToolUse`/`PreToolUse` rows without switching sessions. Adding `audit` (a non-volatile field) caused a real re-apply: the old `41 次事件` list disappeared instead of staying stale, and a following Bash call produced a reconnected `2 次事件` list plus live rows. This confirms plugin-owned stream teardown and client reconnect on the actual Web UI. |
| Restore | `shasum -a 256` equals the backup after both probe batches; environment probe keys are gone; toolchain guard still denies |

The checks of question Notification, generic output replacement, and SSE
re-apply/reconnect were run earlier in the same 0.5.0 cycle. The final removal
check reloaded the plugin and re-exercised the bundle/component UI, the Session
panel update path, env injection, and the guard.

## 0.4.0 引擎升级（实机验证）

Running DSH: `0.3.0-rc.4` (`Runtime.getVersion`), profile `desktop`, bundle
linked to this checkout. The 0.4.0 event API was checked against the installed
DSH source (`dsh-cordis-host-runner/src/api-catalog.ts`,
`dsh-tools/src/contracts.ts`, `dsh-tools/src/pipeline.ts`,
`dsh-user-approval/src/index.ts`, `dsh-subagent/src/types.ts`).

| Check | Result |
|---|---|
| Syntax | `node --check index.js` and `node --check client.js` pass |
| Unit suite | 51 tests, 51 pass (12 hook-runner, 35 event-handler, 3 toolchain example, 1 client module) |
| `approval/request` shape | waterfall `(req, next)` → `ApprovalOutcome` (`'allowed-once'` / `'rejected'`); `req` has `agent`, `toolName`, `callId`, `reason`, no arguments; listener registered with `{ prepend: true }` |
| `tools/post-execute` shape | waterfall `(exec, result, next)` → `PostToolDecision`; result has `isError`, `content`, `value`, `error.message`; contexts merge with `decision.additionalContexts` |
| `subagent/start` shape | emit-only with `id`, `parentSessionId`, `runId`, `provider`, `local` |
| `session/event` `compaction/start` | data has `compactionId` and optional `sourceCommandId`; used to derive `manual` / `auto` trigger matcher |
| Release preflight | `npm run check:release` passes on a clean copy of the final working tree; the real tree still needs to be committed before publishing |

### Defects found during this live pass

Two code defects were found and fixed in `index.js`; each has a regression test
in `test/events.test.mjs`.

- **BUG-11 (non-blocking exit ignored JSON stdout).** `PreToolUse` (and the
  other decision hooks) honored a structured decision printed on exit `1`,
  although the README and Claude Code treat every exit other than `0` / `2`
  as a non-blocking error whose stdout is ignored. Live reproduction: a
  `PreToolUse` probe that printed a `deny` decision and exited `1` blocked the
  tool. The engine now returns an `error` run and ignores stdout for non-zero
  exits before parsing JSON; after reload the same probe let the tool run.
- **BUG-12 (subagent cwd).** `SubagentStart` and `SubagentStop` used the Host
  process cwd for `cwd` and `DSH_PROJECT_DIR`. Live `SubagentStart` showed
  `/Users/leo/.dsh/profiles/desktop` while the child session header cwd was
  `/Users/leo/Documents/deepseek-harness/plugins`. The handler now resolves the
  live child Agent (falling back to the parent Agent) through
  `ctx.get('agents')`; the re-run payload and env both showed the Session cwd.

### Live checks

The existing profile config was backed up, temporary probe hooks were added to
the `dsh-hooks` Config, and `plugin_manager set_plugin` on
`include:dsh-hooks` was used to recompose the source and Config
(`application: applied`, `warnings: []`). Probe payloads and hook environment
were recorded to a temporary log. The original Config was restored afterwards
(sha256 equal to the backup), reloaded, and the toolchain guard still denied a
forbidden `brew install`.

| Check | Result |
|---|---|
| Runtime Config | `Config.listConfigs` lists `include:dsh-hooks` with `patchId: dsh-hooks`, `status: schema` |
| Client slot | `Slots.listSubTree` on `conversation.session.panel.section` lists the `dsh-hooks` occupant at `order: 120`, `active: true` |
| `PermissionRequest` allow | A `PreToolUse` hook asked for a bash call; `approval/request` delivered `PermissionRequest` with the same `tool_use_id`, `reason`, and cached `tool_input.command`; returning `allow` produced `approval/decided` `allowed-once` 67 ms later, the dialog never appeared, and the bash command executed |
| `PermissionRequest` deny | Returning `deny` produced `approval/decided` `rejected` in about 60 ms; the bash command did not run (marker file absent). DSH maps the outcome to an `ApprovalError` with code `APPROVAL_REJECTED` and text `the user rejected tool "bash"`; the hook message is recorded in the hook event log but DSH's `ApprovalOutcome` cannot carry it to the tool feedback |
| `PostToolUseFailure` | A `read` of a missing file produced `PostToolUseFailure` with `error` text, `is_interrupt: false`, and `tool_response.isError: true`; no `PostToolUse` row fired for that call |
| `PostToolUse` / fallback | A successful `read` fired only `PostToolUse`. A bash call rejected by argument validation (`isError: true`) fired `PostToolUse` when no `PostToolUseFailure` hook matched, with `tool_response.isError: true` |
| `SubagentStart` | A `subagent` spawn delivered `session_id` = `agent_id` = child id, `parent_session_id` = this Session, `provider` / `agent_type` = `spawn`, `run_id`, `local: true`; after BUG-12 the payload `cwd` and `DSH_PROJECT_DIR` equal the child Session cwd |
| `once: true` | With `once: true` on a `PreToolUse` bash hook, the probe log recorded one hit across the Session's many bash calls (one per plugin instance; a reload creates a new once tracker) |
| `async: true` | A `PreToolUse` async hook logged its start, the bash tool logged its own start 88 ms later, and the hook logged completion about 4.0 s after that: the tool did not wait. The rendered completion row was verified in the additional live pass below |
| `onFailure: "block"` | A `PreToolUse` hook exiting `1` with stderr denied the bash call with `Error: LIVE_ONFAIL_BLOCK_REASON_040`; the Session log has `error.name: HookDeniedError`, `error.code: HOOK_DENIED`, and the marker file was not created |
| `PostToolUse` context | A hook returning `hookSpecificOutput.additionalContext` on a bash call delivered `LIVE_HOOK_CONTEXT_MARKER_040` into the next model step (the notice-shaped message arrived after the tool result) |
| Hook environment | `DSH_HOOKS=1`, `DSH_HOOK_EVENT`, `DSH_HOOK_SESSION_ID`, and `DSH_PROJECT_DIR` were present and correct for `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, and (after BUG-12) `SubagentStart` |
| Restore | Config sha256 equals the backup; no probe log line was added after reload; `brew install --dry-run node` was still denied by `toolchain-guard` |

### Additional live pass (2026-12-19, later in the same session)

After a DSH Desktop restart, Computer Use had accessibility and screen
recording permission, so the items that were only unit-tested above were
exercised in the running app. The profile was backed up again, temporary
hooks were added to `dsh-hooks` Config, and the config was restored to the
same sha256 afterwards.

| Check | Result |
|---|---|
| Rendered Session panel | Opened the Session panel with the accessible button. The `钩子事件` region rendered `57 次事件 · 2 次确认请求 · 25 次异常` (the exceptions were probe runs before the probe log path was fixed, below), newest-first rows `PreToolUse · bash 已记录 · probe.mjs` and `已放行 · 4 个钩子`, and an expanded row showing `时间：2026/12/19 21:18:02 · 耗时：3.1s` plus `已记录 · probe.mjs · 3.1s` |
| `async: true` completion row | The separate `已记录 · probe.mjs` row appeared for the same bash call as the synchronous `已放行 · 4 个钩子` row (the screenshot/tree was read after the panel's 2 s poll window); expanding it showed the 3.1 s async run |
| `PermissionRequest` no decision → UI | In a temporary session (`session-8e918282…`): `PreToolUse` returned `ask`, the `PermissionRequest` probe exited 0 with no stdout, DSH showed `等待审批` / `审批详情` with `拒绝` and `允许一次`; clicking `允许一次` executed `echo HOOKS_UI_ASK_TEST_2` and returned the marker. The session log has `approval/asked` reason `HOOKS_UI_ASK_TEST` → `approval/decided` `allowed-once` |
| `SessionStart` plain-text | A new session showed `SessionStart · startup 已注入上下文 · HOOKS_START_TEXT_MARKER` before the first reply; the probe log recorded `start-text` with `source: startup`; the child-session log contained the marker |
| `UserPromptSubmit` plain-text | In the same new session the next prompt (whose text did not contain the marker) produced `UserPromptSubmit 已注入上下文 · HOOKS_PROMPT_TEXT_MARKER`; the probe log recorded `prompt-text` and the injected message appeared in the transcript |
| `PreCompact` | Temporarily enabled `compaction-basic` and `command-compact`; `/compact` returned `已压缩 30 条历史记录（约 24847 tokens）`. The probe received `PreCompact` with `trigger: "manual"`, `compaction_id` and `source_command_id`; the Session log has the matching `compaction/start` / `compaction/end` pair |
| `Notification` | Temporarily set the default model to a nonexistent id and reloaded; a new session's message failed with `本轮运行失败` and the provider's model-name error. The probe received `Notification` with that `message`, `session_id`, `cwd`, `turn`, `step` |
| Restore | The `cordis.patch.yml` sha256 equals the backup; probe records stop at 21:21:36; compaction plugins and the default model were restored; the two temporary sessions (`复述 Hook 注入的文本`, `HOOKS_START_TEXT_MARKER`) were archived |

The first probe log path was under `~/.dsh`, which the DSH shell sandbox rejected
with `EPERM` (hook commands inherit the session's workspace-write policy). The
probe was changed to write its log under `/tmp`, after which all rows above
passed; this is a test-setup caveat, not an engine defect.

Remaining limits: `PermissionRequest` exit-2 delegation and `PreCompact`'s
automatic trigger remain unit-tested only (manual `/compact` was live-tested);
`updatedInput` remains unsupported by DSH. `once` state is in-memory, so a
plugin reload starts a new tracker. The authenticated event route was not
called directly; the rendered panel exercised it through the client.

## 0.3.0 会话面板钩子事件

Running DSH: `0.3.0-rc.3`. The bundle was reinstalled from this checkout as a
local link (pnpm reported `@will2zhaoyc/dsh-hooks 0.3.0 <- …/plugins/dsh-hooks`)
after removing the previous npm copy. `plugin_manager` returned `application:
applied`, `enabled: true`, and no warnings. A later `set_plugin` on
`include:dsh-hooks` recomposed the latest source.

| Check | Result |
|---|---|
| Host Config | `Config.listConfigs` lists `include:dsh-hooks` with `patchId: dsh-hooks` and `status: schema` |
| Client slot | `Slots.listSubTree` on `conversation.session.panel.section` lists the `dsh-hooks` occupant at `order: 120`, `active: true` |
| Client module | `client.js` passes `node --check`; the manifest exports `./client` and declares `dsh.client` (`platform: web`, `immediately: true`) |
| Unit suite | 34 tests, 34 pass (8 hook-runner, 22 event-handler, 3 toolchain example, 1 client module) |
| Session event log | bounded newest-first snapshots with a lifetime `total` and `counts` over retained events (`retained`); a missing `sessionId` returns HTTP 400 and `cache-control: no-store` is set |

### Verification limits

- Computer Use reported `screenRecording: false` and `accessibility: false`,
  and the Web endpoint returns 401 without the authenticated browser session,
  so the page could not be captured or interacted with. Only the live slot
  occupant was verified; the rendered panel and authenticated GET were not
  exercised end to end at that point.
- The session events route and the hook event log are covered by unit tests in
  `test/events.test.mjs`; the UI polls `GET /api/dsh-hooks/session` from the
  registered Session panel section when a browser page is connected.
- A read-only UI/UX source review checked the client and the host Session
  panel CSS. Fixes applied after that review: summary counts now cover the
  loaded retained window (with a `Latest N of M events` label after eviction);
  readable labels use host label colours instead of low-contrast state
  colours (state tone stays on the decorative dot); `asked` reads as an
  approval request rather than a live pending count; poll failures keep the
  last list and show a retry line; the expanded view repeats the full event
  title; and the busy summary is no longer an `aria-live` region.

### Rendered evidence (user-provided screenshot)

The user later supplied a screenshot of the running Desktop Web surface for
this Session. It shows the `钩子事件` section beneath `上下文` (dsh-context),
with the summary `6 次事件 · 1 次拦截` and six newest-first
`PreToolUse · bash` rows: five `已放行 · 3 个钩子` rows at 23:02:40–23:03:30
and one earlier `已拦截 · toolchain-guard 拦…` row at 23:02:33. The section
renders at the intended order, the summary/row wording and status tones match
the design, the blocked reason is clipped inside its row, and the light theme
is legible. A follow-up user screenshot expands the 23:03:30 row and shows the
repeated full title, `时间：2026/12/16 23:03:30 · 耗时：200ms`, and three
per-hook runs: `已放行 · toolchain-guard.mjs · 81ms`,
`已放行 · model-ops-guard.mjs · 62ms`, and
`已放行 · release-guard.mjs · 57ms` (81 + 62 + 57 = 200ms). This confirms the
disclosure, expanded details, full-title repeat, and the per-run fields.
The Retry state, folding when two or more rows are hidden, dark theme, and
keyboard interaction remain visually unverified.

## 0.2.0 原生配置与 shell

Running DSH: `0.3.0-rc.3`. During verification the plugin was installed from this
checkout as a local bundle link. The profile's
`~/.dsh/profiles/desktop/cordis.patch.yml` carries the plugin's DSH Config on
the `dsh-hooks` line (`enabled`, `hooks`, `env`, `systemPrompt`,
`systemPromptOrder: 995`) instead of an external JSON file.

| Check | Result |
|---|---|
| DSH plugin Config schema | visible with `enabled`, `hooks`, `env`, `systemPrompt`, and `systemPromptOrder` |
| Profile patch Config | `dsh-hooks` line in `cordis.patch.yml` provides `hooks`, `env`, inline `systemPrompt`, `systemPromptOrder: 995`, `enabled: true` |
| `PreToolUse` guard | `brew install --dry-run node` denied with the mise correction; executed through injected `ctx.shell` |
| `BASH_ENV` | `~/.dsh/hooks/mise-bash-env.sh`; project `.mise.toml` selected Node `22.23.1` |
| Fresh-session system prompt section | `Marker: DSH-HOOKS-2026-12` |
| Fresh-session workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

Hook commands run through the injected `ctx.shell` service with JSON stdin and
`DSH_HOOKS=1`; they inherit the Host executor's policy. The unit suite exercises
the same route with the fake shell in `test/shell.mjs`.

## Unit tests

```sh
npm ci
npm test
```

Result: 51 tests, 51 pass, 0 fail: 12 hook-runner, 35 event-handler, 3
toolchain-example tests, and 1 client-module test. Coverage includes matchers,
hook flattening/dedupe/config warnings, `once` tracking,
JSON/decision parsing, command-hook stdin/stdout, exit codes, timeout killing,
routing through the injected shell service, DSH hook environment variables,
`onFailure:"block"`, parallel execution and precedence, `async` background
hooks, plain-text context, `PostToolUseFailure` and its fallback,
`PostToolUse` waterfall merging, `PermissionRequest` (allow/deny/delegate,
cached `tool_input`, `prepend`), `SubagentStart` (including its session cwd),
ignored JSON stdout on non-zero exits, native Config
defaults/schema, `env`/`systemPrompt`, disposal cleanup, the bounded event
log, the session events route, and SessionStart/SubagentStop recording. See
[TEST-MATRIX.md](TEST-MATRIX.md) and [ISSUES.md](ISSUES.md).

## Capability gaps (current DSH seams)

- `PreToolUse` and `PermissionRequest` cannot rewrite `tool_input` /
  `updatedInput`; DSH logs arguments before policy and `approval/request`
  returns an outcome only.
- `SubagentStart`, `SubagentStop`, `PreCompact`, `SessionEnd`, and
  `Notification` are observer-only because their DSH events are emit-only or
  lack a pre-waterfall.
- `Stop` is implemented via `agent/turn-stopping` + `agent.steer`, with a
  two-attempt loop guard; live-tested with `stop_hook_active:false` → `true`.
- `async: true` hooks cannot decide or inject context; `onFailure` has no
  effect on `Stop` / `SubagentStop`.

## Historical: 0.1.1 (2026-12-14)

The sections below describe the prior file-config release and are kept for the
record. Its live checks were recorded on DSH `0.2.2-rc.5`; the compatibility
check was run on `0.3.0-rc.2`.

### DSH 0.3 compatibility

Running DSH: `0.3.0-rc.2`. The profile had `0.1.0` installed; the plugin code is
unchanged in `0.1.1`, which widens `engines.dsh` to `>=0.2.2-rc.5 <0.4.0`.

| Check | Result |
|---|---|
| `list_plugins` row | `enabled: true`, `fiberPhase: active` |
| `PreToolUse` guard | `brew install --dry-run node` denied with the mise correction |
| `BASH_ENV` | `~/.dsh/hooks/mise-bash-env.sh`; project `.mise.toml` selected Node `22.23.1` |
| Fresh-session system prompt section | `Marker: DSH-HOOKS-2026-12` |
| Fresh-session workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

Relevant upgrade guide: `v0.2.2-rc.5/system-prompt-integrations`. The plugin is
a section provider, not a system-message consumer, and the fresh-session check
passed, so no migration is required. Checked current DSH 0.3 signatures for
`agent/created`, `agent/pre-step`, `agent/turn-stopping`, `agent/disposed`,
`agent/error`, `subagent/end`, `session/event`, `session/disposed`, and
`PromptSection`; all remain compatible.

### Live checks

| Check | Observed |
|---|---|
| `brew install --dry-run node` | denied by `~/.dsh/hooks/toolchain-guard.mjs`, suggests `mise use -g node@lts` |
| `brew list --formula \| wc -l` | `2` (allowed) |
| `docker context show` | `orbstack` (allowed) |
| `node --version` (default workspace) | `v26.14.0` (global mise `lts`) |
| `.mise.toml` project (node 22.23.1), `workdir` set | `node --version` → `v22.23.1`, `mise current node` → `22.23.1` |
| `BASH_ENV` in shell | `~/.dsh/hooks/mise-bash-env.sh` |
| System prompt section | `Marker: DSH-HOOKS-2026-12` |
| Workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

### Hook event checks

Temporary hooks were added, tested, then removed:

| Event | Probe | Observed |
|---|---|---|
| `SessionStart` | temporary marker in a project with `.mise.toml` | marker injected into the first user message |
| `UserPromptSubmit` | temporary `additionalContext` marker | fresh session saw `UPH_9c4e2a71` |
| `PreToolUse` | `brew install --dry-run node` | denied with the mise correction |
| `PostToolUse` | temporary `exit 2` hook on a bash command containing `POST_HOOK_TEST` | tool result replaced with `POST_HOOK_BLOCKED` |
| `Stop` | first block then `stop_hook_active:true` | one steer, then the turn stopped; two log entries |
| `SubagentStop` | direct child subagent | live payload had `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | child session disposal | live payload had the child `session_id` |
| `PreCompact` | unit test only | deterministic auto-compaction not used |
| `Notification` | unit test only | needs an induced agent error |

## Notes

- The original prototype bundle was removed from the profile. Its policy and
  rule engine now live in `~/.dsh/hooks/` and `examples/toolchain/`.
- Configuration comes from the DSH plugin Config on the `dsh-hooks` line in the
  profile's `cordis.patch.yml`: `hooks`, `env`, `systemPrompt`,
  `systemPromptOrder`, and `enabled`. DSH loads the Config with the plugin; the
  engine does not re-read it per event.
- Hook commands run with Host authority through the injected `ctx.shell` and
  inherit the executor's policy. Treat the commands in the plugin Config and the
  scripts under `~/.dsh/hooks/` as trusted code.
