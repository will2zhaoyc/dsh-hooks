# DSH hooks

[English](README.md) | [简体中文](docs/zh.md)

[![status](https://img.shields.io/badge/status-0.1.1-brightgreen)](CHANGELOG.md)
[![npm](https://img.shields.io/npm/v/@will2zhaoyc/dsh-hooks?label=npm&color=blue)](https://www.npmjs.com/package/@will2zhaoyc/dsh-hooks)

A native DeepSeek Harness hooks engine. It reads a Claude Code-shaped
`hooks.json`, matches events and tool names, runs commands with JSON on stdin,
and maps their exit codes / JSON to DSH decisions. It is **not** a Claude Code
bridge: no `~/.claude/settings.json`, no external hook protocol adapter, no
`dsh-hooks-claude-code` dependency.

The plugin is deliberately generic: the toolchain rules live in
`~/.dsh/hooks/toolchain-guard.mjs`, not in this package. Changing the policy
does not rename or reinstall the plugin.

## Status

Current version: **0.1.1**. Supported DSH: `>=0.2.2-rc.5 <0.4.0`; verified on
`0.2.2-rc.5` and `0.3.0-rc.2`. The hook config schema is `version: 1`; the
engine is tested across 29 automated tests and 7 live event paths. See
[TEST-MATRIX.md](docs/TEST-MATRIX.md) and [ISSUES.md](docs/ISSUES.md).

## Install

Published to npm as `@will2zhaoyc/dsh-hooks@0.1.1` under `latest`:

```sh
npm install @will2zhaoyc/dsh-hooks@0.1.1
# or: npm install @will2zhaoyc/dsh-hooks@latest
```

The previous `beta` tag remains on `0.1.0-beta.1`; `alpha` remains on
`0.1.0-alpha.3`.

Or install this directory as a local bundle:

- **Plugins** > **Add plugin** and select the repository directory; or
- with an agent that has `plugin_manager`, call `install_bundle` with this
  directory as the target.

The local bundle is linked into the profile. Keep the source directory in
place; if you move it, reinstall from the new path.

## Example

[`examples/toolchain`](examples/toolchain/guide.md) is the author's macOS
Homebrew + mise + OrbStack setup: a `PreToolUse` guard, a `SessionStart`
project note, `BASH_ENV` mise activation, and an always-on policy section.
Copy it to `~/.dsh/hooks/` and adapt the package lists to your machine.

## Config

Default path: `~/.dsh/hooks.json` (override with `DSH_HOOKS_CONFIG`).

```json
{
  "enabled": true,
  "systemPromptFile": "~/.dsh/hooks/toolchain-policy.md",
  "systemPromptOrder": 995,
  "env": {
    "BASH_ENV": "~/.dsh/hooks/mise-bash-env.sh"
  },
  "hooks": {
    "SessionStart": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node \"$HOME/.dsh/hooks/session-start.mjs\"", "timeout": 10 }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "bash",
        "hooks": [
          { "type": "command", "command": "node \"$HOME/.dsh/hooks/toolchain-guard.mjs\"", "timeout": 10 }
        ]
      }
    ]
  }
}
```

- `systemPromptFile` and `env` are DSH extensions, not Claude Code fields.
  `env` only sets variables the Host has not already set, and restores them
  when the plugin is disposed.
- `hooks` arrays are re-read on every event, so adding/removing a hook takes
  effect on the next event. `systemPromptFile` is re-read at each prompt
  assembly. `env` is sampled when the plugin activates; disable/enable the
  plugin after changing `env`.
- `matcher` is a regular expression or `*`; it matches the event's subject:
  source for `SessionStart`, tool name for `PreToolUse`/`PostToolUse`, and `*`
  for prompt/turn/session events.
- `timeout` is seconds (Claude Code style); `timeoutMs` is also accepted.
- Hooks run through `/bin/bash -c` with the session cwd and JSON on stdin.
- Exit `0` allows; exit `2` blocks and uses stderr as the reason; other exits
  are non-blocking errors. Stdout JSON may carry
  `hookSpecificOutput.permissionDecision`,
  `hookSpecificOutput.permissionDecisionReason`, and
  `hookSpecificOutput.additionalContext`; the legacy
  `decision: "block"` + `reason` form is accepted too.

## Event mapping

| Claude Code hook | DSH interception point | Capability |
|---|---|---|
| `SessionStart` | `agent/created` | inject `additionalContext`; cannot block creation |
| `UserPromptSubmit` | `agent/pre-step` | reject the prompt or append context |
| `PreToolUse` | `tools/pre-execute` | `deny`, `ask`, or allow; **no `updatedInput` rewriting** |
| `PermissionRequest` | `approval/request` (not wired in v1) | use `PreToolUse` `ask` for now |
| `PostToolUse` | `tools/post-execute` | block the result or append context |
| `PostToolUseFailure` | `tools/post-execute` with `tool_response.isError` | same as `PostToolUse` |
| `Notification` | `agent/error` | observe only |
| `Stop` | `agent/turn-stopping` | block the stop by steering another step |
| `SubagentStop` | `subagent/end` | observe only; DSH event is emit-only |
| `PreCompact` | `session/event` `compaction/start` | observe only; no pre-compact waterfall |
| `SessionEnd` | `session/disposed` | observe only |

`PreToolUse` arguments are logged before policy, so this engine can deny or
ask, but cannot rewrite `tool_input`. `ask` uses DSH's approval service; when
approvals are disabled or unavailable, the call fails closed.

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
`Stop` adds `stop_hook_active`; observer events add their own fields.

## Safety and limits

- Hooks run with the Host's authority. Treat `~/.dsh/hooks.json` and every
  script it names as trusted code.
- A command hook is a new process per matching event; keep them fast.
- The engine is fail-open for config/read errors and non-blocking hook exits,
  so a broken hook does not brick the shell. A hook that intentionally exits
  `2` still blocks.
- Hook scripts are user policy, not sandboxing. They do not inspect network
  traffic or arbitrary shell syntax.

## Disable

Disable or remove the bundle in **Plugins**. To keep the engine but skip all
hooks, set `"enabled": false` in `~/.dsh/hooks.json`; the config is re-read on
each event. To stop a specific hook, remove its entry or return `0` early.

## Testing

```sh
npm test
```

29 tests: engine matching/decision parsing, command-hook execution and
timeouts, 20 event-handler cases, and the toolchain example. Live checks cover
`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`,
`SubagentStop`, and `SessionEnd`. See [TEST-MATRIX.md](docs/TEST-MATRIX.md) and
[ISSUES.md](docs/ISSUES.md).

## Development

```sh
npm test
```

The suite has no runtime dependencies. CI runs the same command on Node 22 and 24.

## Versioning

- `0.1.1` widens `engines.dsh` to `>=0.2.2-rc.5 <0.4.0` for DSH `0.3.0-rc.2`,
  keeping `0.2.x` support; no plugin code changes.
- `0.1.0` is the first non-beta release: core events, Stop steering, live
  SubagentStop/SessionEnd payloads, and the fishhook Plugin Manager icon.
  `PermissionRequest` and observe-only event blocking remain open.
- Pre-1.0 semver applies: breaking changes may land in a minor bump
  (`0.1.x` → `0.2.0`). The hook config carries its own `version` field so a
  future schema can migrate explicitly.
- Planned path: `0.1.x` fixes → `0.2.0` for new event coverage.

## Marketplace

Submission entry, timing, and the icon note live in
[docs/MARKETPLACE.md](docs/MARKETPLACE.md).

## License

MIT. See [LICENSE](LICENSE).
