# Toolchain example

This is the author's macOS setup, included as a working example of the hooks
engine. It is **not required** by `dsh-hooks`; copy it and adapt the package
lists/messages to your machine.

It assumes:

- Homebrew for GUI apps and non-runtime CLI tools;
- mise for language runtimes and versioned CLIs;
- OrbStack for Docker and Linux VMs.

## Files

- `hooks.json` — hooks config to merge into `~/.dsh/hooks.json`.
- `toolchain-guard.mjs` — `PreToolUse` entry point (reads JSON from stdin).
- `toolchain-rules.mjs` — the command classifier and messages.
- `session-start.mjs` — adds a project note when `.mise.toml` is present.
- `mise-bash-env.sh` — `BASH_ENV` script for non-interactive bash calls.
- `toolchain-policy.md` — always-on system prompt section.

## Install

```sh
mkdir -p ~/.dsh/hooks
cp examples/toolchain/*.mjs examples/toolchain/*.sh examples/toolchain/*.md ~/.dsh/hooks/
cp examples/toolchain/hooks.json ~/.dsh/hooks.json   # or merge the hooks array
```

Then enable `dsh-hooks` in the DSH profile. The example `hooks.json` points at
`$HOME/.dsh/hooks/...`, so it works after copying.

## Test

```sh
node --test examples/toolchain/test/toolchain.test.mjs
```
