# Verification

Date: 2026-12-07 (Asia/Shanghai)
Version: `0.1.0-alpha.2`
Profile: `desktop`
Bundle: `@will2zhaoyc/dsh-hooks`
Install: local bundle link

## Unit tests

```sh
npm test
```

Result: 9 tests, 9 pass, 0 fail. Covers matcher semantics, hook flattening,
JSON/decision parsing, command-hook stdin/stdout, exit-code propagation,
timeout killing, the toolchain example's classifier/guard, and the
SessionStart project note.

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
| `PostToolUse` | temporary `exit 2` hook on a bash command containing `POST_HOOK_TEST` | tool result replaced with `POST_HOOK_BLOCKED` |

## Capability gaps (current DSH seams)

- `PreToolUse` cannot rewrite `tool_input`; DSH logs arguments before policy.
- `SubagentStop`, `PreCompact`, `SessionEnd`, and `Notification` are observer-only
  because their DSH events are emit-only or lack a pre-waterfall.
- `PermissionRequest` is not wired separately in v1; use `PreToolUse` `ask`.
- `Stop` is implemented via `agent/turn-stopping` + `agent.steer`, with a
  two-attempt loop guard; it was not exercised by a live turn in this test.

## Notes

- The original prototype bundle was removed from the profile. Its policy and
  rule engine now live in `~/.dsh/hooks/` and `examples/toolchain/`.
- `hooks` arrays are re-read on every event; `systemPromptFile` is re-read at
  each assembly; `env` is sampled at plugin activation.
- Hook scripts run with Host authority. Treat `~/.dsh/hooks.json` and its
  scripts as trusted code.
