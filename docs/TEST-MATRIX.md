# Test matrix

Version: `0.4.0`

DSH compatibility: `0.3.0-rc.4` API-checked and live-tested (0.4.0 live pass)

Engine tests: **51** (12 hook-runner, 35 event-handler, 3 example, 1 client module)

Live checks: 7 event paths (0.1.1) plus the 0.4.0 live pass documented in
[VERIFICATION.md](VERIFICATION.md)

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
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Stop, SubagentStart/SubagentStop, observers, env/system prompt, parallel/once/async/onFailure, plain-text context, waterfall merge | 31 | pass |
| Client module: Hook events section registration and locale dictionaries | 1 | pass |

The event-level live checks were recorded on 0.1.1; 0.2.0 re-verified the guard,
`BASH_ENV`, project mise activation, and system prompt on DSH `0.3.0-rc.3`.
The 0.4.0 live pass on DSH `0.3.0-rc.4` exercised `PermissionRequest`
(allow/deny), `PostToolUseFailure` and its `PostToolUse` fallback,
`SubagentStart` (including the session cwd), `once` / `async` /
`onFailure: "block"`, `PostToolUse` context, and the hook environment. Two
defects found there were fixed; details and limits are in
[VERIFICATION.md](VERIFICATION.md). A later pass with Computer Use available
also verified the rendered Session panel and async completion row, the
`PermissionRequest` UI fallback, plain-text `SessionStart` /
`UserPromptSubmit` context, manual `PreCompact`, and `Notification`.

## Event coverage

| Hook | Unit | Live | Notes |
|---|---|---|---|
| `SessionStart` | ✅ | ✅ | context injected into the first message; project mise note verified; plain-text stdout added |
| `UserPromptSubmit` | ✅ | ✅ | additionalContext verified with a fresh session marker; plain-text stdout added |
| `PreToolUse` | ✅ | ✅ | `brew install --dry-run node` denied; 0.4.0 live pass exercised ask, `once`, `async`, and `onFailure: "block"`; other precedence cases are unit-tested |
| `PermissionRequest` | ✅ | ✅ | live allow/deny on `0.3.0-rc.4`; cached `tool_input` and `prepend` verified; exit-0 no-decision UI fallback live-tested; exit-2 delegation is unit only |
| `PostToolUse` | ✅ | ✅ | exit-2 hook replaced the tool result with `POST_HOOK_BLOCKED`; context merges with downstream decision |
| `PostToolUseFailure` | ✅ | ✅ | live failing `read` payload; `PostToolUse` fallback live via a failed bash call |
| `Stop` | ✅ | ✅ | live turn produced `stop_hook_active:false` then `true`; one steer, then stop |
| `SubagentStart` | ✅ | ✅ | live child identity, provider matcher, run id, local flag, and Session cwd |
| `SubagentStop` | ✅ | ✅ | live payload has `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | ✅ | ✅ | live child session id observed |
| `PreCompact` | ✅ | ✅ | live `/compact` on `0.3.0-rc.4`: `trigger: manual` and a matching `compaction/start` / `compaction/end`; auto trigger is unit only |
| `Notification` | ✅ | ✅ | live from a real `agent/error` (invalid default-model id); payload had the provider error message |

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
| DSH `0.3.0-rc.4` guard / `BASH_ENV` / project mise / system prompt / AGENTS (0.4.0 live pass; guard re-checked after restore) | ✅ |
