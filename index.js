import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import Schema from '@deepseek-ai/schemastery'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 256 * 1024
const MAX_EVENTS_PER_SESSION = 200
const MAX_TRACKED_SESSIONS = 100
const MAX_STORED_TEXT = 400
const HOOK_OUTCOMES = new Set([
  'allowed',
  'blocked',
  'asked',
  'context',
  'timeout',
  'error',
  'observed',
])

export const Config = Schema.object({
  enabled: Schema.boolean().default(true),
  hooks: Schema.dict(Schema.array(Schema.any())).default({}),
  env: Schema.dict(Schema.string()).default({}),
  systemPrompt: Schema.string().default(''),
  systemPromptOrder: Schema.number().default(995),
})

/** Expand only a leading `~`; leave all other values untouched. */
function expandHome(value) {
  if (typeof value !== 'string') return value
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return resolve(homedir(), value.slice(2))
  return value
}

/** Match a Claude-Code-style matcher (regex string, `*`, or empty) against a value. */
export function matchMatcher(matcher, value) {
  if (typeof matcher !== 'string' || matcher === '' || matcher === '*') return true
  try {
    return new RegExp(matcher).test(String(value ?? ''))
  } catch {
    return false
  }
}

/** Flatten the matching command hooks for one event. */
export function hookCommandsFor(config, event, matchValue) {
  const entries = config?.hooks?.[event]
  if (!Array.isArray(entries)) return []
  const commands = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !matchMatcher(entry.matcher, matchValue)) continue
    if (!Array.isArray(entry.hooks)) continue
    for (const hook of entry.hooks) {
      if (hook && hook.type === 'command' && typeof hook.command === 'string' && hook.command.trim()) {
        commands.push(hook)
      }
    }
  }
  return commands
}

/** Parse a hook's stdout as JSON; anything else is ignored. */
export function parseHookOutput(stdout) {
  const text = typeof stdout === 'string' ? stdout.trim() : ''
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** Read the permission decision from a Claude-Code-shaped hook output. */
export function permissionDecision(output) {
  const specific = output?.hookSpecificOutput
  const decision = specific?.permissionDecision ?? output?.permissionDecision ?? output?.decision
  const reason = specific?.permissionDecisionReason ?? output?.reason
  return { decision, reason }
}

function hookTimeoutMs(hook) {
  const explicit = Number(hook?.timeoutMs)
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(explicit, MAX_TIMEOUT_MS)
  const seconds = Number(hook?.timeout)
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, MAX_TIMEOUT_MS)
  return DEFAULT_TIMEOUT_MS
}

function safeCwd(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return process.cwd()
  return isAbsolute(cwd) ? cwd : resolve(process.cwd(), cwd)
}

/** Run one command hook through DSH's shell seam with JSON on stdin. */
export async function runHook(hook, payload, cwd, shell) {
  const startedAt = Date.now()
  const request = {
    command: hook.command,
    workdir: safeCwd(cwd),
    timeoutMs: hookTimeoutMs(hook),
    onExpiry: 'kill',
    stdoutMaxBytes: MAX_OUTPUT_BYTES,
    stdin: JSON.stringify(payload ?? {}),
    env: { DSH_HOOKS: '1' },
  }
  try {
    const spec = shell.resolve(request)
    const result = await (await shell.execute(spec)).result()
    return {
      code: result.exitCode,
      stdout: result.stdout?.text ?? '',
      stderr: result.stderr?.text ?? '',
      timedOut: result.timedOut === true,
      durationMs: Math.max(0, Date.now() - startedAt),
    }
  } catch (error) {
    return {
      code: null,
      stdout: '',
      stderr: String(error),
      timedOut: false,
      durationMs: Math.max(0, Date.now() - startedAt),
    }
  }
}

async function runHooks(config, event, matchValue, payload, cwd, shell) {
  const results = []
  for (const hook of hookCommandsFor(config, event, matchValue)) {
    results.push({ ...(await runHook(hook, payload, cwd, shell)), hook })
  }
  return results
}

/** Short, display-safe name for a configured hook command. */
export function hookLabel(command) {
  const text = typeof command === 'string' ? command.trim() : ''
  if (!text) return 'hook'
  const script = text.match(/[^\s"'`]+\.(?:[cm]?[jt]sx?|sh|bash|zsh|fish|py|rb|pl|ps1)\b/i)
  if (script) {
    const name = basename(script[0])
    if (name) return name
  }
  const flat = text.replace(/\s+/g, ' ')
  return flat.length > 48 ? `${flat.slice(0, 45)}...` : flat
}

function clipText(value, max = MAX_STORED_TEXT) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function outcomeOf(value, fallback = 'allowed') {
  return HOOK_OUTCOMES.has(value) ? value : fallback
}

function normalizeStoredRun(run) {
  const value = run && typeof run === 'object' ? run : {}
  const reason = clipText(value.reason)
  return {
    hook: clipText(value.hook, 80) || 'hook',
    outcome: outcomeOf(value.outcome),
    durationMs: Math.max(0, Math.round(Number(value.durationMs) || 0)),
    ...(Number.isFinite(value.code) ? { code: value.code } : {}),
    ...(value.timedOut === true ? { timedOut: true } : {}),
    ...(reason ? { reason } : {}),
  }
}

function emptyOutcomeCounts() {
  return {
    allowed: 0,
    blocked: 0,
    asked: 0,
    context: 0,
    timeout: 0,
    error: 0,
    observed: 0,
  }
}

/**
 * Bounded, in-memory, per-session hook event log for the Session panel UI.
 * It stores summary fields instead of hook payloads (prompts, tool inputs, or
 * full stdout), so the browser receives clipped hook summaries rather than
 * the data those hooks were given.
 */
export function createHookEventLog(options = {}) {
  const maxEvents = Number.isFinite(options.maxEvents) && options.maxEvents > 0
    ? Math.floor(options.maxEvents)
    : MAX_EVENTS_PER_SESSION
  const maxSessions = Number.isFinite(options.maxSessions) && options.maxSessions > 0
    ? Math.floor(options.maxSessions)
    : MAX_TRACKED_SESSIONS
  const sessions = new Map()

  function stateFor(sessionId) {
    let state = sessions.get(sessionId)
    if (state) {
      sessions.delete(sessionId)
      sessions.set(sessionId, state)
      return state
    }
    state = { events: [], nextId: 1, revision: 0, total: 0 }
    sessions.set(sessionId, state)
    while (sessions.size > maxSessions) {
      sessions.delete(sessions.keys().next().value)
    }
    return state
  }

  function record(sessionId, entry) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const value = entry && typeof entry === 'object' ? entry : {}
    const state = stateFor(sessionId)
    const runs = Array.isArray(value.runs) ? value.runs.slice(0, 64).map(normalizeStoredRun) : []
    const reason = clipText(value.reason)
    const subject = clipText(value.subject, 120)
    const outcome = outcomeOf(value.outcome)
    const event = {
      id: state.nextId,
      at: Number.isFinite(value.at) ? value.at : Date.now(),
      event: typeof value.event === 'string' && value.event.trim() ? value.event.trim() : 'Hook',
      ...(subject ? { subject } : {}),
      outcome,
      durationMs: Math.max(0, Math.round(Number(value.durationMs) || 0)),
      ...(reason ? { reason } : {}),
      runs,
    }
    state.nextId += 1
    state.revision += 1
    state.total += 1
    state.events.push(event)
    if (state.events.length > maxEvents) state.events.splice(0, state.events.length - maxEvents)
    return event
  }

  function snapshot(sessionId, limit = 50) {
    const counts = emptyOutcomeCounts()
    const state = sessions.get(sessionId)
    if (!state) return { total: 0, retained: 0, revision: 0, counts, events: [] }
    for (const event of state.events) counts[event.outcome] += 1
    sessions.delete(sessionId)
    sessions.set(sessionId, state)
    const rawLimit = Math.floor(Number(limit))
    const cappedLimit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, maxEvents)
      : Math.min(50, maxEvents)
    return {
      total: state.total,
      retained: state.events.length,
      revision: state.revision,
      counts,
      events: state.events.slice(-cappedLimit).reverse(),
    }
  }

  function clear(sessionId) {
    sessions.delete(sessionId)
  }

  function dispose() {
    sessions.clear()
  }

  return { record, snapshot, clear, dispose }
}

function runEntry(result, outcome, reason) {
  return {
    hook: hookLabel(result.hook?.command),
    outcome,
    code: result.code,
    timedOut: result.timedOut === true,
    durationMs: result.durationMs ?? 0,
    ...(reason ? { reason } : {}),
  }
}

function summarizeOutcomes(runs, fallback = 'allowed') {
  if (runs.length === 0) return fallback
  const seen = new Set(runs.map((run) => run.outcome))
  for (const outcome of ['blocked', 'asked', 'timeout', 'error', 'context', 'observed']) {
    if (seen.has(outcome)) return outcome
  }
  return fallback
}

function observerRuns(results) {
  return results.map((result) => {
    if (result.timedOut) return runEntry(result, 'timeout', result.stderr)
    if (result.code === 0) return runEntry(result, 'observed')
    return runEntry(result, 'error', result.stderr)
  })
}

function recordHookEvent(eventLog, sessionId, event, subject, startedAt, runs, outcome, reason) {
  if (!eventLog || runs.length === 0) return
  eventLog.record(sessionId, {
    at: startedAt,
    event,
    ...(subject ? { subject } : {}),
    outcome,
    durationMs: Date.now() - startedAt,
    ...(reason ? { reason } : {}),
    runs,
  })
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** HTTP resource backing the Session panel's hook event list. */
export function handleSessionEventsRequest(request, eventLog) {
  const url = new URL(request.url)
  const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
  if (!sessionId || sessionId.length > 256) {
    return jsonResponse({
      ok: false,
      error: { code: 'dsh-hooks/bad-request', message: 'sessionId is required' },
    }, 400)
  }
  const requestedLimit = Number(url.searchParams.get('limit'))
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), MAX_EVENTS_PER_SESSION)
    : 50
  return jsonResponse({ ok: true, sessionId, ...eventLog.snapshot(sessionId, limit) })
}

function textOf(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function hookMessage(text, form = 'instructions') {
  return {
    id: `hook-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user', form, dshHooks: true },
  }
}

function sessionIdOf(agent) {
  return agent?.session?.id ?? agent?.session?.header?.id
}

function cwdOf(agent) {
  return agent?.session?.header?.cwd ?? process.cwd()
}

function execCwd(exec) {
  const base = exec?.agent?.session?.header?.cwd ?? process.cwd()
  const workdir = exec?.arguments?.workdir
  if (typeof workdir === 'string' && workdir.trim()) {
    return isAbsolute(workdir) ? workdir : resolve(base, workdir)
  }
  return base
}

function warn(message) {
  console.warn(`[dsh-hooks] ${message}`)
}

function installEnv(config) {
  const env = config?.env
  if (!env || typeof env !== 'object') return () => {}
  const owned = []
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string') continue
    if (process.env[key] !== undefined) continue
    process.env[key] = expandHome(value)
    owned.push(key)
  }
  return () => {
    for (const key of owned) delete process.env[key]
  }
}

function installSystemPrompt(ctx, config) {
  const configuredOrder = Number(config?.systemPromptOrder)
  return ctx.systemPrompt.section({
    name: 'dsh-hooks:system-prompt',
    order: Number.isFinite(configuredOrder) ? configuredOrder : 995,
    text: () => {
      if (config?.enabled === false) return ''
      return typeof config?.systemPrompt === 'string' ? config.systemPrompt.trim() : ''
    },
    interpolate: false,
  })
}

export const name = 'dsh-hooks'
export const inject = ['tools', 'systemPrompt', 'shell']

export function apply(ctx, config = {}) {
  const shell = ctx.shell
  const hookEvents = createHookEventLog()
  if (config?.enabled !== false) {
    ctx.effect(() => installEnv(config))
    ctx.effect(() => installSystemPrompt(ctx, config))
  }

  // The browser Session panel reads per-session hook outcomes through this
  // authenticated exact route. `connection` is optional: CLI profiles keep
  // working without a browser surface.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/dsh-hooks/session',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => Promise.resolve(handleSessionEventsRequest(request, hookEvents)),
      }))
    })
  }

  // SessionStart — DSH's `agent/created` runs before the first turn.
  ctx.on('agent/created', async ({ agent, source }) => {
    if (config?.enabled === false) return
    const cwd = cwdOf(agent)
    const sessionId = sessionIdOf(agent)
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'SessionStart',
      session_id: sessionId,
      cwd,
      source,
      dsh_profile: process.env.DSH_PROFILE,
    }
    const results = await runHooks(config, 'SessionStart', source, payload, cwd, shell)
    const runs = []
    let hasContext = false
    for (const result of results) {
      if (result.timedOut) {
        warn(`SessionStart hook timed out: ${result.stderr}`)
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === 2) {
        warn(`SessionStart hook blocked: ${result.stderr.trim()}`)
        runs.push(runEntry(result, 'error', result.stderr.trim()))
        continue
      }
      const context = parseHookOutput(result.stdout)?.hookSpecificOutput?.additionalContext
      if (typeof context === 'string' && context.trim()) {
        agent.inject(hookMessage(context))
        hasContext = true
        runs.push(runEntry(result, 'context', context))
      } else if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
      } else {
        runs.push(runEntry(result, 'allowed'))
      }
    }
    const outcome = hasContext ? 'context' : summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, 'SessionStart', source, startedAt, runs, outcome)
  })

  // UserPromptSubmit — run only for real user messages, not hook-injected context.
  ctx.on('agent/pre-step', async (payload, next) => {
    if (config?.enabled === false) return next()

    const userMessages = payload.messages.filter(
      (message) => message?.source?.kind === 'user' && message.source.dshHooks !== true,
    )
    const prompt = userMessages.map(textOf).join('\n\n').trim()
    if (!prompt) return next()

    const cwd = cwdOf(payload.agent)
    const sessionId = sessionIdOf(payload.agent)
    const startedAt = Date.now()
    const hookPayload = {
      hook_event_name: 'UserPromptSubmit',
      session_id: sessionId,
      cwd,
      prompt,
      turn: payload.turn,
      step: payload.step,
    }
    const contexts = []
    const runs = []
    let blockedReason = null
    for (const result of await runHooks(config, 'UserPromptSubmit', '*', hookPayload, cwd, shell)) {
      if (result.timedOut) {
        warn('UserPromptSubmit hook timed out')
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === 2) {
        blockedReason = result.stderr.trim()
        warn(`UserPromptSubmit hook blocked: ${blockedReason}`)
        runs.push(runEntry(result, 'blocked', blockedReason))
        break
      }
      const output = parseHookOutput(result.stdout)
      if (output?.decision === 'block') {
        warn(`UserPromptSubmit hook blocked: ${output.reason ?? 'no reason'}`)
        blockedReason = typeof output.reason === 'string' ? output.reason : ''
        runs.push(runEntry(result, 'blocked', blockedReason))
        break
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      if (typeof context === 'string' && context.trim()) {
        contexts.push(hookMessage(context))
        runs.push(runEntry(result, 'context', context))
      } else if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
      } else {
        runs.push(runEntry(result, 'allowed'))
      }
    }

    if (blockedReason !== null) {
      recordHookEvent(hookEvents, sessionId, 'UserPromptSubmit', undefined, startedAt, runs, 'blocked', blockedReason)
      return { kind: 'reject' }
    }
    const outcome = summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, 'UserPromptSubmit', undefined, startedAt, runs, outcome)
    const decision = await next()
    if (contexts.length === 0 || decision.kind === 'reject') return decision
    return { ...decision, messages: [...decision.messages, ...contexts] }
  })

  // PreToolUse — deny/ask before dispatch.
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (config?.enabled === false) return next()
    const cwd = execCwd(exec)
    const sessionId = sessionIdOf(exec.agent)
    const startedAt = Date.now()
    const hookPayload = {
      hook_event_name: 'PreToolUse',
      session_id: sessionId,
      cwd,
      tool_name: exec.name,
      tool_input: exec.arguments,
      tool_use_id: exec.callId,
    }

    const runs = []
    let finalDecision = null
    for (const result of await runHooks(config, 'PreToolUse', exec.name, hookPayload, cwd, shell)) {
      if (result.timedOut) {
        warn(`PreToolUse hook timed out for ${exec.name}`)
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === 2) {
        finalDecision = {
          kind: 'deny',
          reason: result.stderr.trim() || `Blocked by PreToolUse hook for ${exec.name}`,
          info: { name: 'HookDeniedError', code: 'HOOK_DENIED' },
        }
        runs.push(runEntry(result, 'blocked', finalDecision.reason))
        break
      }
      if (result.code !== 0 && result.code !== null) {
        warn(`PreToolUse hook failed for ${exec.name}: ${result.stderr.trim()}`)
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const parsed = permissionDecision(parseHookOutput(result.stdout))
      if (parsed.decision === 'deny' || parsed.decision === 'block') {
        finalDecision = {
          kind: 'deny',
          reason: typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason
            : `Blocked by PreToolUse hook for ${exec.name}`,
          info: { name: 'HookDeniedError', code: 'HOOK_DENIED' },
        }
        runs.push(runEntry(result, 'blocked', finalDecision.reason))
        break
      }
      if (parsed.decision === 'ask') {
        finalDecision = {
          kind: 'ask',
          reason: typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason
            : `PreToolUse hook requests approval for ${exec.name}`,
        }
        runs.push(runEntry(result, 'asked', finalDecision.reason))
        break
      }
      runs.push(runEntry(result, result.code === null ? 'error' : 'allowed', result.code === null ? result.stderr : undefined))
    }

    if (finalDecision) {
      recordHookEvent(
        hookEvents,
        sessionId,
        'PreToolUse',
        exec.name,
        startedAt,
        runs,
        finalDecision.kind === 'ask' ? 'asked' : 'blocked',
        finalDecision.reason,
      )
      return finalDecision
    }
    recordHookEvent(hookEvents, sessionId, 'PreToolUse', exec.name, startedAt, runs, summarizeOutcomes(runs))
    return next()
  })

  // PostToolUse — block the result or attach corrective context.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (config?.enabled === false) return next()
    const cwd = execCwd(exec)
    const sessionId = sessionIdOf(exec.agent)
    const startedAt = Date.now()
    const hookPayload = {
      hook_event_name: 'PostToolUse',
      session_id: sessionId,
      cwd,
      tool_name: exec.name,
      tool_input: exec.arguments,
      tool_use_id: exec.callId,
      tool_response: {
        isError: result.isError,
        content: result.content,
        value: result.value,
        error: result.error,
      },
    }

    let blocked = null
    const contexts = []
    const runs = []
    for (const hookResult of await runHooks(config, 'PostToolUse', exec.name, hookPayload, cwd, shell)) {
      if (hookResult.timedOut) {
        warn(`PostToolUse hook timed out for ${exec.name}`)
        runs.push(runEntry(hookResult, 'timeout', hookResult.stderr))
        continue
      }
      if (hookResult.code === 2) {
        blocked = hookResult.stderr.trim() || `Blocked by PostToolUse hook for ${exec.name}`
        runs.push(runEntry(hookResult, 'blocked', blocked))
        break
      }
      const output = parseHookOutput(hookResult.stdout)
      const { decision, reason } = permissionDecision(output)
      if (decision === 'deny' || decision === 'block') {
        blocked = typeof reason === 'string' && reason.trim() ? reason : `Blocked by PostToolUse hook for ${exec.name}`
        runs.push(runEntry(hookResult, 'blocked', blocked))
        break
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      if (typeof context === 'string' && context.trim()) {
        contexts.push(hookMessage(context, 'notice'))
        runs.push(runEntry(hookResult, 'context', context))
      } else if (hookResult.code !== 0) {
        runs.push(runEntry(hookResult, 'error', hookResult.stderr))
      } else {
        runs.push(runEntry(hookResult, 'allowed'))
      }
    }

    if (blocked) {
      recordHookEvent(hookEvents, sessionId, 'PostToolUse', exec.name, startedAt, runs, 'blocked', blocked)
      return { kind: 'block', feedback: [{ type: 'text', text: blocked }] }
    }
    const outcome = summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, 'PostToolUse', exec.name, startedAt, runs, outcome)
    if (contexts.length > 0) return { kind: 'accept', additionalContexts: contexts }
    return next()
  })

  // Stop — a hook can force another step with a steering message.
  const stopBlocked = new Map()
  ctx.on('agent/disposed', ({ agent }) => {
    stopBlocked.delete(sessionIdOf(agent))
  })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    if (config?.enabled === false) return
    const sessionId = sessionIdOf(agent)
    const active = stopBlocked.get(sessionId) === turn
    const cwd = cwdOf(agent)
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'Stop',
      session_id: sessionId,
      cwd,
      turn,
      stop_hook_active: active,
    }

    const runs = []
    let outcome = null
    let outcomeReason
    for (const result of await runHooks(config, 'Stop', '*', payload, cwd, shell)) {
      if (result.timedOut) {
        warn('Stop hook timed out')
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      let reason = ''
      if (result.code === 2) reason = result.stderr.trim()
      else {
        const output = parseHookOutput(result.stdout)
        if (output?.decision === 'block') reason = typeof output.reason === 'string' ? output.reason.trim() : ''
      }
      if (!reason) {
        runs.push(runEntry(result, result.code !== 0 && result.code !== 2 ? 'error' : 'allowed', result.stderr))
        continue
      }
      runs.push(runEntry(result, 'blocked', reason))
      if (active) {
        warn('Stop hook blocked twice for the same turn; allowing the stop to avoid a loop')
        stopBlocked.delete(sessionId)
        outcome = 'allowed'
        outcomeReason = 'Stop hook blocked twice; allowing the stop to avoid a loop'
        break
      }
      stopBlocked.set(sessionId, turn)
      agent.steer(hookMessage(reason, 'notice'))
      outcome = 'blocked'
      outcomeReason = reason
      break
    }
    if (outcome === null) outcome = summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, 'Stop', `turn ${turn}`, startedAt, runs, outcome, outcomeReason)
    if (outcome === 'blocked') return
    stopBlocked.delete(sessionId)
  })

  // SubagentStop — DSH's event is emit-only, so this is an observer.
  ctx.on('subagent/end', (info) => {
    if (config?.enabled === false) return
    const cwd = process.cwd()
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'SubagentStop',
      session_id: info?.id,
      parent_session_id: info?.parentSessionId,
      run_id: info?.runId,
      provider: info?.provider,
      local: info?.local,
      cwd,
      stop_reason: info?.stopReason,
      last_assistant_message: Array.isArray(info?.lastAssistantMessage) ? info.lastAssistantMessage : undefined,
    }
    void runHooks(config, 'SubagentStop', '*', payload, cwd, shell)
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          info?.id,
          'SubagentStop',
          typeof info?.stopReason === 'string' ? info.stopReason : undefined,
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((error) => warn(String(error)))
  })

  // PreCompact — observe compaction/start; DSH has no pre-compact waterfall.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'compaction/start') return
    if (config?.enabled === false) return
    const cwd = session?.header?.cwd ?? process.cwd()
    const startedAt = Date.now()
    const trigger = event?.data?.sourceCommandId ? 'manual' : 'auto'
    const payload = {
      hook_event_name: 'PreCompact',
      session_id: session?.id ?? session?.header?.id,
      cwd,
      trigger,
      compaction_id: event?.data?.compactionId,
      source_command_id: event?.data?.sourceCommandId,
    }
    void runHooks(config, 'PreCompact', '*', payload, cwd, shell)
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          payload.session_id,
          'PreCompact',
          trigger,
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((error) => warn(String(error)))
  })

  // SessionEnd — observe disposal.
  ctx.on('session/disposed', (session) => {
    if (config?.enabled === false) return
    const cwd = session?.header?.cwd ?? process.cwd()
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'SessionEnd',
      session_id: session?.id ?? session?.header?.id,
      cwd,
      reason: 'disposed',
    }
    void runHooks(config, 'SessionEnd', '*', payload, cwd, shell)
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          payload.session_id,
          'SessionEnd',
          'disposed',
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((error) => warn(String(error)))
  })

  // Notification — approximate with agent errors.
  ctx.on('agent/error', ({ agent, turn, step, error }) => {
    if (config?.enabled === false) return
    const cwd = cwdOf(agent)
    const startedAt = Date.now()
    const sessionId = sessionIdOf(agent)
    const payload = {
      hook_event_name: 'Notification',
      session_id: sessionId,
      cwd,
      turn,
      step,
      message: error instanceof Error ? error.message : String(error),
    }
    void runHooks(config, 'Notification', '*', payload, cwd, shell)
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          sessionId,
          'Notification',
          undefined,
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((err) => warn(String(err)))
  })
}
