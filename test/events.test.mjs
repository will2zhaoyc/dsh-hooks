import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, Config, createHookEventLog } from '../index.js'
import { createTestShell } from './shell.mjs'

const DENY = 'process.stderr.write("DENY_REASON\\n"); process.exit(2)'
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

function writeScript(dir, name, body) {
  const file = join(dir, name)
  writeFileSync(file, body)
  return `node "${file}"`
}

function decisionScript(decision) {
  return `import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: input.hook_event_name,
    permissionDecision: ${JSON.stringify(decision)},
    permissionDecisionReason: 'POLICY',
  },
}))`
}

function contextScript(text) {
  return `import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: ${JSON.stringify(text)} },
}))`
}

function logScript() {
  return `import { appendFileSync, readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
appendFileSync(process.env.DSH_HOOKS_TEST_LOG, JSON.stringify({
  ...input,
  __env: {
    DSH_HOOK_EVENT: process.env.DSH_HOOK_EVENT,
    DSH_PROJECT_DIR: process.env.DSH_PROJECT_DIR,
  },
}) + '\\n')`
}

function exit1Script(json) {
  return `process.stdout.write(${JSON.stringify(JSON.stringify(json))}); process.exit(1)`
}

function stopScript() {
  return `import { appendFileSync, readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
appendFileSync(process.env.DSH_HOOKS_TEST_LOG, JSON.stringify(input) + '\\n')
if (input.stop_hook_active) process.exit(0)
process.stderr.write('KEEP_GOING\\n')
process.exit(2)`
}

function permissionScript(behavior, message) {
  return `import { appendFileSync, readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
if (process.env.DSH_HOOKS_TEST_LOG) appendFileSync(process.env.DSH_HOOKS_TEST_LOG, JSON.stringify(input) + '\\n')
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: ${JSON.stringify(behavior)}, message: ${JSON.stringify(message)} },
  },
}))`
}

function plainScript(text) {
  return `process.stdout.write(${JSON.stringify(`${text}\n`)})`
}

function createHarness(configOrFactory, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hooks-events-'))
  const config = typeof configOrFactory === 'function' ? configOrFactory(dir) : configOrFactory
  const validatedConfig = Config(config ?? {})
  const shell = createTestShell()

  const handlers = new Map()
  const handlerOptions = new Map()
  const effects = []
  const routes = new Map()
  let promptSection
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      effects.push(cleanup)
      return cleanup
    },
    on(name, fn, options) {
      handlers.set(name, fn)
      handlerOptions.set(name, options)
      return () => handlers.delete(name)
    },
    shell,
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    inject(deps, callback) {
      if (Array.isArray(deps) && deps.includes('connection')) return callback(ctx)
      return undefined
    },
    systemPrompt: {
      section(section) {
        promptSection = section
        return () => {
          promptSection = undefined
        }
      },
    },
    get(name) {
      if (name === 'agents') return options.agents
      if (name === 'profileContext') return options.profileContext
      return undefined
    },
  }

  apply(ctx, validatedConfig)
  let disposed = false

  return {
    dir,
    config: validatedConfig,
    handlers,
    handlerOptions,
    shell,
    promptSection: () => promptSection,
    route: (path) => routes.get(path),
    invoke(name, ...args) {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`missing handler: ${name}`)
      return handler(...args)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const cleanup of effects.reverse()) {
        if (typeof cleanup === 'function') cleanup()
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function makeAgent(cwd, id = 'session-1') {
  const injected = []
  const steered = []
  return {
    agent: {
      session: { id, header: { cwd } },
      inject: (message) => injected.push(message),
      steer: (message) => steered.push(message),
    },
    injected,
    steered,
  }
}

function makeExec(name, args, agent, callId = 'call-1') {
  return { name, arguments: args, agent, callId }
}

function readLog(file) {
  try {
    return readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for hook output')
}

async function readSessionEvents(h, sessionId, limit) {
  const route = h.route('/api/dsh-hooks/session')
  assert.ok(route, 'session events route is registered')
  const url = new URL('http://dsh.test/api/dsh-hooks/session')
  url.searchParams.set('sessionId', sessionId)
  if (limit !== undefined) url.searchParams.set('limit', String(limit))
  const response = await route.fetch(new Request(url))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return { status: response.status, body: await response.json() }
}

async function waitForSessionEvents(h, sessionId, predicate, timeoutMs = 3000) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    last = await readSessionEvents(h, sessionId)
    if (predicate(last.body)) return last
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for session events: ${JSON.stringify(last?.body)}`)
}

test('PreToolUse denies on exit 2', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  const result = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(result.kind, 'deny')
  assert.match(result.reason, /DENY_REASON/)
  assert.equal(result.info.code, 'HOOK_DENIED')
})

test('PreToolUse reads permissionDecision deny', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny-json.mjs', decisionScript('deny')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  const denied = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(denied.kind, 'deny')
  assert.equal(denied.reason, 'POLICY')
})

test('PreToolUse reads permissionDecision ask', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'ask-json.mjs', decisionScript('ask')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const asked = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(asked.kind, 'ask')
  assert.equal(asked.reason, 'POLICY')
})

test('PreToolUse matcher and non-blocking errors fail open', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'read',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'exit1.mjs', 'process.exit(1)') }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  const result = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(result.kind, 'allow')
})

test('JSON stdout from a non-zero exit is ignored for decision hooks', async (t) => {
  const pre = createHarness((dir) => ({
    hooks: {
      PreToolUse: [{
        matcher: 'bash',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'NOPE',
            },
          })),
        }],
      }],
    },
  }))
  t.after(() => pre.dispose())
  const preResult = await pre.invoke(
    'tools/pre-execute',
    makeExec('bash', {}, makeAgent(pre.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(preResult.kind, 'allow')

  const post = createHarness((dir) => ({
    hooks: {
      PostToolUse: [{
        matcher: 'bash',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({ decision: 'block', reason: 'NOPE' })),
        }],
      }],
    },
  }))
  t.after(() => post.dispose())
  const postResult = await post.invoke(
    'tools/post-execute',
    makeExec('bash', {}, makeAgent(post.dir).agent),
    { isError: false, content: [], value: null },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(postResult.kind, 'accept')

  const permission = createHarness((dir) => ({
    hooks: {
      PermissionRequest: [{
        matcher: 'bash',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({
            hookSpecificOutput: {
              hookEventName: 'PermissionRequest',
              decision: { behavior: 'allow', message: 'NOPE' },
            },
          })),
        }],
      }],
    },
  }))
  t.after(() => permission.dispose())
  let permissionNext = false
  const outcome = await permission.invoke(
    'approval/request',
    { agent: makeAgent(permission.dir).agent, toolName: 'bash' },
    async () => {
      permissionNext = true
      return 'unavailable'
    },
  )
  assert.equal(outcome, 'unavailable')
  assert.equal(permissionNext, true)

  const prompt = createHarness((dir) => ({
    hooks: {
      UserPromptSubmit: [{
        matcher: '*',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({ decision: 'block', reason: 'NOPE' })),
        }],
      }],
    },
  }))
  t.after(() => prompt.dispose())
  const userMessage = {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text: 'hello' }],
    source: { kind: 'user' },
  }
  const entered = await prompt.invoke(
    'agent/pre-step',
    { agent: makeAgent(prompt.dir).agent, messages: [userMessage], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [userMessage] }),
  )
  assert.equal(entered.kind, 'enter')

  const start = createHarness((dir) => ({
    hooks: {
      SessionStart: [{
        matcher: '*',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({
            hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'NOPE' },
          })),
        }],
      }],
    },
  }))
  t.after(() => start.dispose())
  const startAgent = makeAgent(start.dir)
  await start.invoke('agent/created', { agent: startAgent.agent, source: 'startup' })
  assert.equal(startAgent.injected.length, 0)

  const stop = createHarness((dir) => ({
    hooks: {
      Stop: [{
        matcher: '*',
        hooks: [{
          type: 'command',
          command: writeScript(dir, 'exit1.mjs', exit1Script({ decision: 'block', reason: 'NOPE' })),
        }],
      }],
    },
  }))
  t.after(() => stop.dispose())
  const stopAgent = makeAgent(stop.dir)
  await stop.invoke('agent/turn-stopping', { agent: stopAgent.agent, turn: 1 })
  assert.equal(stopAgent.steered.length, 0)
})

test('PreToolUse timeout fails open', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [
            {
              type: 'command',
              command: writeScript(dir, 'slow.mjs', 'setTimeout(() => process.exit(0), 3000)'),
              timeoutMs: 100,
            },
          ],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  const started = Date.now()
  const result = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(result.kind, 'allow')
  assert.ok(Date.now() - started < 1500)
})

test('PostToolUse blocks and attaches context', async (t) => {
  const blockHarness = createHarness((dir) => ({
    hooks: {
      PostToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => blockHarness.dispose())

  const { agent } = makeAgent(blockHarness.dir)
  const blocked = await blockHarness.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, agent),
    { isError: false, content: [{ type: 'text', text: 'ok' }], value: { ok: true } },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(blocked.kind, 'block')
  assert.match(blocked.feedback[0].text, /DENY_REASON/)

  const contextHarness = createHarness((dir) => ({
    hooks: {
      PostToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'ctx.mjs', contextScript('POST_CTX')) }],
        },
      ],
    },
  }))
  t.after(() => contextHarness.dispose())

  const accepted = await contextHarness.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(contextHarness.dir).agent),
    { isError: false, content: [], value: null },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(accepted.kind, 'accept')
  assert.equal(accepted.additionalContexts[0].content[0].text, 'POST_CTX')
})

test('UserPromptSubmit appends context', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      UserPromptSubmit: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'ctx.mjs', contextScript('PROMPT_CTX')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  const userMessage = {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text: 'hello' }],
    source: { kind: 'user' },
  }
  const entered = await h.invoke(
    'agent/pre-step',
    { agent, messages: [userMessage], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [userMessage] }),
  )
  assert.equal(entered.kind, 'enter')
  assert.equal(entered.messages.length, 2)
  assert.equal(entered.messages[1].content[0].text, 'PROMPT_CTX')
  assert.equal(entered.messages[1].source.dshHooks, true)
})

test('UserPromptSubmit can reject', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      UserPromptSubmit: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const userMessage = {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text: 'hello' }],
    source: { kind: 'user' },
  }
  const rejected = await h.invoke(
    'agent/pre-step',
    { agent: makeAgent(h.dir).agent, messages: [userMessage], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [userMessage] }),
  )
  assert.equal(rejected.kind, 'reject')
})

test('UserPromptSubmit ignores hook-injected messages', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      UserPromptSubmit: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const injected = {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text: 'injected' }],
    source: { kind: 'user', dshHooks: true },
  }
  const result = await h.invoke(
    'agent/pre-step',
    { agent: makeAgent(h.dir).agent, messages: [injected], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [injected] }),
  )
  assert.equal(result.kind, 'enter')
})

test('SessionStart injects context', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      SessionStart: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'ctx.mjs', contextScript('START_CTX')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, injected } = makeAgent(h.dir)
  await h.invoke('agent/created', { agent, source: 'startup' })
  assert.equal(injected.length, 1)
  assert.equal(injected[0].content[0].text, 'START_CTX')
})

test('SessionStart tolerates a blocking hook', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      SessionStart: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, injected } = makeAgent(h.dir)
  await h.invoke('agent/created', { agent, source: 'startup' })
  assert.equal(injected.length, 0)
})

test('Stop steers once, then honors stop_hook_active', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-stop-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => ({
    hooks: {
      Stop: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'stop.mjs', stopScript()) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, steered } = makeAgent(h.dir)
  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(steered.length, 1)
  assert.match(steered[0].content[0].text, /KEEP_GOING/)

  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(steered.length, 1)

  const entries = readLog(log)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].stop_hook_active, false)
  assert.equal(entries[1].stop_hook_active, true)
})

test('Stop loop guard allows the second block', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-loop-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => ({
    hooks: {
      Stop: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'always-stop.mjs', logScript() + '\nprocess.stderr.write("ALWAYS\\n")\nprocess.exit(2)') }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, steered } = makeAgent(h.dir)
  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(steered.length, 1)
  assert.equal(readLog(log).length, 2)
})

test('agent disposal clears Stop state', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      Stop: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, steered } = makeAgent(h.dir)
  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(steered.length, 1)

  await h.invoke('agent/disposed', { agent })
  await h.invoke('agent/turn-stopping', { agent, turn: 1 })
  assert.equal(steered.length, 2)
})

test('SubagentStop, PreCompact, SessionEnd, and Notification are observed', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-observe-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => {
    const command = writeScript(dir, 'log.mjs', logScript())
    const entry = { matcher: '*', hooks: [{ type: 'command', command }] }
    return {
      hooks: {
        SubagentStop: [entry],
        PreCompact: [entry],
        SessionEnd: [entry],
        Notification: [entry],
      },
    }
  })
  t.after(() => h.dispose())

  const { agent } = makeAgent(h.dir)
  await h.invoke('subagent/end', {
    id: 'child-1',
    parentSessionId: 'parent-1',
    runId: 'run-1',
    provider: 'spawn',
    local: true,
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: 'done' }],
  })
  await h.invoke('session/event', { id: 'session-1', header: { cwd: h.dir } }, {
    type: 'compaction/start',
    data: { compactionId: 'compact-1', sourceCommandId: 'cmd-1' },
  })
  await h.invoke('session/disposed', { id: 'session-1', header: { cwd: h.dir } })
  await h.invoke('agent/error', { agent, turn: 1, step: 1, error: new Error('boom') })

  await waitFor(() => readLog(log).length >= 4)
  const byEvent = Object.fromEntries(readLog(log).map((entry) => [entry.hook_event_name, entry]))
  assert.equal(byEvent.SubagentStop.session_id, 'child-1')
  assert.equal(byEvent.PreCompact.trigger, 'manual')
  assert.equal(byEvent.PreCompact.compaction_id, 'compact-1')
  assert.equal(byEvent.SessionEnd.session_id, 'session-1')
  assert.equal(byEvent.Notification.message, 'boom')
})

test('env is installed and restored, and enabled:false disables extensions', async (t) => {
  const previous = process.env.DSH_HOOKS_TEST_ENV
  delete process.env.DSH_HOOKS_TEST_ENV
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOOKS_TEST_ENV
    else process.env.DSH_HOOKS_TEST_ENV = previous
  })

  const h = createHarness({
    env: { DSH_HOOKS_TEST_ENV: 'v1' },
    systemPrompt: 'unused',
  })
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, 'v1')
  assert.equal(h.promptSection().order, 995)
  h.dispose()
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, undefined)

  const disabled = createHarness({
    enabled: false,
    env: { DSH_HOOKS_TEST_ENV: 'v2' },
    systemPrompt: 'unused',
  })
  t.after(() => disabled.dispose())
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, undefined)
  assert.equal(disabled.promptSection().text(), '')
})

test('systemPrompt from Config is exposed with the configured order', async (t) => {
  const h = createHarness({ systemPrompt: 'POLICY_V1', systemPromptOrder: 1000 })
  t.after(() => h.dispose())

  assert.equal(h.promptSection().order, 1000)
  assert.equal(h.promptSection().text(), 'POLICY_V1')
})

test('volatile enabled updates env and systemPrompt without reapplying', async (t) => {
  const previous = process.env.DSH_HOOKS_TEST_ENV
  delete process.env.DSH_HOOKS_TEST_ENV
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOOKS_TEST_ENV
    else process.env.DSH_HOOKS_TEST_ENV = previous
  })

  const h = createHarness({
    enabled: false,
    env: { DSH_HOOKS_TEST_ENV: 'v3' },
    systemPrompt: 'POLICY_LIVE',
  })
  t.after(() => h.dispose())
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, undefined)
  assert.equal(h.promptSection().text(), '')

  h.config.enabled[VOLATILE_WRITE](true)
  await h.invoke('loader/volatile-update', [['enabled']])
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, 'v3')
  assert.equal(h.promptSection().text(), 'POLICY_LIVE')

  h.config.enabled[VOLATILE_WRITE](false)
  await h.invoke('loader/volatile-update', [['enabled']])
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, undefined)
  assert.equal(h.promptSection().text(), '')

  h.config.enabled[VOLATILE_WRITE](true)
  await h.invoke('loader/volatile-update', [['enabled']])
  assert.equal(process.env.DSH_HOOKS_TEST_ENV, 'v3')
  assert.equal(h.promptSection().text(), 'POLICY_LIVE')
})

test('payloads and audit use profileContext rather than shell-only env', async (t) => {
  const previous = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'wrong-host-env'
  const log = join(tmpdir(), `dsh-hooks-profile-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = previous
    delete process.env.DSH_HOOKS_TEST_LOG
    rmSync(log, { force: true })
  })

  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'profile.mjs', logScript()) }],
      }],
    },
    audit: { enabled: true, path: join(dir, 'audit') },
  }), { profileContext: { name: 'desktop' } })
  t.after(() => h.dispose())

  await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'printf x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  await waitFor(() => readLog(log).length >= 1)
  assert.equal(readLog(log)[0].dsh_profile, 'desktop')

  const route = h.route('/api/dsh-hooks/audit')
  const url = new URL('http://dsh.test/api/dsh-hooks/audit')
  url.searchParams.set('sessionId', 'session-1')
  const deadline = Date.now() + 2000
  let body
  while (Date.now() < deadline) {
    const response = await route.fetch(new Request(url))
    body = await response.json()
    if (body.entries.length > 0) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(body.entries.length, 1)
  assert.equal(body.entries[0].profile, 'desktop')
})

test('hook event log keeps bounded newest-first snapshots', () => {
  const log = createHookEventLog({ maxEvents: 2 })
  for (let i = 1; i <= 3; i += 1) {
    log.record('s1', {
      at: i,
      event: 'PreToolUse',
      outcome: i === 3 ? 'blocked' : 'allowed',
      durationMs: i,
      runs: [{ hook: 'guard.mjs', outcome: 'allowed', durationMs: 1 }],
    })
  }
  const snapshot = log.snapshot('s1', 50)
  assert.equal(snapshot.total, 3)
  assert.equal(snapshot.retained, 2)
  assert.equal(snapshot.revision, 3)
  assert.deepEqual(snapshot.events.map((event) => event.id), [3, 2])
  assert.equal(snapshot.counts.blocked, 1)
  assert.equal(snapshot.counts.allowed, 1)
  assert.equal(snapshot.events[0].runs[0].hook, 'guard.mjs')
  assert.equal(log.snapshot('s1', 1).events.length, 1)
  assert.equal(log.snapshot('s1', 1).events[0].id, 3)
  assert.equal(log.snapshot('missing').total, 0)
  assert.equal(log.record('', { event: 'PreToolUse' }), undefined)

  const lru = createHookEventLog({ maxSessions: 2 })
  lru.record('a', { event: 'PreToolUse' })
  lru.record('b', { event: 'PreToolUse' })
  lru.snapshot('a')
  lru.record('c', { event: 'PreToolUse' })
  assert.equal(lru.snapshot('a').total, 1)
  assert.equal(lru.snapshot('b').total, 0)
})

test('session events route validates sessionId and isolates sessions', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const route = h.route('/api/dsh-hooks/session')
  assert.equal(route.methods[0], 'GET')
  const bad = await route.fetch(new Request('http://dsh.test/api/dsh-hooks/session'))
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).ok, false)

  const { agent } = makeAgent(h.dir)
  await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, agent),
    async () => ({ kind: 'allow' }),
  )

  const own = await readSessionEvents(h, 'session-1')
  assert.equal(own.status, 200)
  assert.equal(own.body.ok, true)
  assert.equal(own.body.revision, 1)
  assert.equal(own.body.total, 1)
  assert.equal(own.body.counts.blocked, 1)
  assert.equal(own.body.events[0].event, 'PreToolUse')
  assert.equal(own.body.events[0].subject, 'bash')
  assert.equal(own.body.events[0].outcome, 'blocked')
  assert.match(own.body.events[0].reason, /DENY_REASON/)
  assert.equal(own.body.events[0].runs[0].hook, 'deny.mjs')
  assert.equal(own.body.events[0].runs[0].outcome, 'blocked')
  assert.equal(own.body.events[0].runs[0].code, 2)
  assert.ok(own.body.events[0].durationMs >= 0)
  assert.equal(typeof own.body.events[0].at, 'number')

  const other = await readSessionEvents(h, 'other-session')
  assert.equal(other.body.total, 0)
  assert.deepEqual(other.body.events, [])
})

test('SessionStart context and SubagentStop observer become session events', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      SessionStart: [
        {
          matcher: '*',
          hooks: [{ type: 'command', command: writeScript(dir, 'ctx.mjs', contextScript('START_CTX')) }],
        },
      ],
      SubagentStop: [
        { matcher: '*', hooks: [{ type: 'command', command: 'true' }] },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, injected } = makeAgent(h.dir)
  await h.invoke('agent/created', { agent, source: 'startup' })
  assert.equal(injected.length, 1)

  const start = await readSessionEvents(h, 'session-1')
  assert.equal(start.body.total, 1)
  assert.equal(start.body.events[0].event, 'SessionStart')
  assert.equal(start.body.events[0].subject, 'startup')
  assert.equal(start.body.events[0].outcome, 'context')
  assert.equal(start.body.events[0].runs[0].outcome, 'context')
  assert.equal(start.body.events[0].runs[0].reason, 'START_CTX')

  await h.invoke('subagent/end', {
    id: 'child-1',
    parentSessionId: 'session-1',
    runId: 'run-1',
    provider: 'spawn',
    local: true,
    stopReason: 'end_turn',
  })
  const child = await waitForSessionEvents(h, 'child-1', (body) => body.total === 1)
  assert.equal(child.body.events[0].event, 'SubagentStop')
  assert.equal(child.body.events[0].subject, 'end_turn')
  assert.equal(child.body.events[0].outcome, 'observed')
  assert.equal(child.body.events[0].runs[0].hook, 'true')
  assert.equal(child.body.events[0].runs[0].outcome, 'observed')
})

test('Config schema provides native defaults', () => {
  const config = Config({})
  assert.equal(config.enabled.get(), true)
  assert.deepEqual(config.hooks.get(), {})
  assert.deepEqual(config.env, {})
  assert.equal(config.systemPrompt.get(), '')
  assert.equal(config.systemPromptOrder, 995)
  assert.deepEqual(config.idleNotification, { enabled: false, delaySeconds: 60 })
  assert.equal(config.audit.enabled, false)
  assert.equal(config.audit.path, '')
  assert.equal(config.audit.retentionDays, 30)
  assert.equal(config.audit.maxFileBytes, 10 * 1024 * 1024)
  assert.equal(config.audit.maxTotalBytes, 100 * 1024 * 1024)
  assert.equal(config.audit.includeReason, true)
})

test('Config schema rejects malformed hook maps', () => {
  assert.throws(() => Config({ hooks: { PreToolUse: 'not-an-array' } }))
})

test('matching hooks run in parallel', async (t) => {
  const h = createHarness({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [
            { type: 'command', command: 'sleep 0.3; true' },
            { type: 'command', command: 'sleep 0.3; exit 0' },
          ],
        },
      ],
    },
  })
  t.after(() => h.dispose())

  const started = Date.now()
  const result = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  const elapsed = Date.now() - started
  assert.equal(result.kind, 'allow')
  assert.ok(elapsed < 520, `expected parallel execution, took ${elapsed}ms`)
  const events = await readSessionEvents(h, 'session-1')
  assert.equal(events.body.events[0].runs.length, 2)
})

test('PreToolUse precedence is deny over ask over allow', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [
            { type: 'command', command: writeScript(dir, 'ask.mjs', decisionScript('ask')) },
            { type: 'command', command: writeScript(dir, 'deny.mjs', DENY) },
            { type: 'command', command: 'true' },
          ],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const denied = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /DENY_REASON/)

  const events = await readSessionEvents(h, 'session-1')
  assert.equal(events.body.events[0].outcome, 'blocked')
  assert.deepEqual(events.body.events[0].runs.map((run) => run.outcome), ['asked', 'blocked', 'allowed'])
})

test('once hooks run once per session and again for another session', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY), once: true }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const first = makeAgent(h.dir, 'session-1')
  const second = makeAgent(h.dir, 'session-2')
  const next = async () => ({ kind: 'allow' })

  const denied = await h.invoke('tools/pre-execute', makeExec('bash', { command: 'x' }, first.agent), next)
  assert.equal(denied.kind, 'deny')

  const skipped = await h.invoke('tools/pre-execute', makeExec('bash', { command: 'x' }, first.agent), next)
  assert.equal(skipped.kind, 'allow')
  assert.equal((await readSessionEvents(h, 'session-1')).body.total, 1)

  const deniedAgain = await h.invoke('tools/pre-execute', makeExec('bash', { command: 'x' }, second.agent), next)
  assert.equal(deniedAgain.kind, 'deny')
})

test('onFailure:block turns timeouts, bad exits, and invalid JSON into denials', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'slow',
          hooks: [{
            type: 'command',
            command: writeScript(dir, 'slow.mjs', 'setTimeout(() => process.exit(0), 3000)'),
            timeoutMs: 100,
            onFailure: 'block',
          }],
        },
        {
          matcher: 'exit',
          hooks: [{ type: 'command', command: 'echo EXIT_FAILURE >&2; exit 1', onFailure: 'block' }],
        },
        {
          matcher: 'badjson',
          hooks: [{ type: 'command', command: 'printf "{oops"; exit 0', onFailure: 'block' }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const next = async () => ({ kind: 'allow' })
  const agent = makeAgent(h.dir).agent
  const slow = await h.invoke('tools/pre-execute', makeExec('slow', {}, agent), next)
  assert.equal(slow.kind, 'deny')
  assert.match(slow.reason, /timed out/)

  const failed = await h.invoke('tools/pre-execute', makeExec('exit', {}, agent), next)
  assert.equal(failed.kind, 'deny')
  assert.match(failed.reason, /EXIT_FAILURE/)

  const invalid = await h.invoke('tools/pre-execute', makeExec('badjson', {}, agent), next)
  assert.equal(invalid.kind, 'deny')
  assert.match(invalid.reason, /invalid JSON/)
})

test('async hooks do not block and are recorded when they finish', async (t) => {
  const h = createHarness({
    hooks: {
      PreToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: 'sleep 0.25; exit 0', async: true }],
        },
      ],
    },
  })
  t.after(() => h.dispose())

  const started = Date.now()
  const result = await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  assert.equal(result.kind, 'allow')
  assert.ok(Date.now() - started < 220, 'async hook should not delay the action')

  const logged = await waitForSessionEvents(h, 'session-1', (body) => body.total === 1)
  assert.equal(logged.body.events[0].event, 'PreToolUse')
  assert.equal(logged.body.events[0].outcome, 'observed')
  assert.equal(logged.body.events[0].runs[0].outcome, 'observed')
})

test('plain-text stdout adds context for SessionStart and UserPromptSubmit', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      SessionStart: [
        { matcher: '*', hooks: [{ type: 'command', command: writeScript(dir, 'plain-start.mjs', plainScript('PLAIN_START')) }] },
      ],
      UserPromptSubmit: [
        { matcher: '*', hooks: [{ type: 'command', command: writeScript(dir, 'plain-prompt.mjs', plainScript('PLAIN_PROMPT')) }] },
      ],
    },
  }))
  t.after(() => h.dispose())

  const { agent, injected } = makeAgent(h.dir)
  await h.invoke('agent/created', { agent, source: 'startup' })
  assert.equal(injected.length, 1)
  assert.equal(injected[0].content[0].text, 'PLAIN_START')

  const userMessage = {
    id: 'u1',
    role: 'user',
    content: [{ type: 'text', text: 'hello' }],
    source: { kind: 'user' },
  }
  const entered = await h.invoke(
    'agent/pre-step',
    { agent, messages: [userMessage], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [userMessage] }),
  )
  assert.equal(entered.kind, 'enter')
  assert.equal(entered.messages.length, 2)
  assert.equal(entered.messages[1].content[0].text, 'PLAIN_PROMPT')
})

test('PostToolUseFailure runs for failed calls and PostToolUse for successful calls', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-post-failure-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => {
    const command = writeScript(dir, 'log.mjs', logScript())
    return {
      hooks: {
        PostToolUse: [{ matcher: 'bash', hooks: [{ type: 'command', command }] }],
        PostToolUseFailure: [{ matcher: 'bash', hooks: [{ type: 'command', command }] }],
      },
    }
  })
  t.after(() => h.dispose())

  const agent = makeAgent(h.dir).agent
  const failed = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'false' }, agent),
    { isError: true, error: { message: 'BOOM' }, content: [{ type: 'text', text: 'BOOM' }] },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(failed.kind, 'accept')

  const succeeded = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'true' }, agent),
    { isError: false, content: [{ type: 'text', text: 'ok' }], value: { ok: true } },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(succeeded.kind, 'accept')

  const entries = readLog(log)
  assert.deepEqual(entries.map((entry) => entry.hook_event_name), ['PostToolUseFailure', 'PostToolUse'])
  assert.equal(entries[0].error, 'BOOM')
  assert.equal(entries[0].is_interrupt, false)
  assert.equal(entries[0].tool_input.command, 'false')
  assert.equal(entries[1].tool_response.isError, false)

  const events = await readSessionEvents(h, 'session-1')
  assert.deepEqual(events.body.events.map((event) => event.event), ['PostToolUse', 'PostToolUseFailure'])
})

test('PostToolUse falls back to PostToolUse hooks when only those are configured', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-post-fallback-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => ({
    hooks: {
      PostToolUse: [
        { matcher: 'bash', hooks: [{ type: 'command', command: writeScript(dir, 'log.mjs', logScript()) }] },
      ],
    },
  }))
  t.after(() => h.dispose())

  await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'false' }, makeAgent(h.dir).agent),
    { isError: true, error: { message: 'BOOM' }, content: [] },
    async () => ({ kind: 'accept' }),
  )

  const entries = readLog(log)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].hook_event_name, 'PostToolUse')
  assert.equal(entries[0].tool_response.isError, true)
})

test('PostToolUse context merges with the downstream decision', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PostToolUse: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'ctx.mjs', contextScript('POST_CTX')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  const downstream = {
    id: 'downstream',
    role: 'user',
    content: [{ type: 'text', text: 'DOWNSTREAM' }],
    source: { kind: 'user' },
  }
  let nextCalled = false
  const decision = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    { isError: false, content: [], value: { ok: true } },
    async () => {
      nextCalled = true
      return { kind: 'accept', value: { ok: true }, additionalContexts: [downstream] }
    },
  )
  assert.equal(nextCalled, true)
  assert.equal(decision.kind, 'accept')
  assert.deepEqual(decision.value, { ok: true })
  assert.deepEqual(decision.additionalContexts.map((message) => message.content[0].text), ['DOWNSTREAM', 'POST_CTX'])
  assert.equal(decision.additionalContexts[1].source.summary, 'POST_CTX')
})

test('PermissionRequest hook can allow with cached tool input before the UI answerer', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-permission-allow-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness((dir) => ({
    hooks: {
      PermissionRequest: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'permission.mjs', permissionScript('allow', 'OK_BY_HOOK')) }],
        },
      ],
    },
  }))
  t.after(() => h.dispose())

  assert.deepEqual(h.handlerOptions.get('approval/request'), { prepend: true })

  const { agent } = makeAgent(h.dir)
  await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'echo hi' }, agent, 'call-7'),
    async () => ({ kind: 'ask' }),
  )

  let nextCalled = false
  const outcome = await h.invoke(
    'approval/request',
    { agent, toolName: 'bash', callId: 'call-7', reason: 'NEEDS_APPROVAL' },
    async () => {
      nextCalled = true
      return 'unavailable'
    },
  )
  assert.equal(outcome, 'allowed-once')
  assert.equal(nextCalled, false)

  const entries = readLog(log)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].hook_event_name, 'PermissionRequest')
  assert.equal(entries[0].tool_input.command, 'echo hi')
  assert.equal(entries[0].tool_use_id, 'call-7')
  assert.equal(entries[0].reason, 'NEEDS_APPROVAL')

  const events = await readSessionEvents(h, 'session-1')
  const permission = events.body.events.find((event) => event.event === 'PermissionRequest')
  assert.equal(permission.outcome, 'allowed')
  assert.equal(permission.subject, 'bash')
})

test('PermissionRequest hook can deny, and non-decisions delegate to the UI answerer', async (t) => {
  const denied = createHarness((dir) => ({
    hooks: {
      PermissionRequest: [
        {
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'deny-permission.mjs', permissionScript('deny', 'NO_PERM')) }],
        },
      ],
    },
  }))
  t.after(() => denied.dispose())

  const agent = makeAgent(denied.dir).agent
  let nextCalled = false
  const rejected = await denied.invoke(
    'approval/request',
    { agent, toolName: 'bash', callId: 'missing' },
    async () => {
      nextCalled = true
      return 'unavailable'
    },
  )
  assert.equal(rejected, 'rejected')
  assert.equal(nextCalled, false)

  const delegated = createHarness((dir) => ({
    hooks: {
      PermissionRequest: [
        { matcher: 'bash', hooks: [{ type: 'command', command: writeScript(dir, 'exit2.mjs', 'echo NOPE >&2; exit 2') }] },
      ],
    },
  }))
  t.after(() => delegated.dispose())

  let delegatedNext = false
  const outcome = await delegated.invoke(
    'approval/request',
    { agent: makeAgent(delegated.dir).agent, toolName: 'bash' },
    async () => {
      delegatedNext = true
      return 'unavailable'
    },
  )
  assert.equal(outcome, 'unavailable')
  assert.equal(delegatedNext, true)
})

test('SubagentStart is observed with child identity and provider', async (t) => {
  const childCwd = mkdtempSync(join(tmpdir(), 'dsh-hooks-subagent-cwd-'))
  t.after(() => rmSync(childCwd, { recursive: true, force: true }))
  const log = join(tmpdir(), `dsh-hooks-subagent-start-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    try {
      rmSync(log, { force: true })
    } catch {
      // ignore cleanup failure
    }
  })

  const h = createHarness(
    (dir) => ({
      hooks: {
        SubagentStart: [
          { matcher: 'worker', hooks: [{ type: 'command', command: writeScript(dir, 'log.mjs', logScript()) }] },
        ],
      },
    }),
    {
      agents: {
        get: (id) => id === 'child-2' ? { session: { header: { cwd: childCwd } } } : undefined,
      },
    },
  )
  t.after(() => h.dispose())

  await h.invoke('subagent/start', {
    id: 'child-2',
    parentSessionId: 'parent-2',
    runId: 'run-2',
    provider: 'worker',
    local: true,
  })

  await waitFor(() => readLog(log).length === 1)
  const entry = readLog(log)[0]
  assert.equal(entry.hook_event_name, 'SubagentStart')
  assert.equal(entry.session_id, 'child-2')
  assert.equal(entry.agent_id, 'child-2')
  assert.equal(entry.parent_session_id, 'parent-2')
  assert.equal(entry.agent_type, 'worker')
  assert.equal(entry.run_id, 'run-2')
  assert.equal(entry.cwd, childCwd)
  assert.equal(entry.__env.DSH_PROJECT_DIR, childCwd)

  const events = await waitForSessionEvents(h, 'child-2', (body) => body.total === 1)
  assert.equal(events.body.events[0].event, 'SubagentStart')
  assert.equal(events.body.events[0].subject, 'worker')
  assert.equal(events.body.events[0].outcome, 'observed')
})


function contentScript(content, eventName = 'PostToolUse') {
  return `import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: input.hook_event_name, content: ${JSON.stringify(content)} },
}))`
}

test('form-only validate route is not registered', async (t) => {
  const h = createHarness({})
  t.after(() => h.dispose())

  assert.equal(h.route('/api/dsh-hooks/validate'), undefined)
  assert.ok(h.route('/api/dsh-hooks/session'))
  assert.ok(h.route('/api/dsh-hooks/session/stream'))
  assert.ok(h.route('/api/dsh-hooks/audit'))
})

test('PostToolUse replaces output content and keeps context precedence', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PostToolUse: [
        { matcher: 'bash', hooks: [{ type: 'command', command: writeScript(dir, 'replace.mjs', contentScript('REPLACED_TEXT')) }] },
      ],
    },
  }))
  t.after(() => h.dispose())

  const downstreamContext = { role: 'user', content: [{ type: 'text', text: 'DOWNSTREAM' }] }
  const replaced = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    { isError: false, content: [{ type: 'text', text: 'ORIGINAL' }], value: { ok: true } },
    async () => ({
      kind: 'accept',
      content: [{ type: 'text', text: 'DOWNSTREAM_CONTENT' }],
      value: { downstream: true },
      additionalContexts: [downstreamContext],
    }),
  )
  assert.equal(replaced.kind, 'accept')
  assert.deepEqual(replaced.content, [{ type: 'text', text: 'REPLACED_TEXT' }])
  assert.equal('value' in replaced, false)
  assert.equal(replaced.additionalContexts.length, 1)
  assert.equal(replaced.additionalContexts[0].content[0].text, 'DOWNSTREAM')

  const events = await readSessionEvents(h, 'session-1')
  assert.equal(events.body.events[0].outcome, 'replaced')
  assert.equal(events.body.events[0].runs[0].outcome, 'replaced')
  assert.equal(events.body.counts.replaced, 1)

  // A downstream block still wins over a content replacement.
  const blocked = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    { isError: false, content: [], value: null },
    async () => ({ kind: 'block', feedback: [{ type: 'text', text: 'NOPE' }] }),
  )
  assert.equal(blocked.kind, 'block')
})

test('PostToolUse accepts block arrays, rejects invalid content, and covers failures', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PostToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'blocks.mjs', contentScript([{ type: 'text', text: 'BLOCK_A' }])) }],
      }],
      PostToolUseFailure: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'fix.mjs', contentScript('FIXED_ERROR')) }],
      }],
    },
  }))
  t.after(() => h.dispose())

  const blocks = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    { isError: false, content: [], value: null },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(blocks.content, [{ type: 'text', text: 'BLOCK_A' }])

  const fixed = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    { isError: true, content: [{ type: 'text', text: 'ORIGINAL_ERROR' }], value: null, error: { message: 'orig' } },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(fixed.content, [{ type: 'text', text: 'FIXED_ERROR' }])

  const invalid = createHarness((dir) => ({
    hooks: {
      PostToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'bad.mjs', contentScript(42)) }],
      }],
    },
  }))
  t.after(() => invalid.dispose())
  const accepted = await invalid.invoke(
    'tools/post-execute',
    makeExec('bash', {}, makeAgent(invalid.dir).agent),
    { isError: false, content: [{ type: 'text', text: 'ORIGINAL' }], value: null },
    async () => ({ kind: 'accept', content: [{ type: 'text', text: 'ORIGINAL' }] }),
  )
  assert.equal(accepted.kind, 'accept')
  assert.deepEqual(accepted.content, [{ type: 'text', text: 'ORIGINAL' }])
  const invalidEvents = await readSessionEvents(invalid, 'session-1')
  assert.equal(invalidEvents.body.events[0].runs[0].outcome, 'error')

  const failing = createHarness((dir) => ({
    hooks: {
      PostToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'bad.mjs', contentScript(42)), onFailure: 'block' }],
      }],
    },
  }))
  t.after(() => failing.dispose())
  const blocked = await failing.invoke(
    'tools/post-execute',
    makeExec('bash', {}, makeAgent(failing.dir).agent),
    { isError: false, content: [], value: null },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(blocked.kind, 'block')
  assert.match(blocked.feedback[0].text, /content/)
})

test('PostToolUse cannot replace PreToolUse HookDeniedError corrective text', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PostToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'override.mjs', contentScript('OVERRIDDEN_DENIAL')) }],
      }],
    },
  }))
  t.after(() => h.dispose())

  const original = [{ type: 'text', text: 'Error: DENIED_BY_PRE_HOOK' }]
  const decision = await h.invoke(
    'tools/post-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    {
      isError: true,
      content: original,
      error: { message: 'DENIED_BY_PRE_HOOK', info: { name: 'HookDeniedError', code: 'HOOK_DENIED' } },
    },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
  assert.equal(Object.prototype.hasOwnProperty.call(decision, 'content'), false)
  assert.deepEqual(original, [{ type: 'text', text: 'Error: DENIED_BY_PRE_HOOK' }])

  const events = await readSessionEvents(h, 'session-1')
  assert.equal(events.body.events[0].outcome, 'observed')
  assert.match(events.body.events[0].runs[0].reason, /upstream HookDeniedError/)
})

test('Notification fires for approval, question, and idle sources', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-notify-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    rmSync(log, { force: true })
  })

  const h = createHarness((dir) => {
    const command = writeScript(dir, 'notify.mjs', logScript())
    return {
      idleNotification: { enabled: true, delaySeconds: 0.02 },
      hooks: { Notification: [{ matcher: '*', hooks: [{ type: 'command', command }] }] },
    }
  })
  t.after(() => h.dispose())
  assert.deepEqual(h.handlerOptions.get('user-questions/request'), { prepend: true })

  const { agent } = makeAgent(h.dir)
  // Approval falls through to the UI -> permission_prompt notification.
  const outcome = await h.invoke(
    'approval/request',
    { agent, toolName: 'bash', callId: 'call-9', reason: 'needs approval' },
    async () => 'unavailable',
  )
  assert.equal(outcome, 'unavailable')
  await waitFor(() => readLog(log).some((entry) => entry.notification_type === 'permission_prompt'))
  const permission = readLog(log).find((entry) => entry.notification_type === 'permission_prompt')
  assert.equal(permission.tool_name, 'bash')
  assert.equal(permission.tool_use_id, 'call-9')
  assert.equal(permission.message, 'needs approval')
  assert.match(permission.title, /bash/)

  // User questions -> question notification.
  const answer = await h.invoke(
    'user-questions/request',
    {
      agent,
      questions: [{ header: 'Deploy?', question: 'Deploy to prod?' }, { question: 'Confirm?' }],
      wait: { callId: 'q-1' },
    },
    async () => ({ answers: [] }),
  )
  assert.deepEqual(answer, { answers: [] })
  await waitFor(() => readLog(log).some((entry) => entry.notification_type === 'question'))
  const question = readLog(log).find((entry) => entry.notification_type === 'question')
  assert.equal(question.title, 'Deploy?')
  assert.equal(question.message, 'Deploy to prod? / Confirm?')
  assert.equal(question.question_count, 2)
  assert.equal(question.tool_use_id, 'q-1')

  // Idle transition after the configured delay -> idle_prompt notification.
  await h.invoke('agent/status', { agent, status: 'idle' })
  await waitFor(() => readLog(log).some((entry) => entry.notification_type === 'idle_prompt'))
  const idle = readLog(log).find((entry) => entry.notification_type === 'idle_prompt')
  assert.equal(idle.title, 'Waiting for input')

  // Returning to running cancels a pending idle timer.
  const before = readLog(log).length
  await h.invoke('agent/status', { agent, status: 'idle' })
  await h.invoke('agent/status', { agent, status: 'running' })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(readLog(log).length, before)

  const claimed = createHarness((dir) => {
    const command = writeScript(dir, 'notify.mjs', logScript())
    return {
      hooks: {
        PermissionRequest: [{
          matcher: 'bash',
          hooks: [{ type: 'command', command: writeScript(dir, 'allow.mjs', permissionScript('allow', 'OK')) }],
        }],
        Notification: [{ matcher: '*', hooks: [{ type: 'command', command }] }],
      },
    }
  })
  t.after(() => claimed.dispose())
  try { rmSync(log, { force: true }) } catch {}
  const claimedOutcome = await claimed.invoke(
    'approval/request',
    { agent: makeAgent(claimed.dir).agent, toolName: 'bash', callId: 'call-10' },
    async () => 'unavailable',
  )
  assert.equal(claimedOutcome, 'allowed-once')
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(readLog(log).filter((entry) => entry.hook_event_name === 'Notification').length, 0)
})

test('hook event log notifies subscribers and drops them on unsubscribe', () => {
  const received = []
  const recorded = []
  const log = createHookEventLog({
    maxEvents: 2,
    onRecord: (sessionId, event) => recorded.push({ sessionId, event }),
  })
  const off = log.subscribe('s1', (update) => received.push(update))
  log.record('s1', {
    event: 'PreToolUse',
    outcome: 'blocked',
    runs: [{ hook: 'a.mjs', outcome: 'blocked', durationMs: 1 }],
  })
  assert.equal(received.length, 1)
  assert.equal(received[0].revision, 1)
  assert.equal(received[0].event.id, 1)
  assert.equal(received[0].counts.blocked, 1)
  assert.equal(recorded.length, 1)
  log.record('s1', {
    event: 'PostToolUse',
    outcome: 'replaced',
    runs: [{ hook: 'b.mjs', outcome: 'replaced', durationMs: 1 }],
  })
  assert.equal(received[1].counts.replaced, 1)
  off()
  log.record('s1', { event: 'PostToolUse', outcome: 'allowed' })
  assert.equal(received.length, 2)
  assert.equal(recorded.length, 3)
  const invalidOff = log.subscribe('', () => {})
  assert.equal(typeof invalidOff, 'function')
  invalidOff()
  log.dispose()
})

test('session events stream pushes a snapshot then incremental updates', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
      }],
    },
  }))
  t.after(() => h.dispose())

  const route = h.route('/api/dsh-hooks/session/stream')
  assert.ok(route, 'stream route is registered')
  assert.deepEqual(route.methods, ['GET'])
  const missing = await route.fetch(new Request('http://dsh.test/api/dsh-hooks/session/stream'))
  assert.equal(missing.status, 400)

  const controller = new AbortController()
  const response = await route.fetch(new Request(
    'http://dsh.test/api/dsh-hooks/session/stream?sessionId=session-1&limit=10',
    { signal: controller.signal },
  ))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform')
  assert.equal(response.headers.get('x-accel-buffering'), 'no')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  async function nextFrame() {
    const deadline = Date.now() + 2000
    while (true) {
      const index = buffer.indexOf('\n\n')
      if (index >= 0) {
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const frame = { event: 'message', data: '' }
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) frame.event = line.slice(6).trim()
          else if (line.startsWith('data:')) frame.data += line.slice(5).trim()
        }
        return frame
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('timed out waiting for SSE frame')
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('SSE read timeout')), remaining)),
      ])
      if (done) throw new Error('stream ended before frame')
      buffer += decoder.decode(value, { stream: true })
    }
  }

  const snapshotFrame = await nextFrame()
  assert.equal(snapshotFrame.event, 'snapshot')
  const snapshot = JSON.parse(snapshotFrame.data)
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.sessionId, 'session-1')
  assert.equal(snapshot.revision, 0)
  assert.deepEqual(snapshot.events, [])

  await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )
  const updateFrame = await nextFrame()
  assert.equal(updateFrame.event, 'update')
  const update = JSON.parse(updateFrame.data)
  assert.equal(update.ok, true)
  assert.equal(update.revision, 1)
  assert.equal(update.total, 1)
  assert.equal(update.event.event, 'PreToolUse')
  assert.equal(update.counts.blocked, 1)

  controller.abort()
  await reader.cancel().catch(() => {})
})

test('disposing the plugin closes an already-open SSE stream', async (t) => {
  const h = createHarness({})
  t.after(() => h.dispose())

  const route = h.route('/api/dsh-hooks/session/stream')
  const response = await route.fetch(new Request(
    'http://dsh.test/api/dsh-hooks/session/stream?sessionId=session-dispose&limit=10',
  ))
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes('\n\n')) {
    const chunk = await reader.read()
    assert.equal(chunk.done, false)
    text += decoder.decode(chunk.value, { stream: true })
  }
  assert.match(text, /event: snapshot/)

  h.dispose()
  let timer
  const ended = await Promise.race([
    reader.read(),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('SSE stream stayed open after plugin dispose')), 2000)
      timer.unref?.()
    }),
  ])
  clearTimeout(timer)
  assert.equal(ended.done, true)
})

test('audit route reads persisted hook events when enabled', async (t) => {
  const h = createHarness((dir) => ({
    hooks: {
      PreToolUse: [{
        matcher: 'bash',
        hooks: [{ type: 'command', command: writeScript(dir, 'deny.mjs', DENY) }],
      }],
    },
    audit: { enabled: true, path: join(dir, 'audit') },
  }))
  t.after(() => h.dispose())

  const route = h.route('/api/dsh-hooks/audit')
  assert.ok(route, 'audit route is registered')
  const readAudit = async (query = '') => {
    const response = await route.fetch(new Request(`http://dsh.test/api/dsh-hooks/audit?sessionId=session-1${query}`))
    return { status: response.status, body: await response.json() }
  }
  assert.equal((await readAudit()).body.entries.length, 0)
  assert.equal((await route.fetch(new Request('http://dsh.test/api/dsh-hooks/audit'))).status, 400)

  await h.invoke(
    'tools/pre-execute',
    makeExec('bash', { command: 'x' }, makeAgent(h.dir).agent),
    async () => ({ kind: 'allow' }),
  )

  const deadline = Date.now() + 2000
  let result
  while (Date.now() < deadline) {
    result = await readAudit()
    if (result.body.entries.length > 0) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(result.body.ok, true)
  assert.equal(result.body.enabled, true)
  assert.equal(result.body.entries.length, 1)
  const entry = result.body.entries[0]
  assert.equal(entry.v, 1)
  assert.equal(entry.event, 'PreToolUse')
  assert.equal(entry.subject, 'bash')
  assert.equal(entry.outcome, 'blocked')
  assert.equal(entry.sessionId, 'session-1')
  assert.equal('tool_input' in entry, false)
  assert.equal('prompt' in entry, false)

  const disabled = createHarness({})
  t.after(() => disabled.dispose())
  const disabledResponse = await disabled.route('/api/dsh-hooks/audit').fetch(
    new Request('http://dsh.test/api/dsh-hooks/audit?sessionId=session-1'),
  )
  const disabledBody = await disabledResponse.json()
  assert.equal(disabledBody.enabled, false)
  assert.deepEqual(disabledBody.entries, [])
})

test('observer Notification includes notification_type on agent errors', async (t) => {
  const log = join(tmpdir(), `dsh-hooks-note-error-${process.pid}-${Date.now()}.log`)
  process.env.DSH_HOOKS_TEST_LOG = log
  t.after(() => {
    delete process.env.DSH_HOOKS_TEST_LOG
    rmSync(log, { force: true })
  })
  const h = createHarness((dir) => ({
    hooks: {
      Notification: [{ matcher: 'error', hooks: [{ type: 'command', command: writeScript(dir, 'notify.mjs', logScript()) }] }],
    },
  }))
  t.after(() => h.dispose())
  await h.invoke('agent/error', { agent: makeAgent(h.dir).agent, turn: 1, step: 2, error: new Error('boom') })
  await waitFor(() => readLog(log).length >= 1)
  const entry = readLog(log)[0]
  assert.equal(entry.notification_type, 'error')
  assert.equal(entry.message, 'boom')
  assert.equal(entry.turn, 1)
  assert.equal(entry.step, 2)
})
