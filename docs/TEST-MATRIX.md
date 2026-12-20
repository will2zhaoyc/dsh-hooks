# Test matrix

Version: `0.5.0`

DSH compatibility: `0.3.0-rc.4` source-checked for the 0.5.0 additions. The
2026-12-20 checks covered profile payloads, enabled/env/prompt transitions,
audit permissions/profile, denial preservation, a real user-question prompt,
generic output replacement, live SSE through re-apply, and absence of the
removed plugin-owned configuration UI; see [VERIFICATION.md](VERIFICATION.md).
Earlier 0.4.0 live results remain recorded there too.

Engine tests: **83** (12 hook-runner, 47 event-handler, 16 audit module, 5 client
module, 3 example)

Live checks: 7 event paths (0.1.1), the 0.4.0 pass, and the 2026-12-20 0.5.0
checks documented in [VERIFICATION.md](VERIFICATION.md).

## Automated suite

```sh
npm ci
npm test
```

| Area | Tests | Result |
|---|---|---|
| Matcher, config flattening/dedupe/warnings, `validateHookConfig`, `once` tracker, JSON/decision parsing | 6 | pass |
| Command hook stdin/stdout, exit codes, timeout, DSH env vars, async timeout | 5 | pass |
| Hook labels from configured commands | 1 | pass |
| Toolchain example: classifier, guard, SessionStart | 3 | pass |
| Hook event log snapshots and the session events route | 2 | pass |
| Hook event log subscribers (`onRecord`, `subscribe`, unsubscribe) | 1 | pass |
| SSE session event stream: snapshot, incremental update, headers, missing `sessionId`, plugin-disposal close | 1 | pass |
| Audit route integration: persisted entries, privacy fields, disabled state, bad request | 1 | pass |
| Native DSH Config schema: defaults (including volatile fields, `idleNotification`, `audit`) and malformed hook maps rejected | 2 | pass |
| Removed form-only validation route is absent; the session, stream, and audit routes remain | 1 | pass |
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Stop, SubagentStart/SubagentStop, observers, env/system prompt, volatile enabled update, profileContext, parallel/once/async/onFailure, plain-text context, waterfall merge | 35 | pass |
| `PostToolUse` / `PostToolUseFailure` content replacement: valid string/blocks, downstream context/block precedence, `value` drop, invalid content, `onFailure:"block"`, upstream `HookDeniedError` protection | 2 | pass |
| `Notification` sources: approval fallback vs claimed, question, idle timer and cancel, error | 2 | pass |
| Audit module (`test/audit.test.mjs`): directory resolution, disabled no-op, record/privacy, rotation, permissions, tie-safe query/cursor pagination and route, prune, write failures, dispose | 16 | pass |
| Client module (`test/client.test.mjs`): Session panel slot, locales, absent config UI, SSE merge/reconnect/fallback | 5 | pass |

The event-level live checks were recorded on 0.1.1; 0.2.0 re-verified the guard,
`BASH_ENV`, project mise activation, and system prompt on DSH `0.3.0-rc.3`.
The 0.4.0 live pass on DSH `0.3.0-rc.4` exercised `PermissionRequest`
(allow/deny), `PostToolUseFailure` and its `PostToolUse` fallback,
`SubagentStart` (including the session cwd), `once` / `async` /
`onFailure: "block"`, `PostToolUse` context, and the hook environment, and
later verified the rendered Session panel, `PermissionRequest` UI fallback,
plain-text context, manual `PreCompact`, and `Notification` from `agent/error`.
The 2026-12-20 live checks exercised the real reloaded plugin for profile
payloads, live `enabled`/`env`/`systemPrompt`, audit permissions and profile,
upstream-denial protection, a real user-question dialog + `question`
Notification, generic success/failure content replacement, and SSE live
updates including reset/reconnect after re-apply. They also confirmed that
the plugin-owned configuration form and its route are gone.

## Event coverage

| Hook | Unit | Live | Notes |
|---|---|---|---|
| `SessionStart` | ✅ | ✅ (0.4.0) | context injected into the first message; project mise note verified; plain-text stdout added |
| `UserPromptSubmit` | ✅ | ✅ (0.4.0) | additionalContext verified with a fresh session marker; plain-text stdout added |
| `PreToolUse` | ✅ | ✅ (0.4.0) | `brew install --dry-run node` denied; 0.4.0 live pass exercised ask, `once`, `async`, and `onFailure: "block"`; other precedence cases are unit-tested |
| `PermissionRequest` | ✅ | ✅ (0.4.0) | live allow/deny on `0.3.0-rc.4`; cached `tool_input` and `prepend` verified; exit-0 no-decision UI fallback live-tested; exit-2 delegation is unit only; 0.5.0 adds `permission_prompt` notification (unit only) |
| `PostToolUse` | ✅ | ✅ (0.4.0; 2026-12-20 replacement/protection) | live exit-2 hook replaced the tool result with `POST_HOOK_BLOCKED`; 2026-12-20 real Bash output became `REPLACED_LIVE_TEXT_20261220` with `additionalContext`; panel showed 已替换输出; a replacement attempt did not override a PreToolUse `HookDeniedError` |
| `PostToolUseFailure` | ✅ | ✅ (0.4.0 plus 2026-12-20 replacement) | live failing `read` payload and replacement to `REPLACED_FAILURE_TEXT_20261220`; `tool_response.isError` stayed true; panel showed 已替换输出 |
| `Stop` | ✅ | ✅ (0.4.0) | live turn produced `stop_hook_active:false` then `true`; one steer, then stop |
| `SubagentStart` | ✅ | ✅ (0.4.0) | live child identity, provider matcher, run id, local flag, and Session cwd |
| `SubagentStop` | ✅ | ✅ (0.4.0) | live payload has `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | ✅ | ✅ (0.4.0) | live child session id observed |
| `PreCompact` | ✅ | ✅ (0.4.0) | live `/compact` on `0.3.0-rc.4`: `trigger: manual` and a matching `compaction/start` / `compaction/end`; auto trigger is unit only |
| `Notification` | ✅ | ✅ `question` live 2026-12-20 | Real `ask_user_question` card returned `已收到`; hook received one `notification_type:"question"` payload. Earlier passes covered permission/error; idle-source timer remains unit-tested unless recorded above in 0.4.0. |

## Other checks

| Check | Result |
|---|---|
| Native DSH Config schema: defaults for `enabled`/`hooks`/`env`/`systemPrompt`/`systemPromptOrder`/`idleNotification`/`audit`; malformed `hooks` maps rejected | ✅ |
| `enabled:false` disables hooks, `env`, and the system prompt section | ✅ live 2026-12-20 |
| `env` install/restore; `systemPrompt` exposed at the configured order | ✅ live 2026-12-20 (false→true restores both; true→false removes both) |
| Real hook payload and audit `profile` use `ctx.profileContext.name` | ✅ live 2026-12-20: `dsh_profile: desktop`, audit file `audit-desktop-…` |
| Hook commands routed through injected `ctx.shell` with `DSH_HOOKS=1` plus event/session/project vars | ✅ |
| Hook timeout and non-blocking exit fail open; `onFailure:"block"` fails closed on supported events | ✅ |
| Matching hooks run in parallel; duplicate handlers are deduplicated | ✅ |
| `once:true` runs once per Session; `async:true` never blocks and is logged on completion | ✅ |
| `PostToolUse` context calls `next()` and merges `additionalContexts` with the downstream decision | ✅ |
| `PostToolUse` / `PostToolUseFailure` `content` replacement: string/array, first valid wins, block wins, downstream contexts preserved, `value` dropped, invalid content error vs `onFailure:"block"`, upstream `HookDeniedError` protection | ✅ unit; denial protection also live 2026-12-20 |
| Structured hints (`collectHookHints` / `validateHookConfig`) and apply-time config warnings | ✅ unit |
| No plugin-owned config page: client registers only the Session panel, contains no config locale/CSS/slot, and the host exposes no validation route | ✅ unit + live CUA 2026-12-20 |
| `Notification` four sources, matcher by `notification_type`, approval claimed suppresses `permission_prompt`, idle timer cancel | ✅ unit |
| Event log `subscribe` / `onRecord`, SSE snapshot/update/heartbeat hooks, abort/cancel, headers, GET fallback and revision-gap reconnect in client | ✅ unit + live CUA 2026-12-20 (live append and re-apply reset/reconnect) |
| Audit log: default off no directory, `0600`/`0700` (existing dir tightened), rotation by size and date, privacy filtering (`includeReason:false`), tie-safe `nextCursor`/`nextBefore` and legacy numeric `before`, corruption tolerance, prune retention and total size, write failure warn-once, dispose flush | ✅ unit; 0755→0700 and desktop profile/file naming live 2026-12-20 |
| Audit read route: persisted entry shape, disabled state, missing `sessionId`, numeric `before` and opaque cursor validation | ✅ unit |
| `agent/disposed` clears Stop state, once-tracker state, cached tool calls, and idle timer | ✅ |
| Hook event log is bounded, newest-first and keeps a lifetime total with counts over retained events (including `replaced`) | ✅ |
| Session events route rejects a missing `sessionId`, isolates sessions, and sets `cache-control: no-store` | ✅ |
| Hook execution through the POSIX test shell | pass on macOS/Ubuntu; Windows not tested |
| DSH `0.3.0-rc.4` guard / `BASH_ENV` / project mise / system prompt / AGENTS (0.4.0 live pass; guard re-checked after restore) | ✅ |
| 0.5.0 live checks (question Notification, generic success/failure replacement, SSE live push/re-apply, config UI absent) | ✅ real Desktop UI 2026-12-20 |
| Package contents: `npm pack --dry-run --json` includes only `docs/DETAIL.md` and `docs/zh.md`; internal docs are excluded and packaged Markdown links resolve | ✅ 22 files, 6 packaged Markdown files |
