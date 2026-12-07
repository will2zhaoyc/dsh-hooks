import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

const DEFAULT_CONFIG = '~/.dsh/hooks.json'
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 256 * 1024

let configCache = { path: '', key: '', config: null }

/** Expand only a leading `~`; leave all other values untouched. */
function expandHome(value) {
  if (typeof value !== 'string') return value
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return resolve(homedir(), value.slice(2))
  return value
}

function configPath() {
  return expandHome(process.env.DSH_HOOKS_CONFIG || DEFAULT_CONFIG)
}

/** Read the user's hooks.json, cached by mtime/size so edits apply on the next event. */
function loadConfig() {
  const file = configPath()
  try {
    const stat = statSync(file)
    const key = `${file}:${stat.mtimeMs}:${stat.size}`
    if (configCache.key === key) return configCache.config
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') throw new TypeError('hooks config must be an object')
    configCache = { path: file, key, config: parsed }
    return parsed
  } catch {
    return configCache.path === file ? configCache.config : null
  }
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

/** Run one command hook with JSON on stdin and bounded output. */
export function runHook(hook, payload, cwd) {
  return new Promise(resolvePromise => {
    const timeoutMs = hookTimeoutMs(hook)
    let child
    try {
      child = spawn(hook.command, {
        shell: '/bin/bash',
        cwd: safeCwd(cwd),
        env: { ...process.env, DSH_HOOKS: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolvePromise({ code: null, stdout: '', stderr: String(error), timedOut: false })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr, timedOut })
    }

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      stderr += String(error)
      finish(null)
    })
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => {
      // A hook that exits without reading stdin can close the pipe first.
    })
    try {
      child.stdin.end(JSON.stringify(payload ?? {}))
    } catch {
      try {
        child.stdin.end('{}')
      } catch {
        // The child may have exited already; close/error settles the promise.
      }
    }
  })
}

async function runHooks(config, event, matchValue, payload, cwd) {
  const results = []
  for (const hook of hookCommandsFor(config, event, matchValue)) {
    results.push(await runHook(hook, payload, cwd))
  }
  return results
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

function installSystemPrompt(ctx) {
  const configuredOrder = Number(loadConfig()?.systemPromptOrder)
  return ctx.systemPrompt.section({
    name: 'dsh-hooks:system-prompt',
    order: Number.isFinite(configuredOrder) ? configuredOrder : 995,
    text: () => {
      const config = loadConfig()
      if (!config || config.enabled === false) return ''
      const configured = config.systemPromptFile
      if (typeof configured !== 'string' || !configured.trim()) return ''
      try {
        return readFileSync(expandHome(configured), 'utf8').trim()
      } catch {
        return ''
      }
    },
    interpolate: false,
  })
}

export const name = 'dsh-hooks'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx) {
  const initial = loadConfig()
  if (initial?.enabled !== false) {
    ctx.effect(() => installEnv(initial))
    ctx.effect(() => installSystemPrompt(ctx))
  }

  // SessionStart — DSH's `agent/created` runs before the first turn.
  ctx.on('agent/created', async ({ agent, source }) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const cwd = cwdOf(agent)
    const payload = {
      hook_event_name: 'SessionStart',
      session_id: sessionIdOf(agent),
      cwd,
      source,
      dsh_profile: process.env.DSH_PROFILE,
    }
    const results = await runHooks(config, 'SessionStart', source, payload, cwd)
    for (const result of results) {
      if (result.timedOut) {
        warn(`SessionStart hook timed out: ${result.stderr}`)
        continue
      }
      if (result.code === 2) {
        warn(`SessionStart hook blocked: ${result.stderr.trim()}`)
        continue
      }
      const context = parseHookOutput(result.stdout)?.hookSpecificOutput?.additionalContext
      if (typeof context === 'string' && context.trim()) agent.inject(hookMessage(context))
    }
  })

  // UserPromptSubmit — run only for real user messages, not hook-injected context.
  ctx.on('agent/pre-step', async (payload, next) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return next()

    const userMessages = payload.messages.filter(
      (message) => message?.source?.kind === 'user' && message.source.dshHooks !== true,
    )
    const prompt = userMessages.map(textOf).join('\n\n').trim()
    if (!prompt) return next()

    const cwd = cwdOf(payload.agent)
    const hookPayload = {
      hook_event_name: 'UserPromptSubmit',
      session_id: sessionIdOf(payload.agent),
      cwd,
      prompt,
      turn: payload.turn,
      step: payload.step,
    }
    const contexts = []
    for (const result of await runHooks(config, 'UserPromptSubmit', '*', hookPayload, cwd)) {
      if (result.timedOut) {
        warn('UserPromptSubmit hook timed out')
        continue
      }
      if (result.code === 2) {
        warn(`UserPromptSubmit hook blocked: ${result.stderr.trim()}`)
        return { kind: 'reject' }
      }
      const output = parseHookOutput(result.stdout)
      if (output?.decision === 'block') {
        warn(`UserPromptSubmit hook blocked: ${output.reason ?? 'no reason'}`)
        return { kind: 'reject' }
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      if (typeof context === 'string' && context.trim()) contexts.push(hookMessage(context))
    }

    const decision = await next()
    if (contexts.length === 0 || decision.kind === 'reject') return decision
    return { ...decision, messages: [...decision.messages, ...contexts] }
  })

  // PreToolUse — deny/ask before dispatch.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return next()
    const cwd = execCwd(exec)
    const hookPayload = {
      hook_event_name: 'PreToolUse',
      session_id: sessionIdOf(exec.agent),
      cwd,
      tool_name: exec.name,
      tool_input: exec.arguments,
      tool_use_id: exec.callId,
    }

    for (const result of await runHooks(config, 'PreToolUse', exec.name, hookPayload, cwd)) {
      if (result.timedOut) {
        warn(`PreToolUse hook timed out for ${exec.name}`)
        continue
      }
      if (result.code === 2) {
        return {
          kind: 'deny',
          reason: result.stderr.trim() || `Blocked by PreToolUse hook for ${exec.name}`,
          info: { name: 'HookDeniedError', code: 'HOOK_DENIED' },
        }
      }
      if (result.code !== 0 && result.code !== null) {
        warn(`PreToolUse hook failed for ${exec.name}: ${result.stderr.trim()}`)
        continue
      }
      const { decision, reason } = permissionDecision(parseHookOutput(result.stdout))
      if (decision === 'deny' || decision === 'block') {
        return {
          kind: 'deny',
          reason: typeof reason === 'string' && reason.trim() ? reason : `Blocked by PreToolUse hook for ${exec.name}`,
          info: { name: 'HookDeniedError', code: 'HOOK_DENIED' },
        }
      }
      if (decision === 'ask') {
        return {
          kind: 'ask',
          reason: typeof reason === 'string' && reason.trim() ? reason : `PreToolUse hook requests approval for ${exec.name}`,
        }
      }
    }
    return next()
  })

  // PostToolUse — block the result or attach corrective context.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return next()
    const cwd = execCwd(exec)
    const hookPayload = {
      hook_event_name: 'PostToolUse',
      session_id: sessionIdOf(exec.agent),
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
    for (const hookResult of await runHooks(config, 'PostToolUse', exec.name, hookPayload, cwd)) {
      if (hookResult.timedOut) {
        warn(`PostToolUse hook timed out for ${exec.name}`)
        continue
      }
      if (hookResult.code === 2) {
        blocked = hookResult.stderr.trim() || `Blocked by PostToolUse hook for ${exec.name}`
        break
      }
      const output = parseHookOutput(hookResult.stdout)
      const { decision, reason } = permissionDecision(output)
      if (decision === 'deny' || decision === 'block') {
        blocked = typeof reason === 'string' && reason.trim() ? reason : `Blocked by PostToolUse hook for ${exec.name}`
        break
      }
      const context = output?.hookSpecificOutput?.additionalContext ?? output?.additionalContext
      if (typeof context === 'string' && context.trim()) contexts.push(hookMessage(context, 'notice'))
    }

    if (blocked) return { kind: 'block', feedback: [{ type: 'text', text: blocked }] }
    if (contexts.length > 0) return { kind: 'accept', additionalContexts: contexts }
    return next()
  })

  // Stop — a hook can force another step with a steering message.
  const stopBlocked = new Map()
  ctx.on('agent/disposed', ({ agent }) => {
    stopBlocked.delete(sessionIdOf(agent))
  })
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const sessionId = sessionIdOf(agent)
    const active = stopBlocked.get(sessionId) === turn
    const cwd = cwdOf(agent)
    const payload = {
      hook_event_name: 'Stop',
      session_id: sessionId,
      cwd,
      turn,
      stop_hook_active: active,
    }

    for (const result of await runHooks(config, 'Stop', '*', payload, cwd)) {
      if (result.timedOut) {
        warn('Stop hook timed out')
        continue
      }
      let reason = ''
      if (result.code === 2) reason = result.stderr.trim()
      else {
        const output = parseHookOutput(result.stdout)
        if (output?.decision === 'block') reason = typeof output.reason === 'string' ? output.reason.trim() : ''
      }
      if (!reason) continue
      if (active) {
        warn('Stop hook blocked twice for the same turn; allowing the stop to avoid a loop')
        stopBlocked.delete(sessionId)
        return
      }
      stopBlocked.set(sessionId, turn)
      agent.steer(hookMessage(reason, 'notice'))
      return
    }
    stopBlocked.delete(sessionId)
  })

  // SubagentStop — DSH's event is emit-only, so this is an observer.
  ctx.on('subagent/end', (info) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const cwd = process.cwd()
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
    void runHooks(config, 'SubagentStop', '*', payload, cwd).catch((error) => warn(String(error)))
  })

  // PreCompact — observe compaction/start; DSH has no pre-compact waterfall.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'compaction/start') return
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const cwd = session?.header?.cwd ?? process.cwd()
    const payload = {
      hook_event_name: 'PreCompact',
      session_id: session?.id ?? session?.header?.id,
      cwd,
      trigger: event?.data?.sourceCommandId ? 'manual' : 'auto',
      compaction_id: event?.data?.compactionId,
      source_command_id: event?.data?.sourceCommandId,
    }
    void runHooks(config, 'PreCompact', '*', payload, cwd).catch((error) => warn(String(error)))
  })

  // SessionEnd — observe disposal.
  ctx.on('session/disposed', (session) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const cwd = session?.header?.cwd ?? process.cwd()
    const payload = {
      hook_event_name: 'SessionEnd',
      session_id: session?.id ?? session?.header?.id,
      cwd,
      reason: 'disposed',
    }
    void runHooks(config, 'SessionEnd', '*', payload, cwd).catch((error) => warn(String(error)))
  })

  // Notification — approximate with agent errors.
  ctx.on('agent/error', ({ agent, turn, step, error }) => {
    const config = loadConfig()
    if (!config || config.enabled === false) return
    const cwd = cwdOf(agent)
    const payload = {
      hook_event_name: 'Notification',
      session_id: sessionIdOf(agent),
      cwd,
      turn,
      step,
      message: error instanceof Error ? error.message : String(error),
    }
    void runHooks(config, 'Notification', '*', payload, cwd).catch((err) => warn(String(err)))
  })
}
