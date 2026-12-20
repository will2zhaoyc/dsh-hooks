# DSH hooks

[English](README.md) | [简体中文](docs/zh.md)

[![status](https://img.shields.io/badge/status-0.5.0-brightgreen)](CHANGELOG.md)
[![npm](https://img.shields.io/npm/v/@will2zhaoyc/dsh-hooks?label=npm&color=blue)](https://www.npmjs.com/package/@will2zhaoyc/dsh-hooks)

A Host plugin for DeepSeek Harness (DSH) that implements Claude Code-shaped
hooks on DSH events and services. It reads hook definitions from the plugin's
DSH Config, matches events and tool names, runs commands through the injected
`ctx.shell` service with JSON on stdin, and maps their exit codes / JSON to DSH
decisions. It is **not** a built-in DSH feature, and it is **not** a Claude Code
bridge: no `~/.claude/settings.json`, no external hook protocol adapter, no
`dsh-hooks-claude-code` dependency.

The plugin is deliberately generic: the toolchain rules live in
`~/.dsh/hooks/toolchain-guard.mjs`, not in this package. Changing the policy
does not rename or reinstall the plugin.

## Status

Current version: **0.5.0**. Supported DSH: `>=0.3.0-rc.4 <0.4.0`. The 0.5.0
engine adds `PostToolUse` / `PostToolUseFailure` output `content` replacement,
four `Notification` sources, a Server-Sent Events event stream for the Session
panel, and an opt-in persistent JSONL audit log. Its APIs were checked against
the installed DSH `0.3.0-rc.4` source. The 2026-12-20 update added regression
tests and live checks for profile payloads, `enabled`/`env`/`systemPrompt`
transitions, audit pagination/permissions, denial preservation, a real
user-question dialog and its notification, generic content replacement on
success/failure, and SSE updates through re-apply. See
[VERIFICATION.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/VERIFICATION.md), [TEST-MATRIX.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/TEST-MATRIX.md),
and [ISSUES.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/ISSUES.md). The engine has 83 automated tests (12
hook-runner, 47 event-handler, 16 audit module, 5 client module, 3 toolchain
example).

## Install

Package version `@will2zhaoyc/dsh-hooks@0.5.0`:

```sh
npm install @will2zhaoyc/dsh-hooks@0.5.0
# or: npm install @will2zhaoyc/dsh-hooks@latest
```

Or install this directory as a local bundle:

- **Plugins** > **Add plugin** and select the repository directory; or
- with an agent that has `plugin_manager`, call `install_bundle` with this
  directory as the target.

The local bundle is linked into the profile. Keep the source directory in
place; if you move it, reinstall from the new path.

## Example

[`examples/toolchain`](examples/toolchain/guide.md) is the author's macOS
Homebrew + mise + OrbStack setup: a `PreToolUse` guard, a `SessionStart`
project note, `BASH_ENV` mise activation, and an always-on policy section. Copy
its scripts to `~/.dsh/hooks/`, merge `config.patch.yml` into your profile's
`cordis.patch.yml`, and adapt the package lists to your machine.

## Config

Configure the plugin on its `dsh-hooks` line in the profile's
`cordis.patch.yml`; `config` is the DSH Cordis Config.

| Field | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | `false` skips hooks, `env`, `systemPrompt`, notifications, and event recording |
| `hooks` | object | `{}` | Claude Code-shaped hooks keyed by event name |
| `env` | object | `{}` | Extra environment variables, set only when the Host has not already set them; removed when `enabled` becomes false or the plugin is disposed, and restored when re-enabled |
| `systemPrompt` | string | `''` | Inline always-on prompt; an empty string adds no section |
| `systemPromptOrder` | number | `995` | Order of the system prompt section |
| `idleNotification` | object | `{ enabled: false, delaySeconds: 60 }` | Emit `Notification` with `notification_type: "idle_prompt"` after the agent stays idle for `delaySeconds` |
| `audit` | object | see below | Opt-in persistent JSONL audit log |
| `audit.enabled` | boolean | `false` | `true` writes hook events to the audit log; the default creates no directory |
| `audit.path` | string | `''` | Audit directory; empty uses `$DSH_HOME/state/dsh-hooks/audit` (default `~/.dsh/state/dsh-hooks/audit`). The configured directory is tightened to `0700` on write, so use a dedicated directory |
| `audit.retentionDays` | number | `30` | Delete audit files older than this many days on startup |
| `audit.maxFileBytes` | number | `10485760` | Rotate to the next part when a file would exceed this many bytes |
| `audit.maxTotalBytes` | number | `104857600` | Delete oldest files when the audit directory exceeds this size |
| `audit.includeReason` | boolean | `true` | Set `false` to omit clipped hook reasons from audit records |

```yaml
- id: dsh-hooks
  name: '@will2zhaoyc/dsh-hooks'
  config:
    enabled: true
    hooks:
      SessionStart:
        - matcher: '*'
          hooks:
            - type: command
              command: node "$HOME/.dsh/hooks/session-start.mjs"
              timeout: 10
      PreToolUse:
        - matcher: bash
          hooks:
            - type: command
              command: node "$HOME/.dsh/hooks/toolchain-guard.mjs"
              timeout: 10
    env:
      BASH_ENV: ~/.dsh/hooks/mise-bash-env.sh
    systemPrompt: |-
      ## Toolchain policy (macOS)
      Follow the policy in ~/.dsh/AGENTS.md.
    systemPromptOrder: 995
    idleNotification:
      enabled: false
      delaySeconds: 60
    audit:
      enabled: false
      path: ''
      retentionDays: 30
      maxFileBytes: 10485760
      maxTotalBytes: 104857600
      includeReason: true
```

- `hooks` values are arrays of `{ matcher, hooks }` groups, where each group's
  `hooks` is an array of `{ type: "command", command, timeout? }`. Optional
  handler fields: `timeout` / `timeoutMs`, `once` (run at most once per
  session), `async` (run in the background; cannot block), and `onFailure`
  (`"continue"` default, or `"block"` to treat timeouts, bad exits, and
  invalid JSON as blocking). Unsupported `type` values (for example `prompt`)
  and malformed matcher regexes are skipped with a warning.
- Matching hooks run in parallel, and duplicate command handlers are dropped;
  decisions keep configuration order. For `PreToolUse`, the most restrictive
  decision wins: `deny` > `ask` > allow. `async: true` hooks never contribute
  to a decision and are recorded as a separate event row when they settle.
- `matcher` is a regular expression or `*`; it matches the event's subject:
  source for `SessionStart`, tool name for `PreToolUse` / `PostToolUse` /
  `PostToolUseFailure` / `PermissionRequest`, provider for `SubagentStart` /
  `SubagentStop`, trigger (`manual` / `auto`) for `PreCompact`, and
  `notification_type` (`permission_prompt` / `question` / `idle_prompt` /
  `error`) for `Notification`. Wildcard events match anything.
- `timeout` is seconds (Claude Code style); `timeoutMs` is also accepted. The
  default is 10 seconds (`async: true` alone defaults to the 600-second cap).
- Commands run through the injected DSH shell service (`ctx.shell`) with the
  session cwd, the JSON event on stdin, and `DSH_HOOKS=1` plus
  `DSH_HOOK_EVENT`, `DSH_HOOK_SESSION_ID`, and `DSH_PROJECT_DIR`; they inherit
  the executor's policy.
- Exit `0` allows; exit `2` blocks and uses stderr as the reason; other exits
  are non-blocking errors unless the handler sets `onFailure: "block"`.
  Stdout JSON may carry `hookSpecificOutput.permissionDecision`,
  `hookSpecificOutput.permissionDecisionReason`, and
  `hookSpecificOutput.additionalContext`; the legacy `decision: "block"` +
  `reason` form is accepted too. Plain-text stdout from `SessionStart` and
  `UserPromptSubmit` is added to the context, matching Claude Code.
- `PermissionRequest` reads `hookSpecificOutput.decision.behavior`
  (`"allow"` or `"deny"` + `message`). An allow claims the DSH approval as
  `allowed-once`; a deny returns `rejected`. With no decision, or exit `2`
  (not a `PermissionRequest` decision, per Claude Code), the request falls
  through to the UI answerer. `tool_input` is filled from the tool call's
  earlier `PreToolUse` payload because DSH's `approval/request` payload itself
  has no arguments; `updatedInput` is not supported.
- `PostToolUse` and `PostToolUseFailure` accept a DSH extension,
  `hookSpecificOutput.content`, to replace the tool result's content. A
  non-empty string becomes one text block; an array of 1–64 content blocks
  with a string `type` (text blocks need a string `text`) is passed through.
  The first valid replacement in config order wins, `block` still wins, and
  invalid content is a non-blocking error unless `onFailure: "block"`. The
  downstream `tools/post-execute` waterfall is still called: a downstream
  block still wins, downstream `additionalContexts` are preserved, and when a
  replacement is applied the downstream `value` is dropped because DSH cannot
  carry both `content` and `value`. A `PreToolUse` denial is marked
  `HookDeniedError`; a post hook's `content` replacement is skipped for that
  denial (its run is recorded as `observed` with the skip reason). An explicit
  post-hook `block` still supplies its own block feedback.
- `Notification` fires for four `notification_type` values:
  `permission_prompt` (an approval request handed to the UI because
  `PermissionRequest` made no claim), `question` (a `user-questions/request`
  prompt), `idle_prompt` (optional via `idleNotification`), and `error`
  (`agent/error`). `matcher` matches the `notification_type`. The question
  observer uses `prepend` and always delegates with `next()`, so DSH's remote
  answerer cannot shadow it.
- `systemPrompt`, `env`, `idleNotification`, and `audit` are DSH extensions,
  not Claude Code fields. `systemPrompt` is inline text registered at
  `systemPromptOrder` (default 995); `env` writes only variables the Host has
  not already set and restores them when the plugin is disposed.
- Configuration is part of the DSH plugin Config and is loaded by DSH with the
  plugin. The engine does not read a separate config file or re-read it per
  event. `enabled`, `hooks`, and `systemPrompt` are volatile Config fields, so
  DSH applies changes to them without reinstalling the plugin.

## Configuration changes

There is no plugin-owned configuration page. On the Plugins page, `dsh-hooks`
appears as a bundle with its component row, but it has no **Configure** view
and registers no configuration slot. Edit the `config` mapping on its entry in
the profile's `cordis.patch.yml`; the table above lists every field. The DSH
plugin Config is loaded with the plugin.

`collectHookHints()` and `validateHookConfig()` expose path-addressed
diagnostics to Host code, and `hookConfigWarnings()` reports malformed entries
when the plugin is applied. Unknown hook events, invalid matcher regexes,
unsupported `type` values (only `command` runs), empty commands, non-positive
or oversized timeouts, invalid `onFailure` / `async` / `once` values, and
duplicate handlers are reported with a path such as
`hooks.PreToolUse[0].hooks[1].timeout`.

### Migrating from 0.1.x

0.2.0 replaces the external config file with the DSH plugin Config and routes
commands through `ctx.shell`. Move the old config fields into `config` on the
`dsh-hooks` line: `hooks` and `env` keep their shapes, `systemPromptOrder` and
`enabled` are unchanged, and `systemPrompt` is now inline text rather than a
file path. See [docs/DETAIL.md](docs/DETAIL.md) for the full migration notes.

## Session panel

In the Web profile, `dsh-hooks` adds a **Hook events** section to the
Session panel (the header toggle beside the Conversation title). The section is
scoped to the open Session, so switching Sessions switches the event list.

- A summary line gives the loaded event count plus its blocked, approval-request,
  and failed counts. Once older events have been evicted, the count reads
  `Latest N of M events`; the outcome counts cover the retained rows.
- Rows show the newest event first, with the hook event name and subject (for
  example `PreToolUse · bash`), the outcome, and the local clock time. Click a
  row to see each hook run: script label, outcome, duration, exit code, and the
  clipped reason or injected context. The row's detail line stays clipped;
  expanding the row reveals the full stored text.
- The list shows five rows and uses the Session panel's own fold control when
  two or more older rows remain. Outcomes are `allowed`, `blocked`, `asked`,
  `context`, `replaced`, `timeout`, `error`, and `observed`. `asked` is shown
  as “Approval requested”; it is a historical record and does not track the
  later approval result. `replaced` records a `PostToolUse` /
  `PostToolUseFailure` content replacement. `async: true` hooks are recorded
  as a separate row when they settle.
- The Host keeps a bounded in-memory log per Session: 200 events and 100
  Sessions, least recently used first out. Entries contain only the event
  name, subject, outcome, durations, hook script label, a clipped reason or
  context (400 characters), and timestamps. Prompts, tool inputs, and stdout
  are not retained. The log is cleared when the Host process restarts; it is
  not part of the Session log.
- The browser reads the current Session's list from the authenticated exact
  route `GET /api/dsh-hooks/session?sessionId=…&limit=…` (default 50, maximum
  200; `cache-control: no-store`). The response includes a lifetime `total`, a
  `retained` count, `counts` over the retained events, and newest-first
  `events`. The route is registered only while the optional `connection`
  service is available, so CLI profiles keep working. The section renders
  nothing when the Session has no events or `enabled: false`.
- Live updates use `GET /api/dsh-hooks/session/stream?sessionId=…&limit=…`
  (`text/event-stream; charset=utf-8`, `cache-control: no-store, no-transform`,
  `x-accel-buffering: no`). It sends an `event: snapshot` with the same payload
  as the GET route, then one `event: update` per new hook event
  (`ok`, `sessionId`, `event`, `total`, `retained`, `revision`, `counts`), and
  a `: ping` comment every 20 seconds. Aborting the request, cancelling the
  stream, or a stalled consumer closes the stream and unsubscribes. The browser
  opens this stream and merges consecutive revisions; if the route is missing
  (404/405/501) or is not an event stream, it falls back to polling the GET
  route every two seconds. A revision gap reconnects for a fresh snapshot;
  reconnects back off from 500 ms to 8 s. A stream or poll failure keeps the
  last loaded list and shows a retry line; an initial failure shows that line
  without a list.

## Event mapping

| Claude Code hook | DSH interception point | Capability |
|---|---|---|
| `SessionStart` | `agent/created` | inject `additionalContext` or plain-text stdout; cannot block creation |
| `UserPromptSubmit` | `agent/pre-step` | reject the prompt or append context / plain-text stdout |
| `PreToolUse` | `tools/pre-execute` | `deny`, `ask`, or allow; **no `updatedInput` rewriting** |
| `PermissionRequest` | `approval/request` (`prepend`) | claim approval before the UI answerer: `allow` → `allowed-once`, `deny` → `rejected`; no `updatedInput` |
| `PostToolUse` | `tools/post-execute` (success) | block the result, append context, or replace `content` (DSH extension); calls and merges downstream `next()` |
| `PostToolUseFailure` | `tools/post-execute` (`isError: true`) | block, append context, or replace `content`; only runs when configured, otherwise `PostToolUse` keeps covering failures |
| `Notification` | `approval/request` UI fallback, `user-questions/request`, `agent/status` idle, `agent/error` | observe only; `notification_type` is `permission_prompt`, `question`, `idle_prompt`, or `error` |
| `Stop` | `agent/turn-stopping` | block the stop by steering another step; `onFailure` has no effect |
| `SubagentStart` | `subagent/start` | observe only; DSH event is emit-only |
| `SubagentStop` | `subagent/end` | observe only; DSH event is emit-only; `onFailure` has no effect |
| `PreCompact` | `session/event` `compaction/start` | observe only; no pre-compact waterfall |
| `SessionEnd` | `session/disposed` | observe only |

`PreToolUse` arguments are logged before policy, so this engine can deny or
ask, but cannot rewrite `tool_input`. `ask` uses DSH's approval service; when
approvals are disabled or unavailable, the call fails closed. When
`PostToolUse` adds context, the engine calls the rest of DSH's
`tools/post-execute` waterfall and merges `additionalContexts` into its
decision instead of replacing it.

## Hook payload

The JSON on stdin is Claude Code-shaped plus DSH fields:

```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "...",
  "cwd": "/path/to/project",
  "tool_name": "bash",
  "tool_input": { "command": "brew install node" },
  "tool_use_id": "...",
  "dsh_profile": "desktop"
}
```

`SessionStart` adds `source`; `UserPromptSubmit` adds `prompt`, `turn`, `step`;
`PermissionRequest` adds `tool_input` (from the cached `PreToolUse` call),
`tool_use_id`, and `reason`; `PostToolUseFailure` adds `error` and
`is_interrupt`; `Notification` adds `notification_type`, `title`, `message`,
plus `tool_name` / `tool_use_id` / `reason` for `permission_prompt`,
`question_count` / `tool_use_id` for `question`, and `turn` / `step` for
`error`; `SubagentStart` adds `agent_id`, `parent_session_id`, `agent_type`,
`run_id`, `provider`, and `local`; `Stop` adds `stop_hook_active`; observer
events add their own fields. `dsh_profile` and the audit `profile` come from
DSH's `profileContext` (falling back to a Host `DSH_PROFILE` only when that
context is absent), not from the per-shell `DSH_PROFILE` tool environment.

## Audit log

The persistent audit log is disabled by default (`audit.enabled: false`) and
creates no directory while disabled. When enabled, each recorded hook event is
appended as one JSON line to
`audit-<profile>-<YYYY-MM-DD>-<part>.jsonl` under `audit.path` or
`$DSH_HOME/state/dsh-hooks/audit` (default `~/.dsh/state/dsh-hooks/audit`).
Records contain `v: 1`, `at`, `sessionId`, `profile`, optional `id`, `event`,
optional `subject`, `outcome`, `durationMs`, optional clipped `reason`, and
`runs` (`hook`, `outcome`, `durationMs`, optional `code` / `timedOut` /
`reason`). They never contain prompts, tool inputs, or stdout. The directory is
created or tightened to `0700` on write, and files are `0600`; writes are serialized and a write failure
warns once without affecting hooks. Files rotate by UTC date and
`maxFileBytes` (a single record larger than the limit stays alone in its file),
and `prune()` (run best-effort at startup) removes files older than
`retentionDays` and then oldest files until `maxTotalBytes` is met, skipping
the currently open file. `audit.includeReason: false` omits reasons.

The authenticated exact route
`GET /api/dsh-hooks/audit?sessionId=…&limit=…&cursor=…` returns newest-first
entries for one Session: `limit` defaults to 50 and caps at 200. The response
is `{ ok, enabled, sessionId, entries, hasMore, nextCursor? }`; when
`hasMore` is true, pass `nextCursor` as `cursor`. The cursor includes the
record's timestamp and audit-file position, so records sharing an `at` are not
lost. `nextBefore` is retained as an alias of the same opaque cursor.
`before` still accepts a legacy numeric exclusive `at` bound; it also accepts
an opaque cursor. Corrupt lines and non-v1 records are skipped. While disabled
it returns `enabled: false` with an empty list. A missing or overlong
`sessionId` or an invalid cursor/timestamp returns HTTP 400. The route scans
the audit files on request, so the retention and total-size limits bound the
read cost.

## Safety and limits

- Hooks run with the Host's authority through the injected DSH shell service
  (`ctx.shell`) and inherit the executor's policy. Treat every command in the
  plugin Config and every script it names as trusted code; hooks are not a
  sandbox.
- A command hook is a new process per matching event; keep them fast. Matching
  hooks run in parallel and duplicate handlers are deduplicated.
- The engine is fail-open for shell errors and non-blocking hook exits, so a
  broken script does not brick the shell. A hook that intentionally exits `2`
  still blocks. Set `onFailure: "block"` when a guard must fail closed on
  timeouts, bad exits, or invalid JSON (`PreToolUse`, `UserPromptSubmit`,
  `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`).
- `async: true` runs in the background, cannot block or add context, and is
  recorded as a separate event row when it finishes. `once: true` consumes the
  handler on first use per Session.
- Hook scripts are user policy, not sandboxing. They do not inspect network
  traffic or arbitrary shell syntax.
- The audit log is off by default. When enabled it persists hook event
  metadata (the same clipped fields as the in-memory view: event, subject,
  outcome, duration, hook labels, clipped reasons, timestamps, session/profile
  ids) under the DSH state directory or `audit.path`, not prompts, tool
  inputs, or stdout. Files are created `0600` in a `0700` directory (existing
  directories are tightened on write), rotated
  by size and UTC date, and pruned by retention days and total size. The read
  route `GET /api/dsh-hooks/audit?sessionId=…&limit=…&cursor=…` is exposed on
  the same authenticated Host connection as the Session routes; treat the
  directory as sensitive operational data.

## Disable

Disable or remove the bundle in **Plugins**, or set `enabled: false` in the
plugin's DSH Config. To stop a specific hook, remove its entry or return `0`
early.

## Testing

```sh
npm ci
npm test
```

83 tests: 12 hook-runner (matching, dedupe, config warnings, decision parsing,
command hooks, timeout, `once` tracking, environment, hook labels, and
injected-shell routing), 47 event-handler cases (including parallel execution,
`onFailure`, `async`, plain-text context, `PostToolUseFailure`,
`PermissionRequest`, `SubagentStart`, non-zero exit handling, the bounded
event log, config validation hints, output `content` replacement, the four
`Notification` sources, the SSE stream and disposal, the audit route, and
session routes), 16 audit-module tests (directory resolution, rotation,
privacy filtering, same-timestamp cursor pagination, prune, permissions,
failure handling, disposal), 5 client-module tests (slot registration, locales,
absence of the removed configuration form, SSE merge/fallback/reconnect), and
3 toolchain example tests.
`npm test` uses `scripts/test.mjs`, which removes inherited `DSH_PROFILE` and
`DSH_HOME` so the result is the same in a DSH shell. See
[TEST-MATRIX.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/TEST-MATRIX.md) and [ISSUES.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/ISSUES.md).

## Development

```sh
npm ci
npm test
```

CI runs both commands on Node 22 and 24.

`npm publish` runs `npm run check:release` and `npm test` before packing; CI
runs the same checks. The DSH `PreToolUse` release guard in
`examples/toolchain/release-guard.mjs` is an extra agent-side guard and does
not cover commands run directly in a terminal. See
[docs/RELEASE.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/RELEASE.md).

## Versioning

- `0.5.0` adds `PostToolUse` / `PostToolUseFailure` output `content`
  replacement, four
  `Notification` sources (`permission_prompt`, `question`, `idle_prompt`,
  `error`), the SSE session event stream (with GET polling fallback), and the
  opt-in persistent JSONL audit log with its read route. `enabled`, `hooks`,
  and `systemPrompt` are volatile config fields; `idleNotification` and
  `audit` are added to the Config schema. `engines.dsh` is now
  `>=0.3.0-rc.4 <0.4.0`. Configuration is edited in the profile's
  `cordis.patch.yml`; there is no plugin-owned configuration form. Tests grew
  from 51 to 83. See [docs/VERIFICATION.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/VERIFICATION.md) for live
  evidence.
- `0.4.0` brings the engine closer to Claude Code on DSH-native terms:
  parallel matching hooks with dedupe; `once`, `async`, and `onFailure`
  handler fields; DSH hook environment variables; plain-text context from
  `SessionStart` / `UserPromptSubmit`; `PostToolUseFailure`; `PermissionRequest`
  wired to `approval/request` with cached `tool_input`; `SubagentStart`; and a
  `PostToolUse` context fix that now calls and merges with the downstream
  `tools/post-execute` decision instead of replacing it. `PostToolUse` runs on
  success; failures use `PostToolUseFailure` when configured, otherwise fall
  back to `PostToolUse`. `PreCompact` matcher now matches the trigger and
  `SubagentStart` / `SubagentStop` match the provider. Tests grew from 34 to
  51. Live testing on DSH `0.3.0-rc.4` also fixed JSON stdout being honored
  on non-zero exits and the subagent cwd environment.
- `0.3.0` adds the Session panel **Hook events** section, a bounded per-Session
  in-memory hook event log, and its authenticated
  `GET /api/dsh-hooks/session` route. Hook decisions and Config are unchanged;
  the new `./client` export provides the browser half.
- `0.2.1` is a docs-only release correcting the npm README that was captured
  before the 0.2.0 documentation was finalized. Runtime code is unchanged from
  `0.2.0`.
- `0.2.0` moves configuration to the DSH plugin Config and hook execution to
  the injected `ctx.shell`; this is a breaking config migration. See
  [docs/DETAIL.md](docs/DETAIL.md).
- `0.1.1` widens `engines.dsh` to `>=0.2.2-rc.5 <0.4.0` for DSH `0.3.0-rc.2`,
  keeping `0.2.x` support; no plugin code changes.
- `0.1.0` is the first non-beta release: core events, Stop steering, live
  SubagentStop/SessionEnd payloads, and the fishhook Plugin Manager icon.
  `PermissionRequest` and observe-only event blocking remain open.
- Pre-1.0 semver applies: breaking changes may land in a minor bump
  (`0.1.x` → `0.2.0`).

## Marketplace

Submission entry, timing, and the icon note live in
[docs/MARKETPLACE.md](https://github.com/will2zhaoyc/dsh-hooks/blob/main/docs/MARKETPLACE.md).

## License

MIT. See [LICENSE](LICENSE).
