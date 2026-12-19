# Test matrix

Version: `0.4.0`

DSH compatibility: `0.3.0-rc.4` API-checked (last live pass: `0.3.0-rc.3`)

Engine tests: **50** (12 hook-runner, 34 event-handler, 3 example, 1 client module)

Live checks: 7 event paths (0.1.1)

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
| Native DSH Config schema: defaults and malformed hook maps rejected | 2 | pass |
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Stop, SubagentStart/SubagentStop, observers, env/system prompt, parallel/once/async/onFailure, plain-text context, waterfall merge | 30 | pass |
| Client module: Hook events section registration and locale dictionaries | 1 | pass |

The event-level live checks were recorded on 0.1.1; 0.2.0 re-verified the guard,
`BASH_ENV`, project mise activation, and system prompt on DSH `0.3.0-rc.3`.
0.4.0 changes were checked against the installed DSH `0.3.0-rc.4` source
(`api-catalog.ts`, `dsh-tools`, `dsh-user-approval`, `dsh-subagent`) and have
not been live-tested yet; see `docs/VERIFICATION.md` for the planned checks.

## Event coverage

| Hook | Unit | Live | Notes |
|---|---|---|---|
| `SessionStart` | ✅ | ✅ | context injected into the first message; project mise note verified; plain-text stdout added |
| `UserPromptSubmit` | ✅ | ✅ | additionalContext verified with a fresh session marker; plain-text stdout added |
| `PreToolUse` | ✅ | ✅ | `brew install --dry-run node` denied; allow/ask/timeout/parallel/precedence/once/async/onFailure covered by unit tests |
| `PermissionRequest` | ✅ | — | unit only; `approval/request` prepend, allow/deny/delegate, cached `tool_input` |
| `PostToolUse` | ✅ | ✅ | exit-2 hook replaced the tool result with `POST_HOOK_BLOCKED`; context merges with downstream decision |
| `PostToolUseFailure` | ✅ | — | unit only; failure payload and PostToolUse fallback |
| `Stop` | ✅ | ✅ | live turn produced `stop_hook_active:false` then `true`; one steer, then stop |
| `SubagentStart` | ✅ | — | unit only; child identity and provider matcher |
| `SubagentStop` | ✅ | ✅ | live payload has `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | ✅ | ✅ | live child session id observed |
| `PreCompact` | ✅ | — | unit only; deterministic auto-compaction is not practical in this harness |
| `Notification` | ✅ | — | unit only; needs an induced agent error |

## Other checks

| Check | Result |
|---|---|
| Native DSH Config schema: defaults for `enabled`/`hooks`/`env`/`systemPrompt`/`systemPromptOrder`; malformed `hooks` maps rejected | ✅ |
| `enabled:false` disables hooks, `env`, and the system prompt section | ✅ |
| `env` install/restore; `systemPrompt` exposed at the configured order | ✅ |
| Hook commands routed through injected `ctx.shell` with `DSH_HOOKS=1` plus event/session/project vars | ✅ |
| Hook timeout and non-blocking exit fail open; `onFailure:"block"` fails closed on supported events | ✅ |
| Matching hooks run in parallel; duplicate handlers are deduplicated | ✅ |
| `once:true` runs once per Session; `async:true` never blocks and is logged on completion | ✅ |
| `PostToolUse` context calls `next()` and merges `additionalContexts` with the downstream decision | ✅ |
| `agent/disposed` clears Stop state, once-tracker state, and cached tool calls | ✅ |
| Hook event log is bounded, newest-first and keeps a lifetime total with counts over retained events | ✅ |
| Session events route rejects a missing `sessionId`, isolates sessions, and sets `cache-control: no-store` | ✅ |
| Hook execution through the POSIX test shell | pass on macOS/Ubuntu; Windows not tested |
| DSH `0.3.0-rc.3` guard / `BASH_ENV` / project mise / system prompt / AGENTS | ✅ |