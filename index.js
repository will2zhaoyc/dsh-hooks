import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { createAuditLog, isAuditCursor } from './lib/audit-log.js'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 256 * 1024
const MAX_EVENTS_PER_SESSION = 200
const MAX_TRACKED_SESSIONS = 100
const MAX_TRACKED_CALLS = 200
const MAX_ONCE_SESSIONS = 200
const MAX_STORED_TEXT = 400
const MAX_REPLACEMENT_BLOCKS = 64
const DEFAULT_AUDIT_MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_AUDIT_MAX_TOTAL_BYTES = 100 * 1024 * 1024
const STREAM_HEARTBEAT_MS = 20_000
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')
const HOOK_OUTCOMES = new Set([
  'allowed',
  'blocked',
  'asked',
  'context',
  'replaced',
  'timeout',
  'error',
  'observed',
])
const KNOWN_HOOK_EVENTS = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'SessionEnd',
  'Notification',
])

export const Config = Schema.object({
  enabled: Schema.boolean().default(true)
    .description('Set false to skip hooks, env, systemPrompt, notifications, and the event panel.')
    .volatile(),
  hooks: Schema.dict(Schema.array(Schema.any())).default({})
    .description('Claude Code-shaped hooks keyed by hook event name.')
    .volatile(),
  env: Schema.dict(Schema.string()).default({})
    .description('Extra environment variables written only when the Host has not set them; restored on dispose.'),
  systemPrompt: Schema.string().default('')
    .description('Inline always-on system prompt text; empty adds no section.')
    .volatile(),
  systemPromptOrder: Schema.number().default(995)
    .description('Order of the inline systemPrompt section.'),
  idleNotification: Schema.object({
    enabled: Schema.boolean().default(false),
    delaySeconds: Schema.number().default(60),
  }).default({})
    .description('Emit Notification (notification_type "idle_prompt") after the agent stays idle for delaySeconds.'),
  audit: Schema.object({
    enabled: Schema.boolean().default(false),
    path: Schema.string().default(''),
    retentionDays: Schema.number().default(30),
    maxFileBytes: Schema.number().default(DEFAULT_AUDIT_MAX_FILE_BYTES),
    maxTotalBytes: Schema.number().default(DEFAULT_AUDIT_MAX_TOTAL_BYTES),
    includeReason: Schema.boolean().default(true),
  }).default({})
    .description('Opt-in persistent JSONL audit log for hook events under the DSH state directory.'),
})

/** DSH config editor volatile fields pass live references; read their current value. */
function configValue(value) {
  if (
    value
    && typeof value === 'object'
    && typeof value.get === 'function'
    && Object.prototype.hasOwnProperty.call(value, VOLATILE_WRITE)
  ) return value.get()
  return value
}

function configEnabled(config) {
  return configValue(config?.enabled) !== false
}

function configHooks(config) {
  return configValue(config?.hooks)
}

function configSystemPrompt(config) {
  const value = configValue(config?.systemPrompt)
  return typeof value === 'string' ? value : ''
}

/** Resolve the launched profile from the launcher-owned context, not shell-only env. */
function resolveProfileName(ctx) {
  let profileContext
  try {
    profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined
  } catch {
    profileContext = undefined
  }
  if (profileContext && typeof profileContext.name === 'string' && profileContext.name.trim()) {
    return profileContext.name.trim()
  }
  return typeof process.env.DSH_PROFILE === 'string' && process.env.DSH_PROFILE.trim()
    ? process.env.DSH_PROFILE.trim()
    : undefined
}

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
  const entries = configHooks(config)?.[event]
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

/**
 * Structured warnings/errors for a hooks object. Paths point at the offending
 * entry so callers can report actionable configuration diagnostics.
 */
export function collectHookHints(hooks) {
  const hints = []
  if (hooks === undefined) return hints
  if (hooks === null) {
    hints.push({ path: 'config.hooks', message: 'must be an object keyed by event name', severity: 'error' })
    return hints
  }
  if (typeof hooks !== 'object' || Array.isArray(hooks)) {
    hints.push({ path: 'config.hooks', message: 'must be an object keyed by event name', severity: 'error' })
    return hints
  }
  for (const [event, entries] of Object.entries(hooks)) {
    if (!KNOWN_HOOK_EVENTS.has(event)) {
      hints.push({ path: `hooks.${event}`, message: 'is not a known hook event', severity: 'warning' })
    }
    if (!Array.isArray(entries)) {
      hints.push({ path: `hooks.${event}`, message: 'must be an array of matcher groups', severity: 'error' })
      continue
    }
    const seen = new Set()
    entries.forEach((entry, index) => {
      const where = `hooks.${event}[${index}]`
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        hints.push({ path: where, message: 'must be an object with matcher and hooks', severity: 'error' })
        return
      }
      if (entry.matcher !== undefined && typeof entry.matcher !== 'string') {
        hints.push({ path: `${where}.matcher`, message: 'must be a string', severity: 'error' })
      } else if (typeof entry.matcher === 'string' && entry.matcher !== '' && entry.matcher !== '*') {
        try {
          new RegExp(entry.matcher)
        } catch {
          hints.push({ path: `${where}.matcher`, message: 'is not a valid regular expression', severity: 'error' })
        }
      }
      if (!Array.isArray(entry.hooks)) {
        hints.push({ path: `${where}.hooks`, message: 'must be an array', severity: 'error' })
        return
      }
      entry.hooks.forEach((hook, hookIndex) => {
        const at = `${where}.hooks[${hookIndex}]`
        if (!hook || typeof hook !== 'object' || Array.isArray(hook)) {
          hints.push({ path: at, message: 'must be an object', severity: 'error' })
          return
        }
        if (hook.type !== 'command') {
          hints.push({
            path: `${at}.type`,
            message: `type "${String(hook.type)}" is not supported; only "command" runs`,
            severity: 'error',
          })
          return
        }
        if (typeof hook.command !== 'string' || !hook.command.trim()) {
          hints.push({ path: `${at}.command`, message: 'must be a non-empty string', severity: 'error' })
        }
        if (hook.timeout !== undefined) {
          const seconds = Number(hook.timeout)
          if (!Number.isFinite(seconds) || seconds <= 0 || typeof hook.timeout !== 'number') {
            hints.push({ path: `${at}.timeout`, message: 'must be a positive number of seconds', severity: 'error' })
          } else if (seconds * 1000 > MAX_TIMEOUT_MS) {
            hints.push({ path: `${at}.timeout`, message: 'exceeds the 600-second cap and will be clamped', severity: 'warning' })
          }
        }
        if (hook.timeoutMs !== undefined) {
          const ms = Number(hook.timeoutMs)
          if (!Number.isFinite(ms) || ms <= 0 || typeof hook.timeoutMs !== 'number') {
            hints.push({ path: `${at}.timeoutMs`, message: 'must be a positive number of milliseconds', severity: 'error' })
          } else if (ms > MAX_TIMEOUT_MS) {
            hints.push({ path: `${at}.timeoutMs`, message: 'exceeds the 600000 ms cap and will be clamped', severity: 'warning' })
          }
        }
        if (hook.onFailure !== undefined && hook.onFailure !== 'continue' && hook.onFailure !== 'block') {
          hints.push({ path: `${at}.onFailure`, message: 'must be "continue" or "block"', severity: 'error' })
        }
        if (hook.async !== undefined && typeof hook.async !== 'boolean') {
          hints.push({ path: `${at}.async`, message: 'must be a boolean', severity: 'error' })
        }
        if (hook.once !== undefined && typeof hook.once !== 'boolean') {
          hints.push({ path: `${at}.once`, message: 'must be a boolean', severity: 'error' })
        }
        if (typeof hook.command === 'string' && hook.command.trim()) {
          const key = hookIdentity(hook)
          if (seen.has(key)) {
            hints.push({ path: at, message: 'duplicates an earlier hook handler in this event', severity: 'warning' })
          } else {
            seen.add(key)
          }
        }
      })
    })
  }
  return hints
}

/** Human-readable warnings for malformed hook configuration entries. */
export function hookConfigWarnings(config) {
  const hooks = configHooks(config)
  if (hooks === null) return []
  return collectHookHints(hooks).map((hint) => `${hint.path} ${hint.message}`)
}

/** Structured validation result for host integrations and tooling. */
export function validateHookConfig(hooks) {
  const hints = collectHookHints(hooks)
  return { valid: !hints.some((hint) => hint.severity === 'error'), hints }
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

/** Read a DSH-extension PostToolUse `hookSpecificOutput.content` replacement. */
function replacementContent(output) {
  const specific = output?.hookSpecificOutput
  if (!specific || typeof specific !== 'object' || !Object.prototype.hasOwnProperty.call(specific, 'content')) {
    return { present: false }
  }
  const value = specific.content
  if (typeof value === 'string') {
    if (!value.length) {
      return { present: true, error: 'hookSpecificOutput.content must be a non-empty string or content block array' }
    }
    return { present: true, content: [{ type: 'text', text: value }] }
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REPLACEMENT_BLOCKS) {
    return { present: true, error: 'hookSpecificOutput.content must be a non-empty string or content block array' }
  }
  const blocks = []
  for (const block of value) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      return { present: true, error: 'hookSpecificOutput.content blocks must be objects with a type' }
    }
    if (typeof block.type !== 'string' || !block.type) {
      return { present: true, error: 'hookSpecificOutput.content blocks must be objects with a type' }
    }
    if (block.type === 'text' && typeof block.text !== 'string') {
      return { present: true, error: 'hookSpecificOutput.content text blocks need a string text field' }
    }
    blocks.push(block)
  }
  return { present: true, content: blocks }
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
    replaced: 0,
    timeout: 0,
    error: 0,
    observed: 0,
  }
}

function countEvents(events) {
  const counts = emptyOutcomeCounts()
  for (const event of events) {
    if (Object.prototype.hasOwnProperty.call(counts, event.outcome)) counts[event.outcome] += 1
  }
  return counts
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
  const onRecord = typeof options.onRecord === 'function' ? options.onRecord : undefined
  const sessions = new Map()
  const listeners = new Map()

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

    const counts = countEvents(state.events)
    const update = {
      sessionId,
      event,
      total: state.total,
      retained: state.events.length,
      revision: state.revision,
      counts,
    }
    const sessionListeners = listeners.get(sessionId)
    if (sessionListeners) {
      for (const listener of [...sessionListeners]) {
        try {
          listener(update)
        } catch {
          // A broken subscriber must not break hook recording.
        }
      }
    }
    if (onRecord) {
      try {
        onRecord(sessionId, event)
      } catch (error) {
        warn(`audit record failed: ${String(error)}`)
      }
    }
    return event
  }

  function snapshot(sessionId, limit = 50) {
    const state = sessions.get(sessionId)
    if (!state) return { total: 0, retained: 0, revision: 0, counts: emptyOutcomeCounts(), events: [] }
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
      counts: countEvents(state.events),
      events: state.events.slice(-cappedLimit).reverse(),
    }
  }

  function subscribe(sessionId, listener) {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof listener !== 'function') {
      return () => {}
    }
    let set = listeners.get(sessionId)
    if (!set) {
      set = new Set()
      listeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
      const current = listeners.get(sessionId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) listeners.delete(sessionId)
    }
  }

  function clear(sessionId) {
    sessions.delete(sessionId)
  }

  function dispose() {
    sessions.clear()
    listeners.clear()
  }

  return { record, snapshot, subscribe, clear, dispose }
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
  for (const outcome of ['blocked', 'asked', 'timeout', 'error', 'replaced', 'context', 'observed']) {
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

function parseSessionRequest(request) {
  const url = new URL(request.url)
  const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
  if (!sessionId || sessionId.length > 256) {
    return {
      response: jsonResponse({
        ok: false,
        error: { code: 'dsh-hooks/bad-request', message: 'sessionId is required' },
      }, 400),
    }
  }
  const requestedLimit = Number(url.searchParams.get('limit'))
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), MAX_EVENTS_PER_SESSION)
    : 50
  return { sessionId, limit }
}

/** HTTP resource backing the Session panel's hook event list. */
export function handleSessionEventsRequest(request, eventLog) {
  const parsed = parseSessionRequest(request)
  if (parsed.response) return parsed.response
  return jsonResponse({
    ok: true,
    sessionId: parsed.sessionId,
    ...eventLog.snapshot(parsed.sessionId, parsed.limit),
  })
}

/** Event-stream resource pushing hook event snapshots and updates to the Session panel. */
export function handleSessionEventsStreamRequest(request, eventLog, options = {}) {
  const parsed = parseSessionRequest(request)
  if (parsed.response) return parsed.response
  const { sessionId, limit } = parsed
  const heartbeatMs = Number.isFinite(options.heartbeatMs) && options.heartbeatMs > 0
    ? Math.max(1, Math.floor(options.heartbeatMs))
    : STREAM_HEARTBEAT_MS
  const encoder = new TextEncoder()
  let closeStream = () => {}

  const stream = new ReadableStream({
    start(controller) {
      let closed = false
      let unsubscribe = () => {}
      let timer
      const abortSignals = []
      const onAbort = () => closeStream()
      const close = () => {
        if (closed) return
        closed = true
        if (timer !== undefined) clearInterval(timer)
        try {
          unsubscribe()
        } catch {
          // ignore cleanup errors
        }
        for (const signal of abortSignals) {
          try {
            signal.removeEventListener?.('abort', onAbort)
          } catch {
            // ignore cleanup errors
          }
        }
        abortSignals.length = 0
        try {
          controller.close()
        } catch {
          // already closed or cancelled
        }
      }
      const write = (chunk) => {
        if (closed) return false
        try {
          controller.enqueue(encoder.encode(chunk))
          if (controller.desiredSize !== null && controller.desiredSize <= -64) {
            close()
            return false
          }
          return true
        } catch {
          close()
          return false
        }
      }
      const sendEvent = (name, payload) => write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
      closeStream = close

      const snapshotPayload = {
        ok: true,
        sessionId,
        ...eventLog.snapshot(sessionId, limit),
      }
      if (!sendEvent('snapshot', snapshotPayload)) return
      unsubscribe = eventLog.subscribe(sessionId, (update) => {
        if (closed) return
        sendEvent('update', {
          ok: true,
          sessionId: update.sessionId,
          event: update.event,
          total: update.total,
          retained: update.retained,
          revision: update.revision,
          counts: update.counts,
        })
      })
      const watchSignal = (signal) => {
        if (!signal) return true
        if (signal.aborted) {
          close()
          return false
        }
        signal.addEventListener('abort', onAbort, { once: true })
        abortSignals.push(signal)
        return true
      }
      // Closing the plugin-owned lifetime signal ends streams that were
      // already returned before route deregistration can reach them.
      if (!watchSignal(request.signal) || !watchSignal(options.signal)) return
      timer = setInterval(() => {
        write(': ping\n\n')
      }, heartbeatMs)
      if (typeof timer?.unref === 'function') timer.unref()
    },
    cancel() {
      closeStream()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}

/** GET /api/dsh-hooks/audit — owner-only paginated read of the persisted audit log. */
export async function handleAuditRequest(request, auditLog) {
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
    ? Math.min(Math.floor(requestedLimit), 200)
    : 50
  const cursorRaw = url.searchParams.get('cursor')
  const beforeRaw = url.searchParams.get('before')
  let cursor
  let before
  if (cursorRaw !== null && cursorRaw.trim() !== '') {
    cursor = cursorRaw.trim()
  } else if (beforeRaw !== null && beforeRaw.trim() !== '') {
    const value = beforeRaw.trim()
    const numeric = Number(value)
    if (Number.isFinite(numeric)) before = numeric
    else cursor = value
  }
  if (cursor !== undefined && !isAuditCursor(cursor)) {
    return jsonResponse({
      ok: false,
      error: { code: 'dsh-hooks/bad-request', message: 'cursor is invalid' },
    }, 400)
  }
  if (!auditLog || auditLog.enabled !== true) {
    return jsonResponse({ ok: true, enabled: false, sessionId, entries: [], hasMore: false })
  }
  const result = await auditLog.query({
    sessionId,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(before !== undefined ? { before } : {}),
  })
  return jsonResponse({ ok: true, enabled: true, sessionId, ...result })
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
      if (!configEnabled(config)) return ''
      return configSystemPrompt(config).trim()
    },
    interpolate: false,
  })
}

export const name = 'dsh-hooks'
export const inject = ['tools', 'systemPrompt', 'shell']

export function apply(ctx, config = {}) {
  const shell = ctx.shell
  const profile = resolveProfileName(ctx)
  const auditConfig = config?.audit && typeof config.audit === 'object' ? config.audit : {}
  const auditLog = createAuditLog({ config: auditConfig, profile, warn })
  const hookEvents = createHookEventLog({
    onRecord: (sessionId, event) => auditLog.record(sessionId, event),
  })
  const onceTracker = createOnceTracker()
  const recentCalls = new Map()
  const idleTimers = new Map()
  const streams = new AbortController()
  let envCleanup

  for (const message of hookConfigWarnings(config)) warn(message)

  const syncEnv = () => {
    if (configEnabled(config)) {
      if (envCleanup === undefined) envCleanup = installEnv(config)
    } else if (envCleanup !== undefined) {
      envCleanup()
      envCleanup = undefined
    }
  }
  syncEnv()
  ctx.on('loader/volatile-update', syncEnv)

  ctx.effect(() => () => {
    for (const timer of idleTimers.values()) clearTimeout(timer)
    idleTimers.clear()
    if (envCleanup !== undefined) {
      envCleanup()
      envCleanup = undefined
    }
    try {
      streams.abort()
    } catch {
      // dispose must not break plugin teardown
    }
    try {
      hookEvents.dispose()
    } catch {
      // dispose must not break plugin teardown
    }
    try {
      void Promise.resolve(auditLog.dispose()).catch(() => {})
    } catch {
      // dispose must not break plugin teardown
    }
  })
  try {
    void Promise.resolve(auditLog.prune?.()).catch(() => {})
  } catch {
    // prune is best effort
  }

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

  function clearIdleTimer(sessionId) {
    const timer = idleTimers.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      idleTimers.delete(sessionId)
    }
  }

  function emitNotification({
    agent,
    sessionId,
    cwd,
    notificationType,
    title,
    message,
    extra = {},
  }) {
    if (!configEnabled(config)) return
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'Notification',
      session_id: sessionId,
      cwd,
      notification_type: notificationType,
      title,
      message,
      ...extra,
      dsh_profile: profile,
    }
    void runHooks(config, 'Notification', notificationType, payload, cwd, shell, {
      sessionId,
      onceTracker,
      onAsyncResult: asyncRecorder('Notification', notificationType, sessionId),
    })
      .then((results) => {
        const runs = observerRuns(results)
        recordHookEvent(
          hookEvents,
          sessionId,
          'Notification',
          notificationType,
          startedAt,
          runs,
          summarizeOutcomes(runs, 'observed'),
        )
      })
      .catch((error) => warn(String(error)))
  }

  // The prompt getter follows the volatile enabled flag. Registering the
  // section once avoids the disabled-at-apply blind spot while still
  // contributing nothing when hooks are disabled.
  ctx.effect(() => installSystemPrompt(ctx, config))

  // The browser Session panel reads per-session hook outcomes through these
  // authenticated exact routes. `connection` is optional: CLI profiles keep
  // working without a browser surface.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/dsh-hooks/session',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => Promise.resolve(handleSessionEventsRequest(request, hookEvents)),
      }))
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/dsh-hooks/session/stream',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => Promise.resolve(handleSessionEventsStreamRequest(request, hookEvents, {
          signal: streams.signal,
        })),
      }))
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/dsh-hooks/audit',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => handleAuditRequest(request, auditLog),
      }))
    })
  }

  // SessionStart — DSH's `agent/created` runs before the first turn.
  ctx.on('agent/created', async ({ agent, source }) => {
    if (!configEnabled(config)) return
    const cwd = cwdOf(agent)
    const sessionId = sessionIdOf(agent)
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'SessionStart',
      session_id: sessionId,
      cwd,
      source,
      dsh_profile: profile,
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
    clearIdleTimer(sessionIdOf(payload.agent))
    if (!configEnabled(config)) return next()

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
    if (!configEnabled(config)) return next()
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
      dsh_profile: profile,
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
    if (!configEnabled(config)) return next()
    const cwd = execCwd(exec)
    const sessionId = sessionIdOf(exec.agent)
    const startedAt = Date.now()
    forgetCall(exec.callId)
    const isError = result?.isError === true
    const upstreamHookDenial = isError && result?.error?.info?.name === 'HookDeniedError'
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
      dsh_profile: profile,
    }

    let blocked = null
    const contexts = []
    let replaceContent = null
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
      const replacement = replacementContent(output)
      if (replacement.error) {
        if (hookResult.hook?.onFailure === 'block') {
          if (blocked === null) blocked = replacement.error
          runs.push(runEntry(hookResult, 'blocked', replacement.error))
        } else {
          warn(`${eventName} hook returned invalid content replacement for ${exec.name}: ${replacement.error}`)
          runs.push(runEntry(hookResult, 'error', replacement.error))
        }
        continue
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      const hasContext = typeof context === 'string' && context.trim().length > 0
      if (hasContext) contexts.push(hookMessage(context, 'notice'))
      if (replacement.present) {
        if (upstreamHookDenial) {
          // A PreToolUse denial is still a failed result. Keep a later hook's
          // content replacement from hiding the corrective text.
          runs.push(runEntry(
            hookResult,
            hasContext ? 'context' : 'observed',
            'replacement skipped for upstream HookDeniedError',
          ))
        } else {
          if (replaceContent === null) replaceContent = replacement.content
          runs.push(runEntry(hookResult, 'replaced'))
        }
      } else if (hasContext) {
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
    if (decision?.kind === 'block') return decision
    const downstreamContexts = Array.isArray(decision?.additionalContexts) ? decision.additionalContexts : []
    if (replaceContent !== null) {
      const base = decision && typeof decision === 'object' && decision.kind === 'accept'
        ? decision
        : { kind: 'accept' }
      const { value: _droppedValue, ...rest } = base
      const additionalContexts = [...downstreamContexts, ...contexts]
      return {
        ...rest,
        kind: 'accept',
        content: replaceContent,
        ...(additionalContexts.length > 0 ? { additionalContexts } : {}),
      }
    }
    if (contexts.length === 0) return decision
    return {
      ...decision,
      additionalContexts: [...downstreamContexts, ...contexts],
    }
  })

  // PermissionRequest — claim DSH approval requests before the UI answerer.
  // Registered with `prepend` so a hook can allow/deny without prompting.
  ctx.on('approval/request', async (req, next) => {
    if (!configEnabled(config)) return next()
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
      dsh_profile: profile,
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
    emitNotification({
      agent,
      sessionId,
      cwd,
      notificationType: 'permission_prompt',
      title: `Approval requested: ${req?.toolName ?? 'tool'}`,
      message: typeof req?.reason === 'string' && req.reason.trim()
        ? req.reason.trim()
        : `Tool "${req?.toolName ?? 'tool'}" requires approval`,
      extra: {
        ...(req?.toolName !== undefined ? { tool_name: req.toolName } : {}),
        ...(req?.callId !== undefined ? { tool_use_id: req.callId } : {}),
        ...(req?.reason !== undefined ? { reason: req.reason } : {}),
      },
    })
    return next()
  }, { prepend: true })

  // User-question dialog — observe ask_user_question requests without claiming
  // them. Prepend so the built-in remote answerer cannot shadow the observer.
  ctx.on('user-questions/request', (request, next) => {
    const agent = request?.agent
    const sessionId = sessionIdOf(agent)
    if (sessionId) clearIdleTimer(sessionId)
    if (configEnabled(config)) {
      const questions = Array.isArray(request?.questions) ? request.questions : []
      const first = questions[0]
      const title = typeof first?.header === 'string' && first.header.trim()
        ? first.header.trim()
        : 'Question'
      const message = questions
        .map((item) => (typeof item?.question === 'string' ? item.question.trim() : ''))
        .filter(Boolean)
        .join(' / ') || 'User input requested'
      emitNotification({
        agent,
        sessionId,
        cwd: cwdOf(agent),
        notificationType: 'question',
        title,
        message,
        extra: {
          question_count: questions.length,
          ...(request?.wait?.callId !== undefined ? { tool_use_id: request.wait.callId } : {}),
        },
      })
    }
    return next()
  }, { prepend: true })

  // Stop — a hook can force another step with a steering message.
  const stopBlocked = new Map()
  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = sessionIdOf(agent)
    clearIdleTimer(sessionId)
    stopBlocked.delete(sessionId)
    onceTracker.clear(sessionId)
    clearSessionCalls(sessionId)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    const sessionId = sessionIdOf(agent)
    if (!sessionId) return
    if (status !== 'idle') {
      clearIdleTimer(sessionId)
      return
    }
    if (!configEnabled(config)) return
    const idle = config?.idleNotification && typeof config.idleNotification === 'object'
      ? config.idleNotification
      : {}
    if (idle.enabled !== true) return
    const seconds = Number(idle.delaySeconds)
    const delayMs = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 60_000
    clearIdleTimer(sessionId)
    const timer = setTimeout(() => {
      idleTimers.delete(sessionId)
      if (agent?.status && agent.status !== 'idle') return
      emitNotification({
        agent,
        sessionId,
        cwd: cwdOf(agent),
        notificationType: 'idle_prompt',
        title: 'Waiting for input',
        message: 'The agent is idle and waiting for your input.',
      })
    }, delayMs)
    if (typeof timer?.unref === 'function') timer.unref()
    idleTimers.set(sessionId, timer)
  })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    if (!configEnabled(config)) return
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
      dsh_profile: profile,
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
    if (!configEnabled(config)) return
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
      dsh_profile: profile,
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
    if (!configEnabled(config)) return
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
      dsh_profile: profile,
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
    if (!configEnabled(config)) return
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
      dsh_profile: profile,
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
    if (!configEnabled(config)) return
    const cwd = session?.header?.cwd ?? process.cwd()
    const startedAt = Date.now()
    const payload = {
      hook_event_name: 'SessionEnd',
      session_id: session?.id ?? session?.header?.id,
      cwd,
      reason: 'disposed',
      dsh_profile: profile,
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

  // Notification — agent errors plus approval, question, and idle prompts.
  ctx.on('agent/error', ({ agent, turn, step, error }) => {
    const sessionId = sessionIdOf(agent)
    if (sessionId) clearIdleTimer(sessionId)
    emitNotification({
      agent,
      sessionId,
      cwd: cwdOf(agent),
      notificationType: 'error',
      title: 'Agent error',
      message: error instanceof Error ? error.message : String(error),
      extra: { turn, step },
    })
  })
}
