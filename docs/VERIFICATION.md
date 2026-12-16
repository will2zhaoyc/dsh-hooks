# Verification

Date: 2026-12-16 (Asia/Shanghai)
Version: `0.3.0`
Profile: `desktop`
Bundle: `@will2zhaoyc/dsh-hooks`
Install: local bundle link

## 0.3.0 会话面板钩子事件

Running DSH: `0.3.0-rc.3`. The bundle was reinstalled from this checkout as a
local link (pnpm reported `@will2zhaoyc/dsh-hooks 0.3.0 <- …/plugins/dsh-hooks`)
after removing the previous npm copy. `plugin_manager` returned `application:
applied`, `enabled: true`, and no warnings. A later `set_plugin` on
`include:dsh-hooks` recomposed the latest source.

| Check | Result |
|---|---|
| Host Config | `Config.listConfigs` lists `include:dsh-hooks` with `patchId: dsh-hooks` and `status: schema` |
| Client slot | `Slots.listSubTree` on `conversation.session.panel.section` lists the `dsh-hooks` occupant at `order: 120`, `active: true` |
| Client module | `client.js` passes `node --check`; the manifest exports `./client` and declares `dsh.client` (`platform: web`, `immediately: true`) |
| Unit suite | 34 tests, 34 pass (8 hook-runner, 22 event-handler, 3 toolchain example, 1 client module) |
| Session event log | bounded newest-first snapshots with a lifetime `total` and `counts` over retained events (`retained`); a missing `sessionId` returns HTTP 400 and `cache-control: no-store` is set |

### Verification limits

- Computer Use reported `screenRecording: false` and `accessibility: false`,
  and the Web endpoint returns 401 without the authenticated browser session,
  so the agent could not capture or interact with the page itself. The live
  slot occupant is verified; the agent did not exercise the rendered panel or
  the authenticated GET end to end.
- The session events route and the hook event log are covered by unit tests in
  `test/events.test.mjs`; the UI polls `GET /api/dsh-hooks/session` from the
  registered Session panel section when a browser page is connected.
- A read-only UI/UX review subagent checked the source and the host Session
  panel CSS. Fixes applied after that review: summary counts now cover the
  loaded retained window (with a `Latest N of M events` label after eviction);
  readable labels use host label colours instead of low-contrast state
  colours (state tone stays on the decorative dot); `asked` reads as an
  approval request rather than a live pending count; poll failures keep the
  last list and show a retry line; the expanded view repeats the full event
  title; and the busy summary is no longer an `aria-live` region.

### Rendered evidence (user-provided screenshot)

The user later supplied a screenshot of the running Desktop Web surface for
this Session. It shows the `钩子事件` section beneath `上下文` (dsh-context),
with the summary `6 次事件 · 1 次拦截` and six newest-first
`PreToolUse · bash` rows: five `已放行 · 3 个钩子` rows at 23:02:40–23:03:30
and one earlier `已拦截 · toolchain-guard 拦…` row at 23:02:33. The section
renders at the intended order, the summary/row wording and status tones match
the design, the blocked reason is clipped inside its row, and the light theme
is legible. A follow-up user screenshot expands the 23:03:30 row and shows the
repeated full title, `时间：2026/12/16 23:03:30 · 耗时：200ms`, and three
per-hook runs: `已放行 · toolchain-guard.mjs · 81ms`,
`已放行 · model-ops-guard.mjs · 62ms`, and
`已放行 · release-guard.mjs · 57ms` (81 + 62 + 57 = 200ms). This confirms the
disclosure, expanded details, full-title repeat, and the per-run fields.
The Retry state, folding when two or more rows are hidden, dark theme, and
keyboard interaction remain visually unverified.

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

Result: 34 tests, 34 pass, 0 fail: 8 hook-runner, 22 event-handler, 3
toolchain-example tests, and 1 client-module test. Coverage includes matchers,
hook flattening,
JSON/decision parsing, command-hook stdin/stdout, exit codes, timeout killing,
routing through the injected shell service, native Config defaults/schema,
`env`/`systemPrompt`, disposal cleanup, the bounded event log, the session
events route, and SessionStart/SubagentStop recording. See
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
