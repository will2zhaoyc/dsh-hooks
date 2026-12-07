import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { classifyCommand } from '../toolchain-rules.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const guard = join(here, '..', 'toolchain-guard.mjs')
const sessionStart = join(here, '..', 'session-start.mjs')

test('classifies toolchain conflicts', () => {
  assert.match(classifyCommand('brew install node'), /mise use -g node@lts/)
  assert.match(classifyCommand('brew install python3'), /mise use -g python@3.15/)
  assert.match(classifyCommand('sudo brew install jq'), /不要使用 sudo/)
  assert.equal(classifyCommand('brew install jq'), null)
  assert.equal(classifyCommand('npm install'), null)
  assert.equal(classifyCommand('docker ps'), null)
})

test('toolchain guard script blocks and allows', () => {
  const deny = spawnSync('node', [guard], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'bash',
      tool_input: { command: 'brew install node' },
    }),
    encoding: 'utf8',
  })
  assert.equal(deny.status, 2)
  assert.match(deny.stderr, /mise use -g node@lts/)

  const allow = spawnSync('node', [guard], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'bash',
      tool_input: { command: 'brew list --formula' },
    }),
    encoding: 'utf8',
  })
  assert.equal(allow.status, 0)
})

test('session-start note appears only in a mise project', () => {
  const project = mkdtempSync(join(tmpdir(), 'dsh-hooks-project-'))
  const plain = mkdtempSync(join(tmpdir(), 'dsh-hooks-plain-'))
  try {
    writeFileSync(join(project, '.mise.toml'), '[tools]\nnode = "22"\n')

    const inProject = spawnSync('node', [sessionStart], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: project, source: 'startup' }),
      encoding: 'utf8',
    })
    assert.equal(inProject.status, 0)
    assert.match(inProject.stdout, /mise config/)

    const outside = spawnSync('node', [sessionStart], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: plain, source: 'startup' }),
      encoding: 'utf8',
    })
    assert.equal(outside.status, 0)
    assert.equal(outside.stdout, '')
  } finally {
    rmSync(project, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})
