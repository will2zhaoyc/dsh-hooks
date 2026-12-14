# Test matrix

Version: `0.1.1`  
DSH compatibility: `0.2.2-rc.5`, `0.3.0-rc.2`  
Engine tests: **29** (6 hook-runner, 20 event-handler, 3 example)  
Live checks: 7 event paths (see below)

## Automated suite

```sh
npm test
```

| Area | Tests | Result |
|---|---|---|
| Matcher, config flattening, JSON/decision parsing | 3 | pass |
| Command hook stdin/stdout, exit codes, timeout | 3 | pass |
| Toolchain example: classifier, guard, SessionStart | 3 | pass |
| Event handlers: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, observers, config/env/system prompt | 20 | pass |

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
| `hooks` re-read on every event | ✅ |
| `systemPromptFile` re-read at assembly | ✅ |
| `env` install/restore; `enabled:false` disables extensions | ✅ |
| Invalid/missing config fails open with no cross-path cache leak | ✅ |
| Hook timeout and non-blocking exit fail open | ✅ |
| `agent/disposed` clears Stop state | ✅ |
| POSIX shell (`/bin/bash`) | tested on macOS/Ubuntu; Windows not tested |
| DSH `0.3.0-rc.2` guard / `BASH_ENV` / system prompt / AGENTS | ✅ |
