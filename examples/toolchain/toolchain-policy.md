## Toolchain policy (macOS)
Marker: DSH-HOOKS-2026-12

This Mac uses **mise** for language runtimes and versioned CLIs, **Homebrew** for GUI apps and other CLI tools, and **OrbStack** for Docker and Linux VMs.

Before installing, check `mise ls <tool>` or `brew list <formula>`.

- Never `brew install` node, python, java/openjdk, go, rust, ruby, php, dotnet, bun, deno, pnpm, yarn, uv, pipx, gradle, maven, nvm, pyenv, rbenv, asdf, colima, podman, docker, docker-compose, or mise itself.
- Use `mise use -g <tool>@<version>` globally, or `mise use <tool>@<version>` in a project.
- Never use `sudo`; never run global npm/pnpm/bun/yarn installs; never pip into system Python; never install Docker Desktop, Colima, or Podman.
- Shell calls run `bash -c` in a fresh shell: use the `workdir` parameter, not `cd` chains (the engine's `BASH_ENV` activation sees the startup directory). The engine activates mise automatically when a project has `.mise.toml`, `mise.toml`, or `.tool-versions`; `mise exec -- <cmd>` is the explicit fallback.

The native `dsh-hooks` engine runs `~/.dsh/hooks/toolchain-guard.mjs` on PreToolUse. If a command is denied, follow the correction; do not bypass it. Detailed policy: `~/.dsh/AGENTS.md`.
