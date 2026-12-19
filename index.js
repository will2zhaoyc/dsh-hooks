import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import Schema from '@deepseek-ai/schemastery'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 256 * 1024
const MAX_EVENTS_PER_SESSION = 200
const MAX_TRACKED_SESSIONS = 100
const MAX_TRACKED_CALLS = 200
const MAX_ONCE_SESSIONS = 200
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

function hookIdentity(hook) {
  return JSON.stringify([
    hook?.type,
    hook?.command,
    hook?.timeout,
    hook?.timeoutMs,
    hook?.async === true,
    hook?.once === true,
    hook?.onFailure,
  ])
}

/** Flatten the matching command hooks for one event, dropping duplicate handlers. */
export function hookCommandsFor(config, event, matchValue) {
  const entries = config?.hooks?.[event]
  if (!Array.isArray(entries)) return []
  const commands = []
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !matchMatcher(entry.matcher, matchValue)) continue
    if (!Array.isArray(entry.hooks)) continue
    for (const hook of entry.hooks) {
      if (hook && hook.type === 'command' && typeof hook.command === 'string' && hook.command.trim()) {
        const key = hookIdentity(hook)
        if (seen.has(key)) continue
        seen.add(key)
        commands.push(hook)
      }
    }
  }
  return commands
}

/** Human-readable warnings for malformed hook configuration entries. */
export function hookConfigWarnings(config) {
  const warnings = []
  const hooks = config?.hooks
  if (hooks === undefined || hooks === null) return warnings
  if (typeof hooks !== 'object' || Array.isArray(hooks)) {
    warnings.push('config.hooks must be an object keyed by event name')
    return warnings
  }
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) {
      warnings.push(`hooks.${event} must be an array of matcher groups`)
      continue
    }
    entries.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        warnings.push(`hooks.${event}[${index}] must be an object with matcher and hooks`)
        return
      }
      if (typeof entry.matcher === 'string' && entry.matcher !== '' && entry.matcher !== '*') {
        try {
          new RegExp(entry.matcher)
        } catch {
          warnings.push(`hooks.${event}[${index}].matcher is not a valid regular expression`)
        }
      }
      if (!Array.isArray(entry.hooks)) {
        warnings.push(`hooks.${event}[${index}].hooks must be an array`)
        return
      }
      entry.hooks.forEach((hook, hookIndex) => {
        const where = `hooks.${event}[${index}].hooks[${hookIndex}]`
        if (!hook || typeof hook !== 'object' || Array.isArray(hook)) {
          warnings.push(`${where} must be an object`)
          return
        }
        if (hook.type !== 'command') {
          warnings.push(`${where}.type "${String(hook.type)}" is not supported; only "command" runs`)
          return
        }
        if (typeof hook.command !== 'string' || !hook.command.trim()) {
          warnings.push(`${where}.command must be a non-empty string`)
        }
      })
    })
  }
  return warnings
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
  // Background (`async: true`) hooks behave like Claude Code's background
  // command hooks: no short interactive deadline unless one is configured.
  if (hook?.async === true) return MAX_TIMEOUT_MS
  return DEFAULT_TIMEOUT_MS
}

function hookEnv(payload, cwd) {
  const env = { DSH_HOOKS: '1' }
  if (typeof payload?.hook_event_name === 'string' && payload.hook_event_name) {
    env.DSH_HOOK_EVENT = payload.hook_event_name
  }
  if (typeof payload?.session_id === 'string' && payload.session_id) {
    env.DSH_HOOK_SESSION_ID = payload.session_id
  }
  const directory = safeCwd(cwd)
  if (directory) env.DSH_PROJECT_DIR = directory
  return env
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
    env: hookEnv(payload, cwd),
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

/**
 * Remember which `once: true` hooks already ran per session. A hook marked
 * once is consumed at selection time, so concurrent events cannot run it twice.
 */
export function createOnceTracker(maxSessions = MAX_ONCE_SESSIONS) {
  const sessions = new Map()
  const limit = Number.isFinite(maxSessions) && maxSessions > 0 ? Math.floor(maxSessions) : MAX_ONCE_SESSIONS
  return {
    mark(sessionId, key) {
      if (typeof sessionId !== 'string' || sessionId === '') return true
      let seen = sessions.get(sessionId)
      if (seen) {
        sessions.delete(sessionId)
        sessions.set(sessionId, seen)
      } else {
        seen = new Set()
        sessions.set(sessionId, seen)
        while (sessions.size > limit) sessions.delete(sessions.keys().next().value)
      }
      if (seen.has(key)) return false
      seen.add(key)
      return true
    },
    clear(sessionId) {
      sessions.delete(sessionId)
    },
    dispose() {
      sessions.clear()
    },
  }
}

/**
 * Run every matching hook for one event in parallel (Claude Code runs matching
 * hooks in parallel). Results keep configuration order; `async: true` hooks are
 * launched in the background and reported through `options.onAsyncResult`.
 */
async function runHooks(config, event, matchValue, payload, cwd, shell, options = {}) {
  const { sessionId, onceTracker, onAsyncResult } = options
  const hooks = hookCommandsFor(config, event, matchValue).filter((hook) => {
    if (hook.once !== true || !onceTracker) return true
    return onceTracker.mark(sessionId, `${event}\u0000${hookIdentity(hook)}`)
  })
  const asyncHooks = hooks.filter((hook) => hook.async === true)
  const syncHooks = hooks.filter((hook) => hook.async !== true)

  const asyncResults = asyncHooks.map((hook) => {
    const pending = runHook(hook, payload, cwd, shell)
      .then((result) => ({ ...result, hook }))
      .catch((error) => ({
        hook,
        code: null,
        stdout: '',
        stderr: String(error),
        timedOut: false,
        durationMs: 0,
      }))
    if (typeof onAsyncResult === 'function') {
      pending.then((result) => onAsyncResult(result)).catch((error) => warn(String(error)))
    }
    return pending
  })
  void Promise.allSettled(asyncResults)

  return Promise.all(syncHooks.map(async (hook) => ({ ...(await runHook(hook, payload, cwd, shell)), hook })))
}

const ON_FAILURE_EVENTS = new Set([
  'PreToolUse',
  'UserPromptSubmit',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
])

/** A stdout that looks like a JSON object but does not parse is invalid output. */
function outputInvalid(result) {
  const trimmed = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
  if (!trimmed.startsWith('{')) return false
  return parseHookOutput(trimmed) === null
}

/** Whether a command run counts as a failed hook run for `onFailure`. */
function hookFailed(result) {
  if (result?.timedOut === true) return true
  if (result?.code === null) return true
  if (outputInvalid(result)) return true
  return result?.code !== 0 && result?.code !== 2
}

/** Whether this failed/timed-out run blocks the action because of `onFailure: "block"`. */
function failureBlocks(hook, result, event) {
  return ON_FAILURE_EVENTS.has(event) && hook?.onFailure === 'block' && hookFailed(result)
}

function failureReason(result, event, label) {
  const stderr = typeof result?.stderr === 'string' ? result.stderr.trim() : ''
  if (stderr) return stderr
  if (result?.timedOut === true) return `${event} hook timed out${label ? `: ${label}` : ''}`
  if (outputInvalid(result)) return `${event} hook returned invalid JSON${label ? `: ${label}` : ''}`
  if (result?.code === null) return `${event} hook failed to start${label ? `: ${label}` : ''}`
  return `${event} hook failed with exit code ${String(result?.code)}${label ? `: ${label}` : ''}`
}

/** Non-JSON stdout on events that accept plain text as additional context. */
function plainTextOutput(result) {
  if (result?.code !== 0 || result?.timedOut === true) return ''
  const text = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
  if (!text || text.startsWith('{')) return ''
  return text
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

/** Record a background (`async: true`) hook run once it settles. */
function recordAsyncHookResult(eventLog, sessionId, event, subject, result) {
  if (!eventLog) return
  const run = result?.timedOut === true
    ? runEntry(result, 'timeout', result.stderr)
    : result?.code === 0 && !outputInvalid(result)
      ? runEntry(result, 'observed')
      : runEntry(result, 'error', result?.stderr || (outputInvalid(result) ? 'invalid JSON output' : undefined))
  const outcome = run.outcome === 'observed' ? 'observed' : run.outcome
  eventLog.record(sessionId, {
    at: Date.now() - (Number(result?.durationMs) || 0),
    event,
    ...(subject ? { subject } : {}),
    outcome,
    durationMs: Number(result?.durationMs) || 0,
    ...(run.reason ? { reason: run.reason } : {}),
    runs: [run],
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
    source: {
      kind: 'user',
      form,
      ...(form === 'notice' ? { summary: clipText(text, 120) || 'Hook notice' } : {}),
      dshHooks: true,
    },
  }
}

function sessionIdOf(agent) {
  return agent?.session?.id ?? agent?.session?.header?.id
}

function cwdOf(agent) {
  return agent?.session?.header?.cwd ?? process.cwd()
}

/**
 * Resolve the subagent session cwd from the live Agent when one is available.
 * `subagent/start` and `subagent/end` carry only ids, so the host process cwd
 * would otherwise leak into the payload and `DSH_PROJECT_DIR`.
 */
function subagentCwd(ctx, info) {
  const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : undefined
  const agent = agents?.get?.(info?.id) ?? agents?.get?.(info?.parentSessionId)
  return cwdOf(agent)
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
  const onceTracker = createOnceTracker()
  const recentCalls = new Map()

  for (const message of hookConfigWarnings(config)) warn(message)

  function rememberCall(exec, cwd, sessionId) {
    if (typeof exec?.callId !== 'string' || exec.callId === '') return
    recentCalls.delete(exec.callId)
    recentCalls.set(exec.callId, { arguments: exec.arguments, name: exec.name, cwd, sessionId })
    while (recentCalls.size > MAX_TRACKED_CALLS) recentCalls.delete(recentCalls.keys().next().value)
  }

  function peekCall(callId) {
    if (typeof callId !== 'string' || callId === '') return undefined
    return recentCalls.get(callId)
  }

  function forgetCall(callId) {
    if (typeof callId === 'string' && callId !== '') recentCalls.delete(callId)
  }

  function clearSessionCalls(sessionId) {
    for (const [callId, call] of recentCalls) {
      if (call.sessionId === sessionId) recentCalls.delete(callId)
    }
  }

  function asyncRecorder(event, subject, sessionId) {
    return (result) => recordAsyncHookResult(hookEvents, sessionId, event, subject, result)
  }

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
    const results = await runHooks(config, 'SessionStart', source, payload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('SessionStart', source, sessionId),
    })
    const runs = []
    let hasContext = false
    for (const result of results) {
      if (result.timedOut) {
        warn(`SessionStart hook timed out: ${result.stderr}`)
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === null) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (result.code === 2) {
        warn(`SessionStart hook blocked: ${result.stderr.trim()}`)
        runs.push(runEntry(result, 'error', result.stderr.trim()))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (outputInvalid(result)) {
        runs.push(runEntry(result, 'error', result.stderr || 'invalid JSON output'))
        continue
      }
      const output = parseHookOutput(result.stdout)
      const context = output?.hookSpecificOutput?.additionalContext
      const text = typeof context === 'string' && context.trim() ? context : plainTextOutput(result)
      if (text.trim()) {
        agent.inject(hookMessage(text))
        hasContext = true
        runs.push(runEntry(result, 'context', text))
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
    const results = await runHooks(config, 'UserPromptSubmit', '*', hookPayload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('UserPromptSubmit', undefined, sessionId),
    })
    for (const result of results) {
      const label = hookLabel(result.hook?.command)
      if (failureBlocks(result.hook, result, 'UserPromptSubmit')) {
        const reason = failureReason(result, 'UserPromptSubmit', label)
        warn(`UserPromptSubmit hook failed: ${reason}`)
        if (blockedReason === null) blockedReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.timedOut) {
        warn('UserPromptSubmit hook timed out')
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === null) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (result.code === 2) {
        const reason = result.stderr.trim()
        warn(`UserPromptSubmit hook blocked: ${reason}`)
        if (blockedReason === null) blockedReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const invalid = outputInvalid(result)
      const output = invalid ? null : parseHookOutput(result.stdout)
      if (invalid || (result.code !== 0 && !output)) {
        runs.push(runEntry(result, 'error', result.stderr || (invalid ? 'invalid JSON output' : undefined)))
        continue
      }
      if (output?.decision === 'block') {
        const reason = typeof output.reason === 'string' ? output.reason : ''
        warn(`UserPromptSubmit hook blocked: ${reason || 'no reason'}`)
        if (blockedReason === null) blockedReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      const text = typeof context === 'string' && context.trim() ? context : plainTextOutput(result)
      if (text.trim()) {
        contexts.push(hookMessage(text))
        runs.push(runEntry(result, 'context', text))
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
    rememberCall(exec, cwd, sessionId)
    const hookPayload = {
      hook_event_name: 'PreToolUse',
      session_id: sessionId,
      cwd,
      tool_name: exec.name,
      tool_input: exec.arguments,
      tool_use_id: exec.callId,
      dsh_profile: process.env.DSH_PROFILE,
    }

    const runs = []
    let deny = null
    let ask = null
    const results = await runHooks(config, 'PreToolUse', exec.name, hookPayload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('PreToolUse', exec.name, sessionId),
    })
    for (const result of results) {
      const label = hookLabel(result.hook?.command)
      if (failureBlocks(result.hook, result, 'PreToolUse')) {
        const reason = failureReason(result, 'PreToolUse', label)
        warn(`PreToolUse hook failed for ${exec.name}: ${reason}`)
        if (deny === null) deny = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.timedOut) {
        warn(`PreToolUse hook timed out for ${exec.name}`)
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === null) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (result.code === 2) {
        const reason = result.stderr.trim() || `Blocked by PreToolUse hook for ${exec.name}`
        if (deny === null) deny = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.code !== 0) {
        warn(`PreToolUse hook failed for ${exec.name}: ${result.stderr.trim()}`)
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const invalid = outputInvalid(result)
      const output = invalid ? null : parseHookOutput(result.stdout)
      if (invalid) {
        warn(`PreToolUse hook failed for ${exec.name}: invalid JSON output`)
        runs.push(runEntry(result, 'error', result.stderr || 'invalid JSON output'))
        continue
      }
      if (result.code !== 0 && !output) {
        warn(`PreToolUse hook failed for ${exec.name}: ${result.stderr.trim()}`)
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const parsed = permissionDecision(output)
      if (parsed.decision === 'deny' || parsed.decision === 'block') {
        const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason
          : `Blocked by PreToolUse hook for ${exec.name}`
        if (deny === null) deny = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (parsed.decision === 'ask') {
        const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason
          : `PreToolUse hook requests approval for ${exec.name}`
        if (ask === null) ask = reason
        runs.push(runEntry(result, 'asked', reason))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      runs.push(runEntry(result, 'allowed'))
    }

    if (deny !== null) {
      const finalDecision = {
        kind: 'deny',
        reason: deny,
        info: { name: 'HookDeniedError', code: 'HOOK_DENIED' },
      }
      recordHookEvent(hookEvents, sessionId, 'PreToolUse', exec.name, startedAt, runs, 'blocked', deny)
      return finalDecision
    }
    if (ask !== null) {
      const finalDecision = { kind: 'ask', reason: ask }
      recordHookEvent(hookEvents, sessionId, 'PreToolUse', exec.name, startedAt, runs, 'asked', ask)
      return finalDecision
    }
    recordHookEvent(hookEvents, sessionId, 'PreToolUse', exec.name, startedAt, runs, summarizeOutcomes(runs))
    return next()
  })

  // PostToolUse / PostToolUseFailure — block the result or attach corrective context.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (config?.enabled === false) return next()
    const cwd = execCwd(exec)
    const sessionId = sessionIdOf(exec.agent)
    const startedAt = Date.now()
    forgetCall(exec.callId)
    const isError = result?.isError === true
    // Claude Code separates success (PostToolUse) from failure
    // (PostToolUseFailure). When only PostToolUse is configured, keep the
    // pre-0.4 behaviour of running it for failed calls too.
    const hasFailureHooks = isError && hookCommandsFor(config, 'PostToolUseFailure', exec.name).length > 0
    const eventName = hasFailureHooks ? 'PostToolUseFailure' : 'PostToolUse'
    const errorText = isError
      ? (typeof result?.error?.message === 'string' && result.error.message.trim()
        ? result.error.message
        : textOf({ content: result?.content }) || 'Tool execution failed')
      : undefined
    const hookPayload = {
      hook_event_name: eventName,
      session_id: sessionId,
      cwd,
      tool_name: exec.name,
      tool_input: exec.arguments,
      tool_use_id: exec.callId,
      ...(eventName === 'PostToolUseFailure' ? { error: errorText, is_interrupt: false } : {}),
      tool_response: {
        isError: result?.isError,
        content: result?.content,
        value: result?.value,
        error: result?.error,
      },
      dsh_profile: process.env.DSH_PROFILE,
    }

    let blocked = null
    const contexts = []
    const runs = []
    const results = await runHooks(config, eventName, exec.name, hookPayload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder(eventName, exec.name, sessionId),
    })
    for (const hookResult of results) {
      const label = hookLabel(hookResult.hook?.command)
      if (failureBlocks(hookResult.hook, hookResult, eventName)) {
        const reason = failureReason(hookResult, eventName, label)
        warn(`${eventName} hook failed for ${exec.name}: ${reason}`)
        if (blocked === null) blocked = reason
        runs.push(runEntry(hookResult, 'blocked', reason))
        continue
      }
      if (hookResult.timedOut) {
        warn(`${eventName} hook timed out for ${exec.name}`)
        runs.push(runEntry(hookResult, 'timeout', hookResult.stderr))
        continue
      }
      if (hookResult.code === null) {
        runs.push(runEntry(hookResult, 'error', hookResult.stderr))
        continue
      }
      if (hookResult.code === 2) {
        const reason = hookResult.stderr.trim() || `Blocked by ${eventName} hook for ${exec.name}`
        if (blocked === null) blocked = reason
        runs.push(runEntry(hookResult, 'blocked', reason))
        continue
      }
      if (hookResult.code !== 0) {
        runs.push(runEntry(hookResult, 'error', hookResult.stderr))
        continue
      }
      const invalid = outputInvalid(hookResult)
      const output = invalid ? null : parseHookOutput(hookResult.stdout)
      if (invalid || (hookResult.code !== 0 && !output)) {
        runs.push(runEntry(hookResult, 'error', hookResult.stderr || (invalid ? 'invalid JSON output' : undefined)))
        continue
      }
      const { decision, reason } = permissionDecision(output)
      if (decision === 'deny' || decision === 'block') {
        const blockReason = typeof reason === 'string' && reason.trim()
          ? reason
          : `Blocked by ${eventName} hook for ${exec.name}`
        if (blocked === null) blocked = blockReason
        runs.push(runEntry(hookResult, 'blocked', blockReason))
        continue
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

    if (blocked !== null) {
      recordHookEvent(hookEvents, sessionId, eventName, exec.name, startedAt, runs, 'blocked', blocked)
      return { kind: 'block', feedback: [{ type: 'text', text: blocked }] }
    }
    const outcome = summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, eventName, exec.name, startedAt, runs, outcome)
    const decision = await next()
    if (contexts.length === 0 || decision?.kind === 'block') return decision
    return {
      ...decision,
      additionalContexts: [
        ...(Array.isArray(decision?.additionalContexts) ? decision.additionalContexts : []),
        ...contexts,
      ],
    }
  })

  // PermissionRequest — claim DSH approval requests before the UI answerer.
  // Registered with `prepend` so a hook can allow/deny without prompting.
  ctx.on('approval/request', async (req, next) => {
    if (config?.enabled === false) return next()
    const agent = req?.agent
    const sessionId = sessionIdOf(agent)
    const cached = peekCall(req?.callId)
    const cwd = cached?.cwd ?? cwdOf(agent)
    const startedAt = Date.now()
    const hookPayload = {
      hook_event_name: 'PermissionRequest',
      session_id: sessionId,
      cwd,
      tool_name: req?.toolName,
      ...(cached && cached.arguments !== undefined ? { tool_input: cached.arguments } : {}),
      ...(req?.callId !== undefined ? { tool_use_id: req.callId } : {}),
      ...(req?.reason !== undefined ? { reason: req.reason } : {}),
      dsh_profile: process.env.DSH_PROFILE,
    }
    const results = await runHooks(config, 'PermissionRequest', req?.toolName, hookPayload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('PermissionRequest', req?.toolName, sessionId),
    })
    forgetCall(req?.callId)

    const runs = []
    let denied = false
    let denyReason
    let allowed = false
    for (const result of results) {
      const label = hookLabel(result.hook?.command)
      if (failureBlocks(result.hook, result, 'PermissionRequest')) {
        const reason = failureReason(result, 'PermissionRequest', label)
        warn(`PermissionRequest hook failed for ${req?.toolName}: ${reason}`)
        denied = true
        if (denyReason === undefined) denyReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.timedOut) {
        warn(`PermissionRequest hook timed out for ${req?.toolName}`)
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === null) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (result.code === 2) {
        // Claude Code does not read exit 2 as a PermissionRequest decision.
        runs.push(runEntry(result, 'error', result.stderr.trim() || 'exit 2 is not a PermissionRequest decision'))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const invalid = outputInvalid(result)
      const output = invalid ? null : parseHookOutput(result.stdout)
      if (invalid || (result.code !== 0 && !output)) {
        runs.push(runEntry(result, 'error', result.stderr || (invalid ? 'invalid JSON output' : undefined)))
        continue
      }
      const decision = output?.hookSpecificOutput?.decision ?? output?.decision
      const behavior = decision && typeof decision === 'object' ? decision.behavior : undefined
      if (behavior === 'deny') {
        const reason = typeof decision.message === 'string' && decision.message.trim()
          ? decision.message.trim()
          : `Denied by PermissionRequest hook for ${req?.toolName}`
        denied = true
        if (denyReason === undefined) denyReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (behavior === 'allow') {
        if (decision.updatedInput !== undefined) {
          warn('PermissionRequest updatedInput is not supported by DSH; allowing the original tool input')
        }
        allowed = true
        const note = typeof decision.message === 'string' && decision.message.trim() ? decision.message.trim() : undefined
        runs.push(runEntry(result, 'allowed', note))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      runs.push(runEntry(result, 'observed'))
    }

    const outcome = denied ? 'blocked' : allowed ? 'allowed' : summarizeOutcomes(runs, 'observed')
    recordHookEvent(
      hookEvents,
      sessionId,
      'PermissionRequest',
      req?.toolName,
      startedAt,
      runs,
      outcome,
      denied ? denyReason : undefined,
    )
    if (denied) return 'rejected'
    if (allowed) return 'allowed-once'
    return next()
  }, { prepend: true })

  // Stop — a hook can force another step with a steering message.
  const stopBlocked = new Map()
  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = sessionIdOf(agent)
    stopBlocked.delete(sessionId)
    onceTracker.clear(sessionId)
    clearSessionCalls(sessionId)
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
      dsh_profile: process.env.DSH_PROFILE,
    }

    const runs = []
    let blockReason = null
    const results = await runHooks(config, 'Stop', '*', payload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('Stop', `turn ${turn}`, sessionId),
    })
    for (const result of results) {
      if (result.timedOut) {
        warn('Stop hook timed out')
        runs.push(runEntry(result, 'timeout', result.stderr))
        continue
      }
      if (result.code === null) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      if (result.code === 2) {
        const reason = result.stderr.trim()
        if (!reason) {
          runs.push(runEntry(result, 'allowed'))
          continue
        }
        if (blockReason === null) blockReason = reason
        runs.push(runEntry(result, 'blocked', reason))
        continue
      }
      if (result.code !== 0) {
        runs.push(runEntry(result, 'error', result.stderr))
        continue
      }
      const invalid = outputInvalid(result)
      const output = invalid ? null : parseHookOutput(result.stdout)
      if (invalid || (result.code !== 0 && !output)) {
        runs.push(runEntry(result, 'error', result.stderr || (invalid ? 'invalid JSON output' : undefined)))
        continue
      }
      const reason = output?.decision === 'block' && typeof output.reason === 'string' ? output.reason.trim() : ''
      if (!reason) {
        runs.push(runEntry(result, result.code !== 0 ? 'error' : 'allowed', result.stderr))
        continue
      }
      if (blockReason === null) blockReason = reason
      runs.push(runEntry(result, 'blocked', reason))
    }

    let outcome = null
    let outcomeReason
    if (blockReason !== null) {
      if (active) {
        warn('Stop hook blocked twice for the same turn; allowing the stop to avoid a loop')
        stopBlocked.delete(sessionId)
        outcome = 'allowed'
        outcomeReason = 'Stop hook blocked twice; allowing the stop to avoid a loop'
      } else {
        stopBlocked.set(sessionId, turn)
        agent.steer(hookMessage(blockReason, 'notice'))
        outcome = 'blocked'
        outcomeReason = blockReason
      }
    }
    if (outcome === null) outcome = summarizeOutcomes(runs)
    recordHookEvent(hookEvents, sessionId, 'Stop', `turn ${turn}`, startedAt, runs, outcome, outcomeReason)
    if (outcome === 'blocked') return
    stopBlocked.delete(sessionId)
  })

  // SubagentStart — DSH's `subagent/start` is emit-only, so this is an observer.
  ctx.on('subagent/start', (info) => {
    if (config?.enabled === false) return
    const cwd = subagentCwd(ctx, info)
    const startedAt = Date.now()
    const subject = typeof info?.provider === 'string' && info.provider ? info.provider : undefined
    const payload = {
      hook_event_name: 'SubagentStart',
      session_id: info?.id,
      agent_id: info?.id,
      parent_session_id: info?.parentSessionId,
      agent_type: info?.provider,
      run_id: info?.runId,
      provider: info?.provider,
      local: info?.local,
      cwd,
      dsh_profile: process.env.DSH_PROFILE,
    }
    void runHooks(config, 'SubagentStart', subject ?? '*', payload, cwd, shell, {
      sessionId: info?.id,
      onceTracker,
      onAsyncResult: asyncRecorder('SubagentStart', subject, info?.id),
    })
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          info?.id,
          'SubagentStart',
          subject,
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((error) => warn(String(error)))
  })

  // SubagentStop — DSH's event is emit-only, so this is an observer.
  ctx.on('subagent/end', (info) => {
    if (config?.enabled === false) return
    const cwd = subagentCwd(ctx, info)
    const startedAt = Date.now()
    const subject = typeof info?.provider === 'string' && info.provider ? info.provider : undefined
    const payload = {
      hook_event_name: 'SubagentStop',
      session_id: info?.id,
      agent_id: info?.id,
      parent_session_id: info?.parentSessionId,
      agent_type: info?.provider,
      run_id: info?.runId,
      provider: info?.provider,
      local: info?.local,
      cwd,
      stop_reason: info?.stopReason,
      last_assistant_message: Array.isArray(info?.lastAssistantMessage) ? info.lastAssistantMessage : undefined,
      dsh_profile: process.env.DSH_PROFILE,
    }
    const pending = runHooks(config, 'SubagentStop', subject ?? '*', payload, cwd, shell, {
      sessionId: info?.id,
      onceTracker,
      onAsyncResult: asyncRecorder('SubagentStop', typeof info?.stopReason === 'string' ? info.stopReason : undefined, info?.id),
    })
    onceTracker.clear(info?.id)
    pending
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
      dsh_profile: process.env.DSH_PROFILE,
    }
    void runHooks(config, 'PreCompact', trigger, payload, cwd, shell, {
      sessionId: payload.session_id,
      onceTracker,
      onAsyncResult: asyncRecorder('PreCompact', trigger, payload.session_id),
    })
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
      dsh_profile: process.env.DSH_PROFILE,
    }
    const pending = runHooks(config, 'SessionEnd', '*', payload, cwd, shell, {
      sessionId: payload.session_id,
      onceTracker,
      onAsyncResult: asyncRecorder('SessionEnd', 'disposed', payload.session_id),
    })
    onceTracker.clear(payload.session_id)
    clearSessionCalls(payload.session_id)
    pending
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
      dsh_profile: process.env.DSH_PROFILE,
    }
    void runHooks(config, 'Notification', '*', payload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('Notification', undefined, sessionId),
    })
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
