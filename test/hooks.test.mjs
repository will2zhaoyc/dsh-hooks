import assert from 'node:assert/strict'
import test from 'node:test'

import { createOnceTracker, hookCommandsFor, hookConfigWarnings, hookLabel, matchMatcher, parseHookOutput, permissionDecision, runHook, validateHookConfig } from '../index.js'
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

test('drops duplicate command handlers while keeping first-seen order', () => {
  const duplicate = { type: 'command', command: 'node guard.mjs', timeout: 5 }
  const config = {
    hooks: {
      PreToolUse: [
        { matcher: '*', hooks: [duplicate, { type: 'command', command: 'node other.mjs' }] },
        { matcher: 'bash', hooks: [{ ...duplicate }] },
      ],
    },
  }
  assert.deepEqual(
    hookCommandsFor(config, 'PreToolUse', 'bash').map((hook) => hook.command),
    ['node guard.mjs', 'node other.mjs'],
  )
})

test('reports configuration warnings for malformed hook entries', () => {
  const hooks = {
    PreToolUse: [
      { matcher: '(', hooks: [] },
      { matcher: '*', hooks: [{ type: 'prompt', command: 'ignored' }, { type: 'command', command: '  ' }] },
    ],
    Stop: 'not-an-array',
  }
  const warnings = hookConfigWarnings({ hooks })
  assert.equal(warnings.length, 4)
  assert.match(warnings[0], /PreToolUse\[0\]\.matcher/)
  assert.match(warnings[1], /type "prompt" is not supported/)
  assert.match(warnings[2], /command must be a non-empty string/)
  assert.match(warnings[3], /hooks\.Stop must be an array/)
  assert.deepEqual(hookConfigWarnings({ hooks: {} }), [])
  const validation = validateHookConfig(hooks)
  assert.equal(validation.valid, false)
  assert.equal(validation.hints.length, warnings.length)
  assert.deepEqual(validateHookConfig({}), { valid: true, hints: [] })
})

test('once tracker remembers a hook per session with a bounded session map', () => {
  const tracker = createOnceTracker(2)
  assert.equal(tracker.mark('s1', 'PreToolUse\0h'), true)
  assert.equal(tracker.mark('s1', 'PreToolUse\0h'), false)
  assert.equal(tracker.mark('s2', 'PreToolUse\0h'), true)
  tracker.mark('s3', 'PreToolUse\0h')
  assert.equal(tracker.mark('s1', 'PreToolUse\0h'), true)
  assert.equal(tracker.mark('s2', 'PreToolUse\0h'), true)
  tracker.clear('s2')
  assert.equal(tracker.mark('s2', 'PreToolUse\0h'), true)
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
  assert.deepEqual(shell.calls[0].request.env, {
    DSH_HOOKS: '1',
    DSH_PROJECT_DIR: process.cwd(),
  })
  assert.equal(shell.calls[1].spec.workdir, process.cwd())
})

test('passes DSH hook context through the environment and long async timeouts', async () => {
  const shell = createTestShell()
  await runHook(
    { command: 'cat', async: true },
    { hook_event_name: 'PostToolUse', session_id: 'session-9' },
    process.cwd(),
    shell,
  )
  assert.equal(shell.calls[0].request.timeoutMs, 600_000)
  assert.deepEqual(shell.calls[0].request.env, {
    DSH_HOOKS: '1',
    DSH_HOOK_EVENT: 'PostToolUse',
    DSH_HOOK_SESSION_ID: 'session-9',
    DSH_PROJECT_DIR: process.cwd(),
  })
})

test('labels hook commands by script name', () => {
  assert.equal(hookLabel('node "$HOME/.dsh/hooks/toolchain-guard.mjs"'), 'toolchain-guard.mjs')
  assert.equal(hookLabel('/usr/local/bin/guard.sh --strict'), 'guard.sh')
  assert.equal(hookLabel('  '), 'hook')
  assert.ok(hookLabel('node -e "process.exit(0)"').length <= 48)
})
