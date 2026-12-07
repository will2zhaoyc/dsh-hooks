# Test findings and fixes

Version: `0.1.0-beta.1`

## Fixed in this pass

| ID | Severity | Finding | Fix |
|---|---|---|---|
| BUG-1 | medium | `loadConfig` returned the last good config even when `DSH_HOOKS_CONFIG` pointed at a different, invalid/missing path | cache stores the source path and only reuses a last-good config for the same path |
| BUG-2 | high | `SubagentStop` payload used nonexistent `childSessionId` / `childId` / `cwd` fields; live payload had no session identity | uses `id`, `parentSessionId`, `runId`, `provider`, `local`; live test now shows all fields |
| BUG-3 | low | `PreCompact` always reported `trigger: "auto"` | infers `manual` from `sourceCommandId`; also reports `compaction_id` and `source_command_id` |
| BUG-4 | medium | `enabled:false` still installed `env` and the always-on system prompt section | extensions are skipped when disabled; the prompt provider also returns empty while disabled |
| BUG-5 | low | Stop state map was never cleared when an Agent was disposed | `agent/disposed` clears the session entry |

## Test coverage added

- 20 event-handler tests covering allow/deny/ask, context injection, exit codes,
  timeouts, Stop steering and `stop_hook_active`, loop guard, observer payloads,
  config reload, env/system prompt, invalid/missing config, and disposal cleanup.
- Live checks for `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `Stop`, `SubagentStop`, and `SessionEnd`.

## Known gaps (not bugs in the engine)

- `PermissionRequest` is not wired; use `PreToolUse` `ask`.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are observer-only
  because their DSH events are emit-only or lack a pre-waterfall.
- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- Command hooks only; `type: "prompt"` is ignored.
- POSIX-only: hooks run through `/bin/bash`.
- `UserPromptSubmit` blocking rejects the step; the hook's stderr is logged but
  has no direct chat-message surface.
- `PreCompact` and `Notification` are unit-tested only; no deterministic live
  trigger was used.
