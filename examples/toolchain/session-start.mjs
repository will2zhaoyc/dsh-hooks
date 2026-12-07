import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/** SessionStart hook: note when the session starts inside a mise-pinned project. */
function main() {
  let input
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    process.exit(0)
  }

  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd()
  let dir = cwd
  let found = false
  while (dir && dir !== '/') {
    if (
      existsSync(resolve(dir, '.mise.toml')) ||
      existsSync(resolve(dir, 'mise.toml')) ||
      existsSync(resolve(dir, '.tool-versions'))
    ) {
      found = true
      break
    }
    dir = dirname(dir)
  }

  if (!found) process.exit(0)

  const text = [
    'This project has a mise config. DSH sets BASH_ENV, so non-interactive bash calls activate the project version automatically.',
    'Use the bash tool\'s `workdir` parameter rather than a `cd` inside the command; BASH_ENV runs at shell startup.',
    'Confirm with `mise current`; use `mise exec -- <cmd>` when you need explicit control.',
  ].join('\n')

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text },
    }),
  )
}

main()
