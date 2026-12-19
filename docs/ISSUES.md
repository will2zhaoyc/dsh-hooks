# Test findings and fixes

Version: `0.5.0`

## 0.5.0 待实机验证观察项

0.5.0 仅完成自动化测试，以下是与新功能相关的实机验证重点（不是已确认缺陷；
完整步骤见 [HANDOFF-0.5.0.md](HANDOFF-0.5.0.md)）：

| Area | What to confirm on a live DSH 0.3.0-rc.4 host |
|---|---|
| Config page | `plugins.row.config` slot appears under the `dsh-hooks` row; `configForms.get('dsh-hooks')` snapshot contains `enabled` / `hooks` / `systemPrompt`; saving updates the profile YAML and volatile fields take effect without reinstall; validation hints render and block/allow saving as intended |
| Validation route | `POST /api/dsh-hooks/validate` is reachable through the authenticated browser route; missing `connection` leaves the form read-only/unavailable rather than crashing |
| Output replacement | `PostToolUse` and `PostToolUseFailure` `hookSpecificOutput.content` replaces the tool result in the real DSH `tools/post-execute` pipeline; downstream decisions/contexts still merge; `value` is not required by consumers; invalid content behaves as documented |
| Notification sources | `permission_prompt` only appears when `PermissionRequest` delegates to the UI; `question` fires for the real `user-questions/request`; `idle_prompt` fires after `agent/status` idle and cancels on activity; `error` fires on `agent/error`; matcher receives `notification_type` |
| SSE stream | `/api/dsh-hooks/session/stream` survives the DSH HTTP bridge (no buffering/compression), sends snapshot + updates promptly, cleans up on disconnect, and the panel falls back to GET polling if streaming is unavailable |
| Audit log | Directory/file permissions, rotation at small `maxFileBytes`, date rollover, retention/total-size prune on restart, `includeReason:false`, disabled no-directory behavior, and the `/api/dsh-hooks/audit` response |
| Packaging | A packed/installed bundle includes `lib/audit-log.js` (`files` now includes `lib`); client declares the plugin-manager/settings injects |

## Fixed in 0.4.0

| ID | Severity | Finding | Fix |
|---|---|---|---|
| BUG-6 | high | `PostToolUse` context returned `{kind:"accept", additionalContexts}` without calling `next()`, silently replacing downstream `tools/post-execute` decisions | calls `next()` and merges `additionalContexts` into the returned decision; blocks still veto |
| BUG-7 | medium | `PostToolUseFailure` was documented but never dispatched; failed tool calls only ran `PostToolUse` | failed calls dispatch `PostToolUseFailure` when configured, with `error` / `is_interrupt`; otherwise `PostToolUse` stays the fallback |
| BUG-8 | medium | `PermissionRequest` was not wired | registered on `approval/request` with `prepend`; hook allow/deny claims the request before the UI answerer; cached `tool_input` from `PreToolUse` fills the missing argument |
| BUG-9 | low | Invalid JSON stdout (`{…` that fails to parse) on `PostToolUse` was treated as a plain-text allow | invalid JSON is now a non-blocking error (or blocks with `onFailure:"block"`) |
| BUG-10 | low | Hooks ran strictly sequentially; duplicate handlers ran repeatedly; `onFailure`/`once`/`async` were unsupported | parallel execution with dedupe, `deny > ask > allow` aggregation, and the three handler fields |
| BUG-11 | medium | A structured decision printed on a non-zero hook exit (other than `2`) was still honored, although non-zero exits are non-blocking errors whose stdout is ignored | decision hooks treat the run as an error and ignore stdout before parsing JSON; a non-zero exit with a `deny` JSON payload now fails open |
| BUG-12 | medium | `SubagentStart` / `SubagentStop` used the Host process cwd for the payload and `DSH_PROJECT_DIR`; live payload showed the profile dir instead of the Session cwd | resolve the child Agent via `ctx.get('agents')` (falling back to the parent Agent) before reading its Session header cwd |

## Fixed in 0.1.x (historical)

| ID | Severity | Finding | Fix |
|---|---|---|---|
| BUG-1 (historical; file config removed in 0.2.0) | medium | In 0.1.x, `loadConfig` returned the last good config even when `DSH_HOOKS_CONFIG` pointed at a different, invalid/missing path | 0.1.0-beta.1 made the cache path-aware. 0.2.0 removes the file config and its cache: hooks come from the DSH plugin Config and are validated by its schema |
| BUG-2 | high | `SubagentStop` payload used nonexistent `childSessionId` / `childId` / `cwd` fields; live payload had no session identity | uses `id`, `parentSessionId`, `runId`, `provider`, `local`; live test now shows all fields |
| BUG-3 | low | `PreCompact` always reported `trigger: "auto"` | infers `manual` from `sourceCommandId`; also reports `compaction_id` and `source_command_id` |
| BUG-4 | medium | `enabled:false` still installed `env` and the always-on system prompt section | extensions are skipped when disabled; the prompt provider also returns empty while disabled |
| BUG-5 | low | Stop state map was never cleared when an Agent was disposed | `agent/disposed` clears the session entry |

## Test coverage added

- 78 automated tests: 12 hook-runner, 43 event-handler, 12 audit module, 8
  client module, and 3 toolchain example tests.
- 0.5.0 adds coverage for `collectHookHints` / `validateHookConfig` and the
  validate route, `PostToolUse` / `PostToolUseFailure` content replacement
  (string/blocks, precedence, `value` drop, invalid content, `onFailure`),
  four `Notification` sources with idle timer cancellation, event-log
  subscribers, the SSE stream, the audit route and audit module (rotation,
  permissions, privacy flags, query pagination, prune, write failures,
  disposal), the client config form (validation/save states), SSE merge and
  fallback, and the `replaced` outcome/locale/CSS.
- 0.4.0 adds coverage for parallel execution and precedence, dedupe, config
  warnings, `once`, `onFailure:"block"`, `async` background runs, DSH hook env
  vars, plain-text context, `PostToolUseFailure` + fallback, `PostToolUse`
  waterfall merge, `PermissionRequest` allow/deny/delegate + cached
  `tool_input` + `prepend`, `SubagentStart` + its Session cwd, and JSON
  stdout ignored on non-zero exits.
- Earlier coverage: allow/deny/ask, context injection, exit codes, timeouts,
  Stop steering and `stop_hook_active`, loop guard, observer payloads, native
  DSH Config schema/defaults, `env`/`systemPrompt`, disposal cleanup, the
  bounded hook event log, the session events route, SessionStart /
  SubagentStop recording, and the client module's slot registration/locale
  dictionaries.
- Live checks for `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `Stop`, `SubagentStop`, and `SessionEnd` (recorded on 0.1.1).
  The 0.4.0 live pass on installed DSH `0.3.0-rc.4` additionally exercised
  `PermissionRequest` (allow/deny), `PostToolUseFailure` and its fallback,
  `SubagentStart`, `once` / `async` / `onFailure: "block"`, `PostToolUse`
  context, and the hook environment; see
  [VERIFICATION.md](VERIFICATION.md) for the results and remaining limits.
  A later pass with Computer Use also verified the rendered Session panel and
  async completion row, the `PermissionRequest` no-decision UI fallback,
  plain-text `SessionStart` / `UserPromptSubmit` context, manual `PreCompact`,
  and `Notification` from a real `agent/error`. The 0.5.0 additions are
  unit-tested only; their live pass is pending in
  [HANDOFF-0.5.0.md](HANDOFF-0.5.0.md).

## Known gaps (not bugs in the engine)

- `PreToolUse` and `PermissionRequest` cannot rewrite tool input
  (`updatedInput`); DSH logs arguments before policy and `approval/request`
  returns an outcome, not modified arguments.
- `SubagentStart`, `SubagentStop`, `PreCompact`, `SessionEnd`, and
  `Notification` are observer-only because their DSH events are emit-only or
  lack a pre-waterfall.
- `Notification` hooks cannot block or change approval/question behavior; the
  `user-questions/request` listener always calls `next()` immediately.
- `idle_prompt` is opt-in (`idleNotification.enabled`, default false) and
  timer state is in-memory per Host process; a reload loses pending timers.
- `PostToolUse` / `PostToolUseFailure` content replacement is a DSH extension
  (`hookSpecificOutput.content`); Claude Code plain-text stdout still does not
  replace tool output. A replacement drops the downstream `value` because DSH
  cannot carry both.
- Validation covers the hooks object and handler fields; it does not validate
  command scripts, `env` values, or YAML-only `idleNotification`/`audit`
  fields (DSH schema handles field types).
- `stop` / `SubagentStop` ignore `onFailure`, matching Claude Code; `SessionStart`
  cannot block creation.
- Command hooks only; `type: "prompt"` and other types are skipped with a
  warning.
- `async: true` hooks cannot block or attach context; they are recorded as a
  separate event row when they settle, and use the 600-second cap unless an
  explicit timeout is configured.
- `PermissionRequest` with exit `2` delegates to the UI answerer (Claude Code
  convention); only JSON `decision` or `onFailure:"block"` can decide.
- Hook shell support follows DSH's shell executor (`ctx.shell`); tests cover a
  POSIX shell on macOS/Ubuntu, Windows is not tested.
- `UserPromptSubmit` blocking rejects the step; the hook's stderr is logged but
  has no direct chat-message surface.
- `PermissionRequest` exit-2 delegation and the `PreCompact` automatic trigger
  are unit-tested only; live checks covered exit-0 no-decision and manual
  `/compact`.
- The Session panel hook event list is a bounded in-memory Host view (200
  events per Session, 100 Sessions, LRU). It is cleared on Host restart and is
  not part of the Session log. It stores clipped summaries only, never prompts,
  tool inputs, or stdout. The optional audit log persists the same clipped
  metadata separately; it is not a full transcript.
- The Session panel now uses SSE (`/api/dsh-hooks/session/stream`) with a 2 s
  GET polling fallback if the stream route is missing or not an event stream.
  A Host without the optional `connection` service has no browser route and
  shows no section; a Host without `configForms` does not register the
  configuration form.
- The audit read route scans the audit files on each request and filters by
  Session in memory; retention and total-size limits bound the file set.
  Pruning skips the currently open file, so a single active file is cleaned up
  on a later startup.
- `engines.dsh` is `>=0.3.0-rc.4 <0.4.0` for 0.5.0; older DSH 0.2.x is no
  longer declared, although the engine keeps optional-service fallbacks.