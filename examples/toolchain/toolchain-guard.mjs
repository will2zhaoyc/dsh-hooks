import { readFileSync } from 'node:fs'

import { classifyCommand } from './toolchain-rules.mjs'

/** PreToolUse hook: block known Homebrew/mise/OrbStack conflicts. */
function main() {
  let input
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    process.exit(0)
  }

  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'bash') process.exit(0)

  const command = input.tool_input?.command
  const reason = classifyCommand(command)
  if (reason) {
    process.stderr.write(reason + '\n')
    process.exit(2)
  }
  process.exit(0)
}

main()
