# Test findings and fixes

Version: `0.3.0`

## Fixed in 0.1.x (historical)

| ID | Severity | Finding | Fix |
|---|---|---|---|
| BUG-1 (historical; file config removed in 0.2.0) | medium | In 0.1.x, `loadConfig` returned the last good config even when `DSH_HOOKS_CONFIG` pointed at a different, invalid/missing path | 0.1.0-beta.1 made the cache path-aware. 0.2.0 removes the file config and its cache: hooks come from the DSH plugin Config and are validated by its schema |
| BUG-2 | high | `SubagentStop` payload used nonexistent `childSessionId` / `childId` / `cwd` fields; live payload had no session identity | uses `id`, `parentSessionId`, `runId`, `provider`, `local`; live test now shows all fields |
| BUG-3 | low | `PreCompact` always reported `trigger: "auto"` | infers `manual` from `sourceCommandId`; also reports `compaction_id` and `source_command_id` |
| BUG-4 | medium | `enabled:false` still installed `env` and the always-on system prompt section | extensions are skipped when disabled; the prompt provider also returns empty while disabled |
| BUG-5 | low | Stop state map was never cleared when an Agent was disposed | `agent/disposed` clears the session entry |

## Test coverage added

- 34 automated tests: 8 hook-runner, 22 event-handler, 3 toolchain example, and
  1 client-module test.
- 22 event-handler tests covering allow/deny/ask, context injection, exit codes,
  timeouts, Stop steering and `stop_hook_active`, loop guard, observer payloads,
  native DSH Config schema/defaults, `env`/`systemPrompt`, disposal cleanup,
  the bounded hook event log, the session events route, SessionStart /
  SubagentStop recording, and the client module's slot registration/locale
  dictionaries.
- Live checks for `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `Stop`, `SubagentStop`, and `SessionEnd` (recorded on 0.1.1).

## Known gaps (not bugs in the engine)

- `PermissionRequest` is not wired; use `PreToolUse` `ask`.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are observer-only
  because their DSH events are emit-only or lack a pre-waterfall.
- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- Command hooks only; `type: "prompt"` is ignored.
- Hook shell support follows DSH's shell executor (`ctx.shell`); tests cover a
  POSIX shell on macOS/Ubuntu, Windows is not tested.
- `UserPromptSubmit` blocking rejects the step; the hook's stderr is logged but
  has no direct chat-message surface.
- `PreCompact` and `Notification` are unit-tested only; no deterministic live
  trigger was used.
- The Session panel hook event list is a bounded in-memory Host view (200
  events per Session, 100 Sessions, LRU). It is cleared on Host restart and is
  not a durable audit log or part of the Session log. It stores clipped
  summaries only, never prompts, tool inputs, or stdout.
- The Session panel section polls the session route every two seconds while
  mounted; there is no push channel. A Host without the optional `connection`
  service has no browser route and shows no section.
