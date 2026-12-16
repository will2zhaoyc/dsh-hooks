#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

let raw = ''
for await (const chunk of process.stdin) raw += chunk
let payload
try {
  payload = JSON.parse(raw || '{}')
} catch {
  process.exit(0)
}

if (payload?.hook_event_name !== 'PreToolUse' || payload?.tool_name !== 'bash') process.exit(0)
const command = payload?.tool_input?.command
if (typeof command !== 'string') process.exit(0)
if (!/(?:^|[;&|({]\s*)(?:npm|pnpm|yarn|bun)\s+publish(?:\s|$)/.test(command)) process.exit(0)
if (/\s--dry-run(?:\s|$)/.test(command)) process.exit(0)

const cwd = payload.cwd || process.cwd()
let root
try {
  root = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
} catch {
  process.exit(0)
}
let pkg
try {
  pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
} catch {
  process.exit(0)
}
if (pkg.name !== '@will2zhaoyc/dsh-hooks') process.exit(0)

try {
  execFileSync(process.execPath, ['scripts/check-release.mjs'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npm, ['test'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
} catch (error) {
  const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim()
  process.stderr.write(`[release-guard] 已阻止 npm publish：发布前检查未通过。\n${output}\n`)
  process.exit(2)
}

process.exit(0)
