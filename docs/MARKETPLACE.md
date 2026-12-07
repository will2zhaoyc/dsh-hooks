# Marketplace submission

Prepared for [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin).
Do not open the PR before the repository is one day old.

## Timing

- Repository created: `2026-12-07T14:35:09Z`
- Eligible at: `2026-12-08T14:35:09Z` = **2026-12-08 22:35 Asia/Shanghai**
- Gate checks the plugin repository age automatically; an earlier PR gets a red X.

## Entry

Target file: `data/plugins/will2zhaoyc__dsh-hooks.yml`

```yaml
url: https://github.com/will2zhaoyc/dsh-hooks
name: will2zhaoyc/dsh-hooks
category: dev
description:
  en: 'Decision hooks for DSH with a Claude Code-shaped config: PreToolUse deny/ask, PostToolUse blocking, Stop steering, and SessionStart context.'
  zh: '面向 DSH 的决策型 hooks：Claude Code 形状配置，支持 PreToolUse 拒绝/询问、PostToolUse 阻断、Stop 继续与 SessionStart 上下文。'
icon: https://raw.githubusercontent.com/will2zhaoyc/dsh-hooks/main/assets/icon-180.png
```

Do not edit the generated READMEs by hand. Add the single YAML file and open the PR.

## Checklist

- [x] `dsh.bundle` in `package.json`
- [x] `cordis.patch.yml` at the repository root
- [x] real, working code
- [x] `dsh-plugin` topic on the repository
- [x] npm package with `repository` pointing back to this repo
- [x] GitHub-hosted PNG icon at `assets/icon-180.png`
- [x] single entry file, no generated README edits
- [ ] repository at least 1 day old (2026-12-08 22:35 Asia/Shanghai)

## Why this is not a duplicate of PeterBon/dsh-hooks

`PeterBon/dsh-hooks` is category `notify`: a fire-and-forget lifecycle
notification/automation plugin configured in `cordis.patch.yml`. It observes
events such as `turn/end` and `tool/call` and cannot block the agent.

This plugin is decision-oriented: Claude Code-shaped `PreToolUse` /
`PostToolUse` / `Stop` / `UserPromptSubmit` hooks in `~/.dsh/hooks.json` that can
deny, ask, block, steer, or inject context. The shared name is historical; the
functions are complementary, not duplicate.

## Icon prompt (optional replacement)

If you want an AI-generated alternative, keep the filename `assets/icon-180.png`:

```text
1024x1024 flat vector app icon for a developer tool called "DSH hooks".
Dark navy rounded-square tile (#0F172A), centered bold abstract fishhook /
event-hook symbol, blue-to-indigo gradient (#0EA5E9 -> #2563EB), one small white
terminal chevron accent, thick rounded strokes, geometric, high contrast, no text,
no letters, no 3D, no photorealism, no mockup, no border, transparent outside the
rounded square, crisp at 96px. PNG.

Negative: text, watermark, thin lines, complex details, white background, photo,
3D render, shadow, mockup, border.
```

Resize to 180 px without changing the name:

```sh
sips -z 180 180 icon.png --out assets/icon-180.png
```
