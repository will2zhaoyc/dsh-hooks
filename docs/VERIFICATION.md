# Verification

Date: 2026-12-14 (Asia/Shanghai)
Version: `0.1.1`
Profile: `desktop`
Bundle: `@will2zhaoyc/dsh-hooks`
Install: npm registry

## DSH 0.3 compatibility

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

The live checks below were recorded on DSH `0.2.2-rc.5`; the automated suite is
unchanged.

## Unit tests

```sh
npm test
```

Result: 29 tests, 29 pass, 0 fail. Covers matcher semantics, hook flattening,
JSON/decision parsing, command-hook stdin/stdout, exit-code propagation,
timeout killing, 20 event-handler cases, the toolchain example's
classifier/guard, and the SessionStart project note. See
[TEST-MATRIX.md](TEST-MATRIX.md) and [ISSUES.md](ISSUES.md).

## Live checks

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

## Hook event checks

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

## Capability gaps (current DSH seams)

- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are observer-only
  because their DSH events are emit-only or lack a pre-waterfall.
- `PermissionRequest` is not wired separately in v1; use `PreToolUse` `ask`.
- `Stop` is implemented via `agent/turn-stopping` + `agent.steer`, with a
  two-attempt loop guard; live-tested with `stop_hook_active:false` → `true`.

## Notes

- The original prototype bundle was removed from the profile. Its policy and
  rule engine now live in `~/.dsh/hooks/` and `examples/toolchain/`.
- `hooks` arrays are re-read on every event; `systemPromptFile` is re-read at
  each assembly; `env` is sampled at plugin activation.
- Hook scripts run with Host authority. Treat `~/.dsh/hooks.json` and its
  scripts as trusted code.
