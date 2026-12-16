# DSH hooks

[English](README.md) | [简体中文](docs/zh.md)

[![status](https://img.shields.io/badge/status-0.2.1-brightgreen)](CHANGELOG.md)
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

Current version: **0.2.1**. Supported DSH: `>=0.2.2-rc.5 <0.4.0`; 0.2.0 is
verified on `0.3.0-rc.3`. The engine has 29 automated tests (7 hook-runner, 19
event-handler, 3 toolchain example); 0.1.1 also recorded 7 live event paths.
See [TEST-MATRIX.md](docs/TEST-MATRIX.md) and [ISSUES.md](docs/ISSUES.md).

## Install

Published to npm as `@will2zhaoyc/dsh-hooks@0.2.1` under `latest`:

```sh
npm install @will2zhaoyc/dsh-hooks@0.2.1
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
| `enabled` | boolean | `true` | `false` skips hooks, `env`, and `systemPrompt` |
| `hooks` | object | `{}` | Claude Code-shaped hooks keyed by event name |
| `env` | object | `{}` | Extra environment variables, set only when the Host has not already set them and restored when the plugin is disposed |
| `systemPrompt` | string | `''` | Inline always-on prompt; an empty string adds no section |
| `systemPromptOrder` | number | `995` | Order of the system prompt section |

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
```

- `hooks` values are arrays of `{ matcher, hooks }` groups, where each group's
  `hooks` is an array of `{ type: "command", command, timeout? }`.
- `matcher` is a regular expression or `*`; it matches the event's subject:
  source for `SessionStart`, tool name for `PreToolUse`/`PostToolUse`, and `*`
  for prompt/turn/session events.
- `timeout` is seconds (Claude Code style); `timeoutMs` is also accepted. The
  default is 10 seconds.
- Commands run through the injected DSH shell service (`ctx.shell`) with the
  session cwd, the JSON event on stdin, and `DSH_HOOKS=1`; they inherit the
  executor's policy.
- Exit `0` allows; exit `2` blocks and uses stderr as the reason; other exits
  are non-blocking errors. Stdout JSON may carry
  `hookSpecificOutput.permissionDecision`,
  `hookSpecificOutput.permissionDecisionReason`, and
  `hookSpecificOutput.additionalContext`; the legacy
  `decision: "block"` + `reason` form is accepted too.
- `systemPrompt` and `env` are DSH extensions, not Claude Code fields.
  `systemPrompt` is inline text registered at `systemPromptOrder` (default
  995); `env` writes only variables the Host has not already set and restores
  them when the plugin is disposed.
- Configuration is part of the DSH plugin Config and is loaded by DSH with the
  plugin. The engine does not read a separate config file or re-read it per
  event.

### Migrating from 0.1.x

0.2.0 replaces the external config file with the DSH plugin Config and routes
commands through `ctx.shell`. Move the old config fields into `config` on the
`dsh-hooks` line: `hooks` and `env` keep their shapes, `systemPromptOrder` and
`enabled` are unchanged, and `systemPrompt` is now inline text rather than a
file path. See [docs/DETAIL.md](docs/DETAIL.md) for the full migration notes.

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

- Hooks run with the Host's authority through the injected DSH shell service
  (`ctx.shell`) and inherit the executor's policy. Treat every command in the
  plugin Config and every script it names as trusted code; hooks are not a
  sandbox.
- A command hook is a new process per matching event; keep them fast.
- The engine is fail-open for shell errors and non-blocking hook exits, so a
  broken script does not brick the shell. A hook that intentionally exits `2`
  still blocks.
- Hook scripts are user policy, not sandboxing. They do not inspect network
  traffic or arbitrary shell syntax.

## Disable

Disable or remove the bundle in **Plugins**, or set `enabled: false` in the
plugin's DSH Config. To stop a specific hook, remove its entry or return `0`
early.

## Testing

```sh
npm ci
npm test
```

29 tests: 7 hook-runner (matching, decision parsing, command hooks, timeout,
and injected-shell routing), 19 event-handler cases, and 3 toolchain example
tests. See [TEST-MATRIX.md](docs/TEST-MATRIX.md) and
[ISSUES.md](docs/ISSUES.md).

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
[docs/RELEASE.md](docs/RELEASE.md).

## Versioning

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
[docs/MARKETPLACE.md](docs/MARKETPLACE.md).

## License

MIT. See [LICENSE](LICENSE).
