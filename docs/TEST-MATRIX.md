# Test matrix

Version: `0.5.0`

DSH compatibility: `0.3.0-rc.4` source-checked for the 0.5.0 additions; the live
pass for 0.5.0 is pending (see [HANDOFF-0.5.0.md](HANDOFF-0.5.0.md)). Earlier
0.4.0 live results remain recorded in [VERIFICATION.md](VERIFICATION.md).

Engine tests: **78** (12 hook-runner, 43 event-handler, 12 audit module, 8 client
module, 3 example)

Live checks: 7 event paths (0.1.1) plus the 0.4.0 live pass documented in
[VERIFICATION.md](VERIFICATION.md); no 0.5.0 live pass yet.

## Automated suite

```sh
npm ci
npm test
```

| Area | Tests | Result |
|---|---|---|
| Matcher, config flattening/dedupe/warnings, `once` tracker, JSON/decision parsing | 6 | pass |
| Command hook stdin/stdout, exit codes, timeout, DSH env vars, async timeout | 5 | pass |
| Hook labels from configured commands | 1 | pass |
| Toolchain example: classifier, guard, SessionStart | 3 | pass |
| Hook event log snapshots and the session events route | 2 | pass |
| Hook event log subscribers (`onRecord`, `subscribe`, unsubscribe) | 1 | pass |
| SSE session event stream: snapshot, incremental update, headers, missing `sessionId` | 1 | pass |
| Audit route integration: persisted entries, privacy fields, disabled state, bad request | 1 | pass |
| Native DSH Config schema: defaults (including volatile fields, `idleNotification`, `audit`) and malformed hook maps rejected | 2 | pass |
| Validation route and structured hints: unknown events, matcher regex, type, command, timeout, `onFailure`, `once`, duplicates, malformed body | 1 | pass |
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Stop, SubagentStart/SubagentStop, observers, env/system prompt, parallel/once/async/onFailure, plain-text context, waterfall merge | 31 | pass |
| `PostToolUse` / `PostToolUseFailure` content replacement: valid string/blocks, downstream context/block precedence, `value` drop, invalid content, `onFailure:"block"` | 2 | pass |
| `Notification` sources: approval fallback vs claimed, question, idle timer and cancel, error | 2 | pass |
| Audit module (`test/audit.test.mjs`): directory resolution, disabled no-op, record/privacy, rotation, permissions, query/pagination, prune, write failures, dispose | 12 | pass |
| Client module (`test/client.test.mjs`): slots, locales, config form validation/save, SSE merge/reconnect/fallback | 8 | pass |

The event-level live checks were recorded on 0.1.1; 0.2.0 re-verified the guard,
`BASH_ENV`, project mise activation, and system prompt on DSH `0.3.0-rc.3`.
The 0.4.0 live pass on DSH `0.3.0-rc.4` exercised `PermissionRequest`
(allow/deny), `PostToolUseFailure` and its `PostToolUse` fallback,
`SubagentStart` (including the session cwd), `once` / `async` /
`onFailure: "block"`, `PostToolUse` context, and the hook environment, and
later verified the rendered Session panel, `PermissionRequest` UI fallback,
plain-text context, manual `PreCompact`, and `Notification` from `agent/error`.
0.5.0 changes are covered by the automated suite only until the handoff live
pass is completed.

## Event coverage

| Hook | Unit | Live | Notes |
|---|---|---|---|
| `SessionStart` | ✅ | ✅ (0.4.0) | context injected into the first message; project mise note verified; plain-text stdout added |
| `UserPromptSubmit` | ✅ | ✅ (0.4.0) | additionalContext verified with a fresh session marker; plain-text stdout added |
| `PreToolUse` | ✅ | ✅ (0.4.0) | `brew install --dry-run node` denied; 0.4.0 live pass exercised ask, `once`, `async`, and `onFailure: "block"`; other precedence cases are unit-tested |
| `PermissionRequest` | ✅ | ✅ (0.4.0) | live allow/deny on `0.3.0-rc.4`; cached `tool_input` and `prepend` verified; exit-0 no-decision UI fallback live-tested; exit-2 delegation is unit only; 0.5.0 adds `permission_prompt` notification (unit only) |
| `PostToolUse` | ✅ | ✅ (0.4.0, existing block/context) | live exit-2 hook replaced the tool result with `POST_HOOK_BLOCKED`; context merges with downstream decision; 0.5.0 `content` replacement is unit-tested, live pending |
| `PostToolUseFailure` | ✅ | ✅ (0.4.0, existing dispatch) | live failing `read` payload; `PostToolUse` fallback live via a failed bash call; 0.5.0 `content` replacement is unit-tested, live pending |
| `Stop` | ✅ | ✅ (0.4.0) | live turn produced `stop_hook_active:false` then `true`; one steer, then stop |
| `SubagentStart` | ✅ | ✅ (0.4.0) | live child identity, provider matcher, run id, local flag, and Session cwd |
| `SubagentStop` | ✅ | ✅ (0.4.0) | live payload has `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | ✅ | ✅ (0.4.0) | live child session id observed |
| `PreCompact` | ✅ | ✅ (0.4.0) | live `/compact` on `0.3.0-rc.4`: `trigger: manual` and a matching `compaction/start` / `compaction/end`; auto trigger is unit only |
| `Notification` | ✅ | ⚠️ (0.4.0 error only) | 0.4.0 live from a real `agent/error` (`notification_type` added in 0.5.0); 0.5.0 `permission_prompt` / `question` / `idle_prompt` / `error` sources are unit-tested, live pending |

## Other checks

| Check | Result |
|---|---|
| Native DSH Config schema: defaults for `enabled`/`hooks`/`env`/`systemPrompt`/`systemPromptOrder`/`idleNotification`/`audit`; malformed `hooks` maps rejected | ✅ |
| `enabled:false` disables hooks, `env`, and the system prompt section | ✅ |
| `env` install/restore; `systemPrompt` exposed at the configured order | ✅ |
| Hook commands routed through injected `ctx.shell` with `DSH_HOOKS=1` plus event/session/project vars | ✅ |
| Hook timeout and non-blocking exit fail open; `onFailure:"block"` fails closed on supported events | ✅ |
| Matching hooks run in parallel; duplicate handlers are deduplicated | ✅ |
| `once:true` runs once per Session; `async:true` never blocks and is logged on completion | ✅ |
| `PostToolUse` context calls `next()` and merges `additionalContexts` with the downstream decision | ✅ |
| `PostToolUse` / `PostToolUseFailure` `content` replacement: string/array, first valid wins, block wins, downstream contexts preserved, `value` dropped, invalid content error vs `onFailure:"block"` | ✅ unit |
| Validation hints (`collectHookHints` / `validateHookConfig` / `POST /api/dsh-hooks/validate`) and malformed request handling | ✅ unit |
| Config form client behavior: JSON local error, debounced validate, error blocks save, warning allows save, read-only disabled, revision-fenced mutate, rejected/error states | ✅ unit |
| `Notification` four sources, matcher by `notification_type`, approval claimed suppresses `permission_prompt`, idle timer cancel | ✅ unit |
| Event log `subscribe` / `onRecord`, SSE snapshot/update/heartbeat hooks, abort/cancel, headers, GET fallback and revision-gap reconnect in client | ✅ unit |
| Audit log: default off no directory, `0600`/`0700`, rotation by size and date, privacy filtering (`includeReason:false`), query filters/limit/before/corruption tolerance, prune retention and total size, write failure warn-once, dispose flush | ✅ unit |
| Audit read route: persisted entry shape, disabled state, missing `sessionId`, `before` validation | ✅ unit |
| `agent/disposed` clears Stop state, once-tracker state, cached tool calls, and idle timer | ✅ |
| Hook event log is bounded, newest-first and keeps a lifetime total with counts over retained events (including `replaced`) | ✅ |
| Session events route rejects a missing `sessionId`, isolates sessions, and sets `cache-control: no-store` | ✅ |
| Hook execution through the POSIX test shell | pass on macOS/Ubuntu; Windows not tested |
| DSH `0.3.0-rc.4` guard / `BASH_ENV` / project mise / system prompt / AGENTS (0.4.0 live pass; guard re-checked after restore) | ✅ |
| 0.5.0 live checklist (config page, content replacement, four Notification sources, SSE live push, audit log round-trip) | ⏳ pending handoff |