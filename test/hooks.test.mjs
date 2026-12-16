import assert from 'node:assert/strict'
import test from 'node:test'

import { hookCommandsFor, hookLabel, matchMatcher, parseHookOutput, permissionDecision, runHook } from '../index.js'
import { createTestShell } from './shell.mjs'

test('matches Claude-Code-style matchers', () => {
  assert.equal(matchMatcher('*', 'bash'), true)
  assert.equal(matchMatcher('', 'bash'), true)
  assert.equal(matchMatcher('bash', 'bash'), true)
  assert.equal(matchMatcher('^bash$', 'bash'), true)
  assert.equal(matchMatcher('Bash', 'bash'), false)
  assert.equal(matchMatcher('(', 'bash'), false)
})

test('flattens matching command hooks', () => {
  const config = {
    hooks: {
      PreToolUse: [
        { matcher: 'bash', hooks: [{ type: 'command', command: 'first' }] },
        { matcher: 'read', hooks: [{ type: 'command', command: 'second' }] },
        { matcher: '*', hooks: [{ type: 'command', command: 'third' }, { type: 'prompt', command: 'ignored' }] },
      ],
    },
  }
  assert.deepEqual(
    hookCommandsFor(config, 'PreToolUse', 'bash').map((hook) => hook.command),
    ['first', 'third'],
  )
  assert.deepEqual(hookCommandsFor(config, 'PostToolUse', 'bash'), [])
})

test('parses hook JSON and permission decisions', () => {
  const output = parseHookOutput(
    '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}',
  )
  assert.deepEqual(permissionDecision(output), { decision: 'deny', reason: 'no' })
  assert.deepEqual(permissionDecision(parseHookOutput('{"decision":"block","reason":"stop"}')), {
    decision: 'block',
    reason: 'stop',
  })
  assert.equal(parseHookOutput('not json'), null)
  assert.equal(parseHookOutput(''), null)
})

test('runs a command hook with JSON stdin', async () => {
  const result = await runHook({ command: 'cat', timeout: 5 }, { hello: 'world' }, process.cwd(), createTestShell())
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.stdout), { hello: 'world' })
})

test('propagates a hook exit code and stderr', async () => {
  const result = await runHook(
    { command: 'echo blocked >&2; exit 2', timeout: 5 },
    {},
    process.cwd(),
    createTestShell(),
  )
  assert.equal(result.code, 2)
  assert.match(result.stderr, /blocked/)
})

test('kills a hook that exceeds its timeout', async () => {
  const started = Date.now()
  const result = await runHook({ command: 'sleep 2', timeoutMs: 100 }, {}, process.cwd(), createTestShell())
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - started < 1500)
})

test('routes hook commands through the injected shell service', async () => {
  const shell = createTestShell()
  const result = await runHook({ command: 'cat', timeout: 5 }, { hello: 'shell' }, process.cwd(), shell)
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.stdout), { hello: 'shell' })
  assert.deepEqual(shell.calls.map((call) => call.type), ['resolve', 'execute'])
  assert.equal(shell.calls[0].request.command, 'cat')
  assert.equal(shell.calls[0].request.onExpiry, 'kill')
  assert.deepEqual(shell.calls[0].request.env, { DSH_HOOKS: '1' })
  assert.equal(shell.calls[1].spec.workdir, process.cwd())
})

test('labels hook commands by script name', () => {
  assert.equal(hookLabel('node "$HOME/.dsh/hooks/toolchain-guard.mjs"'), 'toolchain-guard.mjs')
  assert.equal(hookLabel('/usr/local/bin/guard.sh --strict'), 'guard.sh')
  assert.equal(hookLabel('  '), 'hook')
  assert.ok(hookLabel('node -e "process.exit(0)"').length <= 48)
})
