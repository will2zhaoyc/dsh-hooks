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
`PostToolUse` / `Stop` / `UserPromptSubmit` hooks in its DSH plugin Config that can
deny, ask, block, steer, or inject context. The shared name is historical; the
functions are complementary, not duplicate.

## Icon

Current marketplace tile: `assets/icon-180.png`, cleaned from a Gemini-generated
fishhook JPEG. The checkerboard was a baked-in transparency preview, not real
alpha; the checked background was removed and the PNG now has real transparency
outside the rounded tile. The DSH Plugin Manager and the marketplace use the
same PNG; the obsolete early `icon.svg` sketch has been removed.

If you replace it, keep the filename `assets/icon-180.png`. Final prompt:

```text
Create a 1024x1024 PNG app icon for a developer tool named "DSH hooks".

Single centered symbol: a bold abstract fishhook — a thick J-shaped hook with a
small round eye at the top and a pointed barb at the tip. It fills about 60–70%
of the canvas. Flat vector, thick rounded strokes, geometric, high contrast,
no other icons.

Background: full-bleed dark navy #0F172A rounded-square tile, corner radius about
22% of the canvas, transparent outside the rounded corners. No white background.

Color: the hook uses a smooth blue-to-indigo gradient, #0EA5E9 top-left to
#2563EB bottom-right. No extra colors.

No text, no letters, no numbers, no terminal window, no shield, no 3D, no
photorealism, no mockup, no drop shadow, no border, no watermark, no small
details. Must stay legible at 96x96.

Output: 1024x1024 PNG, square, alpha.

Negative: text, letters, numbers, watermark, white background, photo, 3D render,
shadow, mockup, border, thin lines, complex details, multiple icons, shield,
terminal window.
```

Resize to 180 px without changing the name:

```sh
sips -z 180 180 icon.png --out assets/icon-180.png
```

