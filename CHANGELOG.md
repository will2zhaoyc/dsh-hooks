# Changelog

## [0.5.0] - 2026-12-20

### Added

- **Structured hook-config diagnostics**: `collectHookHints()` and
  `validateHookConfig()` report path-addressed errors/warnings (unknown event,
  invalid matcher regex, unsupported type, empty command, bad/oversized
  timeout, invalid `onFailure` / `async` / `once`, duplicate handlers).
  `hookConfigWarnings()` uses the same rules for apply-time warnings. The
  plugin ships no configuration page or validation route; edit the DSH plugin
  Config in the profile's `cordis.patch.yml`.
- **`PostToolUse` / `PostToolUseFailure` output replacement** via the DSH
  extension `hookSpecificOutput.content` (non-empty string or 1–64 content
  blocks). The first valid replacement in config order wins, `block` still
  wins, downstream `additionalContexts` are preserved, downstream `value` is
  dropped with the replacement, and invalid content is a non-blocking error
  unless `onFailure: "block"`. New outcome `replaced` in the event log,
  session route, and panel (`Output replaced` / `已替换输出`).
- **More `Notification` sources**: `permission_prompt` (approval handed to
  the UI), `question` (`user-questions/request`, passed through with an
  immediate `next()`), `idle_prompt` (`agent/status` idle plus optional
  `idleNotification { enabled, delaySeconds }`, default off, 60 s), and
  `error` (`agent/error`). `matcher` matches `notification_type`.
- **SSE push for the Session panel**: `GET
  /api/dsh-hooks/session/stream?sessionId=…&limit=…` sends a `snapshot` event
  followed by incremental `update` events, a `: ping` comment every 20 s, and
  cleans up on abort/cancel/backpressure. The client merges consecutive
  revisions, reconnects on gaps with 500 ms→8 s backoff, and falls back to the
  existing 2 s GET polling when the stream route is unavailable. The GET
  `/api/dsh-hooks/session` route is retained.
- **Opt-in persistent JSONL audit log** (`lib/audit-log.js`): `audit` config
  with `enabled` (default `false`), `path`, `retentionDays` (30),
  `maxFileBytes` (10 MiB), `maxTotalBytes` (100 MiB), and `includeReason`
  (`true`). Writes one JSON line per hook event under
  `$DSH_HOME/state/dsh-hooks/audit` or `audit.path` as
  `audit-<profile>-<UTC date>-<part>.jsonl`, `0600` files in a `0700`
  directory, with size/date rotation and retention/total-size pruning. Only
  clipped metadata is stored (no prompts, tool inputs, or stdout). The
  authenticated `GET /api/dsh-hooks/audit?sessionId=…&limit=…&before=…` route
  returns newest-first entries with pagination.
- `idleNotification` and `audit` Config schema sections with descriptions;
  `collectHookHints`, `validateHookConfig`,
  `handleSessionEventsStreamRequest`, and `handleAuditRequest` exports.

### Changed

- Removed the plugin-owned Plugins-page configuration form, its
  `plugins.row.config` registration, its client-side editor state and styles,
  and the form-only `POST /api/dsh-hooks/validate` route. Configure `dsh-hooks`
  in the `config` field of its entry in the profile's `cordis.patch.yml`; the
  plugin no longer registers a configuration slot or needs the plugin-manager
  or settings UI modules. The hook engine, Session event panel, structured
  config diagnostics, and audit log remain.
- The npm package now ships only user-facing documentation:
  `docs/DETAIL.md`, `docs/zh.md`, the root README/CHANGELOG, and the example
  guide. Internal release, verification, test-matrix, issue, marketplace, and
  asset notes remain in the repository and are excluded via the `files`
  whitelist; links from shipped docs point to GitHub.
- `enabled`, `hooks`, and `systemPrompt` are volatile Config fields (a DSH
  `0.3.0-rc.4` API); `engines.dsh` is now `>=0.3.0-rc.4 <0.4.0`.
- Hook config warnings reported at apply time now include unknown events,
  invalid matchers, duplicate handlers, and invalid/oversized timeouts via the
  shared hint rules.
- The Session panel hook event stream keeps the last loaded list on failure
  and shows a retry line; the client no longer polls while the SSE stream is
  healthy.

### Fixed

- Volatile `enabled` updates now remove and restore `env` as well as the
  system prompt getter. `systemPrompt` is registered once with a dynamic text
  getter, and `loader/volatile-update` synchronizes the env lifecycle.
- Hook payloads and the audit profile use DSH's `profileContext.name` before
  falling back to `process.env.DSH_PROFILE`; real PreToolUse payloads now carry
  `dsh_profile: "desktop"` and audit files use `audit-desktop-…`.
- Audit pagination uses a stable `(at, file, line)` ordering and an opaque
  `nextCursor`/`nextBefore`; legacy numeric `before` remains supported.
  Existing audit directories are tightened to `0700` on write.
- The question observer is registered with `prepend` so DSH's remote answerer
  cannot shadow it. An already-open SSE response is closed on plugin disposal.
- A `PostToolUse` content replacement no longer hides a `PreToolUse`
  `HookDeniedError` corrective message.
- `npm test` now removes inherited `DSH_PROFILE` and `DSH_HOME` via
  `scripts/test.mjs`, so the suite passes identically inside a DSH shell.

The automated suite has **83** tests (12 hook-runner, 47 event-handler,
16 audit module, 5 client module, 3 toolchain example), up from 51 in 0.4.0.
The 0.5.0 changes also pass `node --check`; live checks are recorded in
[docs/VERIFICATION.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/VERIFICATION.md).

## [0.4.0] - 2026-12-19

### Added

- `PermissionRequest` hook on DSH's `approval/request` waterfall (registered
  with `prepend`, so a hook can claim an approval before the UI answerer).
  `hookSpecificOutput.decision.behavior` of `allow` returns `allowed-once`;
  `deny` returns `rejected`; anything else (including exit `2`) delegates to
  the UI. The hook payload includes `tool_input` recovered from the cached
  `PreToolUse` call for the same `tool_use_id`, because `approval/request`
  itself carries no arguments. `updatedInput` is not supported.
- `PostToolUseFailure` dispatch for `tools/post-execute` when
  `isError: true`, with `error` and `is_interrupt` in the payload. When only
  `PostToolUse` is configured, failed calls still fall back to it.
- `SubagentStart` observer on `subagent/start`, including child `agent_id`,
  `parent_session_id`, `agent_type`, `run_id`, `provider`, and `local`.
- Handler fields: `once` (run at most once per Session), `async` (background
  run, excluded from decisions, recorded as a separate event row when done),
  and `onFailure: "block"` (treat timeouts, bad exits, and invalid JSON as
  blocking on `PreToolUse`, `UserPromptSubmit`, `PostToolUse`,
  `PostToolUseFailure`, and `PermissionRequest`).
- Matching hooks now run in parallel and duplicate command handlers are
  dropped; `PreToolUse` aggregates with `deny` > `ask` > allow, keeping config
  order for the reason.
- Hook environment now includes `DSH_HOOK_EVENT`, `DSH_HOOK_SESSION_ID`, and
  `DSH_PROJECT_DIR` in addition to `DSH_HOOKS=1`.
- Plain-text stdout from `SessionStart` and `UserPromptSubmit` is added to
  context (Claude Code behaviour). `hookConfigWarnings()` reports malformed
  hook entries at apply time.

### Fixed

- `PostToolUse` additional context no longer replaces the downstream
  `tools/post-execute` decision. The engine calls `next()` and merges its
  `additionalContexts` into the returned decision.
- `PostToolUse` / `SessionStart` / `Notification` now treat invalid JSON
  stdout (`{…` that fails to parse) as an error instead of silently allowing.
- `SubagentStart` / `SubagentStop` matchers now match the subagent provider;
  `PreCompact` matchers match the trigger (`manual` / `auto`).
- Notice-form hook messages carry a `summary`, matching DSH's notice source
  shape.
- Non-zero hook exits (other than `2`) are non-blocking errors: their stdout
  JSON is no longer honored as a decision (for example an exit `1` `deny`
  fails open instead of blocking the tool).
- `SubagentStart` / `SubagentStop` use the Session cwd (resolved from the
  live child or parent Agent) for `cwd` and `DSH_PROJECT_DIR` instead of the
  Host process cwd.

### Changed

- `PostToolUse` runs on successful calls; failed calls use `PostToolUseFailure`
  when that event has matching hooks, otherwise `PostToolUse` remains the
  fallback. `Stop` and `SubagentStop` ignore `onFailure`, matching Claude Code.
- Async hooks default to the 600-second timeout cap unless `timeout` /
  `timeoutMs` is set; interactive hooks keep the 10-second default.
- Tests grew from 34 to 51 (12 hook-runner, 35 event-handler, 3 toolchain
  example, 1 client module). Verified against the DSH `0.3.0-rc.4` event API
  and live-tested on it (`PermissionRequest` allow/deny and UI fallback,
  `PostToolUseFailure`, `SubagentStart`, `once` / `async` / `onFailure`,
  `PostToolUse` context, the rendered Session panel, plain-text `SessionStart`
  / `UserPromptSubmit`, manual `PreCompact`, and `Notification`).

## [0.3.0] - 2026-12-16

### Added

- A **Hook events** section in the Web Session panel
  (`conversation.session.panel.section`, order 120), scoped to the open
  Session. It shows a summary line, newest-first event rows, the Session
  panel's fold control, and click-to-expand per-hook details.
- A bounded in-memory Host event log (200 events per Session, 100 Sessions
  LRU) that records event name, subject, outcome, duration, hook script label,
  clipped reason/context, and timestamps. It does not store prompts, tool
  inputs, or stdout; it is cleared when the Host process restarts.
- An authenticated `GET /api/dsh-hooks/session?sessionId=…&limit=…` route
  registered through the optional `connection` service. Responses carry
  `cache-control: no-store`, a lifetime `total`, a `retained` count, outcome
  counts over the retained events, and newest-first `events`.
- The browser half (`./client`, `dsh.client` with `platform: web`) with English
  and Simplified Chinese dictionaries and two-second polling.

### Changed

- Hook decisions and the DSH Config are unchanged. Tests grew from 29 to 34
  (8 hook-runner, 22 event-handler, 3 toolchain example, 1 client module).

## [0.2.1] - 2026-12-16

### Fixed

- Correct the npm README and package metadata, which were captured before the
  `0.2.0` documentation was finalized. Runtime code is unchanged from `0.2.0`.

## [0.2.0] - 2026-12-16

### Breaking

- Configuration moved from the external `~/.dsh/hooks.json` file (and
  `DSH_HOOKS_CONFIG`) to the DSH plugin line's Cordis Config. The plugin now
  exports a `Config` schema with `enabled`, `hooks`, `env`, `systemPrompt`, and
  `systemPromptOrder`; `hooks.json`, `DSH_HOOKS_CONFIG`, and `systemPromptFile`
  are no longer read. `systemPrompt` is inline text.
- Hook commands are executed through the injected `ctx.shell` service
  (`inject = ['tools', 'systemPrompt', 'shell']`) instead of
  `node:child_process`, so they inherit the Host executor's policy.
  `DSH_HOOKS=1` is still set.

### Changed

- `enabled: false` now comes from the plugin Config and skips hooks, `env`, and
  the system prompt section.
- `systemPromptOrder` defaults to `995`; `systemPrompt` defaults to an empty
  string and adds no section when empty.
- `env` is still applied at plugin activation (only variables the Host has not
  set) and restored on dispose.
- Tests use the fake shell in `test/shell.mjs`: 29 tests (7 hook-runner, 19
  event-handler, 3 toolchain example).
- Updated the docs and the toolchain example for the DSH Config; added
  `examples/toolchain/config.patch.yml` and removed
  `examples/toolchain/hooks.json`.

### Migration

- Move `hooks`, `env`, `enabled`, and `systemPromptOrder` from the old JSON into
  the `config` of the `dsh-hooks` line in
  `~/.dsh/profiles/<profile>/cordis.patch.yml`.
- Replace `systemPromptFile` with inline `systemPrompt` (the file's contents).
- Remove `DSH_HOOKS_CONFIG` and `hooks.json`; the Config is loaded by DSH with
  the plugin, not re-read per event.
- Hook commands now run through `ctx.shell`; a hook timeout or other
  non-blocking error still fails open.

## [0.1.1] - 2026-12-14

### Changed

- Widened `engines.dsh` to `>=0.2.2-rc.5 <0.4.0`, adding DSH `0.3.0-rc.2`
  support while retaining `0.2.x`. Verified guard, `BASH_ENV`, system-prompt
  section, and `AGENTS.md` instructions on `0.3.0-rc.2`; no plugin code changes.

## [0.1.0] - 2026-12-07

First non-beta release.

### Changed

- Plugin Manager icon now uses `assets/icon-180.png` (the cleaned Gemini
  fishhook PNG), matching the marketplace tile. Removed the unused early
  `icon.svg` sketch.
- Promotes `0.1.0-beta.1`; no event API changes.

## [0.1.0-beta.1] - 2026-12-07

### Fixed

- Config cache is path-aware: an invalid or missing `DSH_HOOKS_CONFIG` no longer
  reuses a last-good config from a different path.
- `SubagentStop` now reports the real `session_id` (`id`), `parent_session_id`,
  `run_id`, `provider`, and `local` fields; the previous payload used
  nonexistent `childSessionId`/`childId`/`cwd` fields.
- `PreCompact` infers `manual` from `sourceCommandId` and reports
  `compaction_id` / `source_command_id` instead of always `trigger: "auto"`.
- `enabled: false` now disables the `env` and `systemPromptFile` extensions too,
  not only the event hooks.
- `agent/disposed` clears the Stop per-session state, avoiding a stale loop guard.

### Tests

- 29 automated tests: 6 hook-runner, 20 event-handler, 3 toolchain-example.
- Live checks for `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `Stop`, `SubagentStop`, and `SessionEnd`.
- Added [docs/TEST-MATRIX.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/TEST-MATRIX.md) and
  [docs/ISSUES.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/ISSUES.md).

## [0.1.0-alpha.3] - 2026-12-07

### Fixed

- npm registry readme: the package tarball now contains only the root
  `README.md`. The Chinese README is `docs/zh.md` and the example guide is
  `examples/toolchain/guide.md`, so npm no longer sees multiple README-named
  files and blank/incorrect package readmes.
- `alpha` and `latest` dist-tags point to this release.

## [0.1.0-alpha.2] - 2026-12-07

### Fixed

- npm package README now uses the English `README.md`; the Chinese README moved
  out of the package root so npm does not select it as the package readme.
- Documented the npm `alpha` install and the current `latest` tag behavior.

## [0.1.0-alpha.1] - 2026-12-07

Initial public alpha.

### Published

- npm: `@will2zhaoyc/dsh-hooks@0.1.0-alpha.1` (`alpha` dist-tag).

### Added

- Native DSH hooks engine with a Claude Code-shaped `hooks.json`.
- Events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
  `Stop`, and observer hooks for `SubagentStop`, `PreCompact`, `SessionEnd`,
  and `Notification`.
- Matchers, command hooks with JSON stdin, `exit 2` blocking, timeout handling,
  and `hookSpecificOutput.permissionDecision` / `additionalContext` parsing.
- DSH extensions: `systemPromptFile`, `systemPromptOrder`, and `env` injection
  (sets only unset variables; restores on dispose).
- `examples/toolchain`: Homebrew + mise + OrbStack PreToolUse guard,
  SessionStart project note, `BASH_ENV` mise activation, and policy section.
- Nine tests (engine + example); CI on Node 22/24.

### Known gaps

- `PermissionRequest` is not wired separately; use `PreToolUse` `ask`.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are
  observer-only because their DSH events are emit-only or lack a pre-waterfall.
- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- `Stop` has a two-attempt loop guard but no real-turn end-to-end test yet.

### Compatibility

- DSH `0.2.2-rc.5` (declared `engines.dsh: >=0.2.2-rc.5 <0.3.0`).
- Node `>=22.19.0`.
