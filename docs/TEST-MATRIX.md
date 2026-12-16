# Test matrix

Version: `0.3.0`

DSH compatibility: `0.3.0-rc.3`

Engine tests: **34** (8 hook-runner, 22 event-handler, 3 example, 1 client module)

Live checks: 7 event paths (0.1.1)

## Automated suite

```sh
npm ci
npm test
```

| Area | Tests | Result |
|---|---|---|
| Matcher, config flattening, JSON/decision parsing | 3 | pass |
| Command hook stdin/stdout, exit codes, timeout | 3 | pass |
| Hook commands routed through the injected shell service | 1 | pass |
| Hook labels from configured commands | 1 | pass |
| Toolchain example: classifier, guard, SessionStart | 3 | pass |
| Hook event log snapshots and the session events route | 2 | pass |
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, observers, native Config schema/defaults, env/system prompt, SessionStart/SubagentStop recording | 20 | pass |
| Client module: Hook events section registration and locale dictionaries | 1 | pass |

The event-level live checks were recorded on 0.1.1; 0.2.0 re-verified the guard,
`BASH_ENV`, project mise activation, and system prompt on DSH `0.3.0-rc.3`.

## Event coverage

| Hook | Unit | Live | Notes |
|---|---|---|---|
| `SessionStart` | ✅ | ✅ | context injected into the first message; project mise note verified |
| `UserPromptSubmit` | ✅ | ✅ | additionalContext verified with a fresh session marker |
| `PreToolUse` | ✅ | ✅ | `brew install --dry-run node` denied; allow/ask/timeout covered by unit tests |
| `PostToolUse` | ✅ | ✅ | exit-2 hook replaced the tool result with `POST_HOOK_BLOCKED` |
| `Stop` | ✅ | ✅ | live turn produced `stop_hook_active:false` then `true`; one steer, then stop |
| `SubagentStop` | ✅ | ✅ | live payload has `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | ✅ | ✅ | live child session id observed |
| `PreCompact` | ✅ | — | unit only; deterministic auto-compaction is not practical in this harness |
| `Notification` | ✅ | — | unit only; needs an induced agent error |
| `PermissionRequest` | — | — | not implemented in v1; use `PreToolUse` `ask` |

## Other checks

| Check | Result |
|---|---|
| Native DSH Config schema: defaults for `enabled`/`hooks`/`env`/`systemPrompt`/`systemPromptOrder`; malformed `hooks` maps rejected | ✅ |
| `enabled:false` disables hooks, `env`, and the system prompt section | ✅ |
| `env` install/restore; `systemPrompt` exposed at the configured order | ✅ |
| Hook commands routed through injected `ctx.shell` with `DSH_HOOKS=1` | ✅ |
| Hook timeout and non-blocking exit fail open | ✅ |
| `agent/disposed` clears Stop state | ✅ |
| Hook event log is bounded, newest-first and keeps a lifetime total with counts over retained events | ✅ |
| Session events route rejects a missing `sessionId`, isolates sessions, and sets `cache-control: no-store` | ✅ |
| Hook execution through the POSIX test shell | pass on macOS/Ubuntu; Windows not tested |
| DSH `0.3.0-rc.3` guard / `BASH_ENV` / project mise / system prompt / AGENTS | ✅ |
