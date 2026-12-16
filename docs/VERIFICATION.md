# Verification

Date: 2026-12-16 (Asia/Shanghai)
Version: `0.2.1`
Profile: `desktop`
Bundle: `@will2zhaoyc/dsh-hooks`
Install: local bundle link

## 0.2.0 原生配置与 shell

Running DSH: `0.3.0-rc.3`. During verification the plugin was installed from this
checkout as a local bundle link. The profile's
`~/.dsh/profiles/desktop/cordis.patch.yml` carries the plugin's DSH Config on
the `dsh-hooks` line (`enabled`, `hooks`, `env`, `systemPrompt`,
`systemPromptOrder: 995`) instead of an external JSON file.

| Check | Result |
|---|---|
| DSH plugin Config schema | visible with `enabled`, `hooks`, `env`, `systemPrompt`, and `systemPromptOrder` |
| Profile patch Config | `dsh-hooks` line in `cordis.patch.yml` provides `hooks`, `env`, inline `systemPrompt`, `systemPromptOrder: 995`, `enabled: true` |
| `PreToolUse` guard | `brew install --dry-run node` denied with the mise correction; executed through injected `ctx.shell` |
| `BASH_ENV` | `~/.dsh/hooks/mise-bash-env.sh`; project `.mise.toml` selected Node `22.23.1` |
| Fresh-session system prompt section | `Marker: DSH-HOOKS-2026-12` |
| Fresh-session workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

Hook commands run through the injected `ctx.shell` service with JSON stdin and
`DSH_HOOKS=1`; they inherit the Host executor's policy. The unit suite exercises
the same route with the fake shell in `test/shell.mjs`.

## Unit tests

```sh
npm ci
npm test
```

Result: 29 tests, 29 pass, 0 fail: 7 hook-runner, 19 event-handler, and 3
toolchain-example tests. Coverage includes matchers, hook flattening,
JSON/decision parsing, command-hook stdin/stdout, exit codes, timeout killing,
routing through the injected shell service, native Config defaults/schema,
`env`/`systemPrompt`, and disposal cleanup. See
[TEST-MATRIX.md](TEST-MATRIX.md) and [ISSUES.md](ISSUES.md).

## Capability gaps (current DSH seams)

- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are observer-only
  because their DSH events are emit-only or lack a pre-waterfall.
- `PermissionRequest` is not wired separately in v1; use `PreToolUse` `ask`.
- `Stop` is implemented via `agent/turn-stopping` + `agent.steer`, with a
  two-attempt loop guard; live-tested with `stop_hook_active:false` → `true`.

## Historical: 0.1.1 (2026-12-14)

The sections below describe the prior file-config release and are kept for the
record. Its live checks were recorded on DSH `0.2.2-rc.5`; the compatibility
check was run on `0.3.0-rc.2`.

### DSH 0.3 compatibility

Running DSH: `0.3.0-rc.2`. The profile had `0.1.0` installed; the plugin code is
unchanged in `0.1.1`, which widens `engines.dsh` to `>=0.2.2-rc.5 <0.4.0`.

| Check | Result |
|---|---|
| `list_plugins` row | `enabled: true`, `fiberPhase: active` |
| `PreToolUse` guard | `brew install --dry-run node` denied with the mise correction |
| `BASH_ENV` | `~/.dsh/hooks/mise-bash-env.sh`; project `.mise.toml` selected Node `22.23.1` |
| Fresh-session system prompt section | `Marker: DSH-HOOKS-2026-12` |
| Fresh-session workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

Relevant upgrade guide: `v0.2.2-rc.5/system-prompt-integrations`. The plugin is
a section provider, not a system-message consumer, and the fresh-session check
passed, so no migration is required. Checked current DSH 0.3 signatures for
`agent/created`, `agent/pre-step`, `agent/turn-stopping`, `agent/disposed`,
`agent/error`, `subagent/end`, `session/event`, `session/disposed`, and
`PromptSection`; all remain compatible.

### Live checks

| Check | Observed |
|---|---|
| `brew install --dry-run node` | denied by `~/.dsh/hooks/toolchain-guard.mjs`, suggests `mise use -g node@lts` |
| `brew list --formula \| wc -l` | `2` (allowed) |
| `docker context show` | `orbstack` (allowed) |
| `node --version` (default workspace) | `v26.14.0` (global mise `lts`) |
| `.mise.toml` project (node 22.23.1), `workdir` set | `node --version` → `v22.23.1`, `mise current node` → `22.23.1` |
| `BASH_ENV` in shell | `~/.dsh/hooks/mise-bash-env.sh` |
| System prompt section | `Marker: DSH-HOOKS-2026-12` |
| Workspace instructions | `Policy ID: DSH-TOOLCHAIN-2026-12` |

### Hook event checks

Temporary hooks were added, tested, then removed:

| Event | Probe | Observed |
|---|---|---|
| `SessionStart` | temporary marker in a project with `.mise.toml` | marker injected into the first user message |
| `UserPromptSubmit` | temporary `additionalContext` marker | fresh session saw `UPH_9c4e2a71` |
| `PreToolUse` | `brew install --dry-run node` | denied with the mise correction |
| `PostToolUse` | temporary `exit 2` hook on a bash command containing `POST_HOOK_TEST` | tool result replaced with `POST_HOOK_BLOCKED` |
| `Stop` | first block then `stop_hook_active:true` | one steer, then the turn stopped; two log entries |
| `SubagentStop` | direct child subagent | live payload had `session_id`, `parent_session_id`, `run_id`, `provider`, `local` |
| `SessionEnd` | child session disposal | live payload had the child `session_id` |
| `PreCompact` | unit test only | deterministic auto-compaction not used |
| `Notification` | unit test only | needs an induced agent error |

## Notes

- The original prototype bundle was removed from the profile. Its policy and
  rule engine now live in `~/.dsh/hooks/` and `examples/toolchain/`.
- Configuration comes from the DSH plugin Config on the `dsh-hooks` line in the
  profile's `cordis.patch.yml`: `hooks`, `env`, `systemPrompt`,
  `systemPromptOrder`, and `enabled`. DSH loads the Config with the plugin; the
  engine does not re-read it per event.
- Hook commands run with Host authority through the injected `ctx.shell` and
  inherit the executor's policy. Treat the commands in the plugin Config and the
  scripts under `~/.dsh/hooks/` as trusted code.
