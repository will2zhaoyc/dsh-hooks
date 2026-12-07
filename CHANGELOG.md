# Changelog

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
