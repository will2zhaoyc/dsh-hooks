import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, Config, createHookEventLog } from '../index.js'
import { createTestShell } from './shell.mjs'

const DENY = 'process.stderr.write("DENY_REASON\\n"); process.exit(2)'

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
appendFileSync(process.env.DSH_HOOKS_TEST_LOG, JSON.stringify(input) + '\\n')`
}

function stopScript() {
  return `import { appendFileSync, readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
appendFileSync(process.env.DSH_HOOKS_TEST_LOG, JSON.stringify(input) + '\\n')
if (input.stop_hook_active) process.exit(0)
process.stderr.write('KEEP_GOING\\n')
process.exit(2)`
}

function createHarness(configOrFactory) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hooks-events-'))
  const config = typeof configOrFactory === 'function' ? configOrFactory(dir) : configOrFactory
  const validatedConfig = Config(config ?? {})
  const shell = createTestShell()

  const handlers = new Map()
  const effects = []
  const routes = new Map()
  let promptSection
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      effects.push(cleanup)
      return cleanup
    },
    on(name, fn) {
      handlers.set(name, fn)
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
  }

  apply(ctx, validatedConfig)

  return {
    dir,
    handlers,
    shell,
    promptSection: () => promptSection,
    route: (path) => routes.get(path),
    invoke(name, ...args) {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`missing handler: ${name}`)
      return handler(...args)
    },
    dispose() {
      for (const cleanup of effects.reverse()) {
        if (typeof cleanup === 'function') cleanup()
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function makeAgent(cwd) {
  const injected = []
  const steered = []
  return {
    agent: {
      session: { id: 'session-1', header: { cwd } },
      inject: (message) => injected.push(message),
      steer: (message) => steered.push(message),
    },
    injected,
    steered,
  }
}

function makeExec(name, args, agent) {
  return { name, arguments: args, agent, callId: 'call-1' }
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
  assert.equal(disabled.promptSection(), undefined)
})

test('systemPrompt from Config is exposed with the configured order', async (t) => {
  const h = createHarness({ systemPrompt: 'POLICY_V1', systemPromptOrder: 1000 })
  t.after(() => h.dispose())

  assert.equal(h.promptSection().order, 1000)
  assert.equal(h.promptSection().text(), 'POLICY_V1')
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
  assert.equal(config.enabled, true)
  assert.deepEqual(config.hooks, {})
  assert.deepEqual(config.env, {})
  assert.equal(config.systemPrompt, '')
  assert.equal(config.systemPromptOrder, 995)
})

test('Config schema rejects malformed hook maps', () => {
  assert.throws(() => Config({ hooks: { PreToolUse: 'not-an-array' } }))
})
