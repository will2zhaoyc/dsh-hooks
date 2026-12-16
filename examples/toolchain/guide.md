# Toolchain example

This is the author's macOS setup, included as a working example of the hooks
engine. It is **not required** by `dsh-hooks`; copy it and adapt the package
lists/messages to your machine.

It assumes:

- Homebrew for GUI apps and non-runtime CLI tools;
- mise for language runtimes and versioned CLIs;
- OrbStack for Docker and Linux VMs.

## Files

- `config.patch.yml` — the `dsh-hooks` profile patch entry, with `hooks`, `env`,
  inline `systemPrompt`, and `systemPromptOrder: 995`.
- `toolchain-guard.mjs` — `PreToolUse` entry point (reads JSON from stdin).
- `toolchain-rules.mjs` — the command classifier and messages.
- `session-start.mjs` — adds a project note when `.mise.toml` is present.
- `mise-bash-env.sh` — `BASH_ENV` script for non-interactive bash calls.
- `toolchain-policy.md` — the policy text used as the inline `systemPrompt`.
- `release-guard.mjs` — optional `PreToolUse` guard for `npm publish` in this
  repository; it runs the repository's release check and tests before an agent
  publishes.

## Install

Copy the scripts to `~/.dsh/hooks/`:

```sh
mkdir -p ~/.dsh/hooks
cp examples/toolchain/*.mjs examples/toolchain/*.sh ~/.dsh/hooks/
```

Then merge the `dsh-hooks` entry from `examples/toolchain/config.patch.yml`
into the `cordis.patch.yml` of the DSH profile you use (for example
`~/.dsh/profiles/desktop/cordis.patch.yml`). Merge the entry rather than
replacing the whole profile file. The example commands reference
`$HOME/.dsh/hooks/...`, so they work after copying.

The `systemPrompt` is inline in the Config, not a separate file. If you change
the policy, edit the `systemPrompt` text in the merged Config; copy the same
text to `toolchain-policy.md` if you want to keep the source file in sync.

## Test

```sh
node --test examples/toolchain/test/toolchain.test.mjs
```
