import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 100 * 1024 * 1024
const MAX_RUNS = 64
const AUDIT_FILE_RE = /^audit-.*\.jsonl$/

function expandHome(p) {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

function clip(str, max) {
  const s = String(str)
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function finiteNumber(value, fallback) {
  return Number.isFinite(value) ? value : fallback
}

function safeProfileName(profile) {
  return String(profile).replace(/[^A-Za-z0-9._-]/g, '_') || 'default'
}

export function resolveAuditDirectory(config = {}, env = process.env) {
  const rawPath = config && config.path
  if (typeof rawPath === 'string' && rawPath !== '') {
    return path.resolve(expandHome(rawPath))
  }
  const dshHome = env && env.DSH_HOME ? env.DSH_HOME.trim() : ''
  const home = dshHome ? path.resolve(expandHome(dshHome)) : path.join(os.homedir(), '.dsh')
  return path.join(home, 'state', 'dsh-hooks', 'audit')
}

export function createAuditLog(options = {}) {
  const config = options.config || {}
  const env = options.env || process.env
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const now = typeof options.now === 'function' ? options.now : () => new Date()

  const enabled = config.enabled === true
  const retentionDays = finiteNumber(config.retentionDays, DEFAULT_RETENTION_DAYS)
  const maxFileBytes = finiteNumber(config.maxFileBytes, DEFAULT_MAX_FILE_BYTES)
  const maxTotalBytes = finiteNumber(config.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES)
  const includeReason = config.includeReason !== false
  const profile = options.profile ?? env.DSH_PROFILE ?? 'default'
  const directory = resolveAuditDirectory(config, env)

  if (!enabled) {
    return {
      enabled: false,
      directory,
      record() {},
      async query() {
        return { entries: [], hasMore: false }
      },
      async flush() {},
      async prune() {
        return { removed: 0 }
      },
      async dispose() {},
    }
  }

  const safeProfile = safeProfileName(profile)
  let queue = Promise.resolve()
  let warnedMessages = new Set()
  let fd = null
  let currentFile = null // { path, part, date, size }
  let disposed = false

  function warnOnce(err) {
    const msg = err && err.message ? err.message : String(err)
    if (!warnedMessages.has(msg)) {
      warnedMessages.add(msg)
      warn(msg)
    }
  }

  function enqueue(task) {
    queue = queue.then(task).catch((err) => warnOnce(err))
    return queue
  }

  function dateStamp() {
    return now().toISOString().slice(0, 10)
  }

  function fileName(part, date) {
    return `audit-${safeProfile}-${date}-${part}.jsonl`
  }

  function detectMaxPart(date) {
    const prefix = `audit-${safeProfile}-${date}-`
    const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)\\.jsonl$`)
    let max = 0
    try {
      for (const name of fs.readdirSync(directory)) {
        const m = name.match(re)
        if (m) max = Math.max(max, Number(m[1]))
      }
    } catch {
      // directory missing or unreadable: start from part 1
    }
    return max
  }

  function closeHandle() {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close failures
      }
      fd = null
    }
  }

  function openFile(part, date) {
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    } catch {
      // best effort: let the open below surface the failure
    }
    const file = path.join(directory, fileName(part, date))
    fd = fs.openSync(file, 'a', 0o600)
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      // best effort: ignore permission adjustment failures
    }
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {
      size = 0
    }
    currentFile = { path: file, part, date, size }
  }

  function ensureOpen(lineBytes) {
    const date = dateStamp()
    if (currentFile && currentFile.date !== date) {
      closeHandle()
      currentFile = null
    }
    if (!currentFile) {
      openFile(Math.max(1, detectMaxPart(date)), date)
      return
    }
    if (currentFile.size > 0 && currentFile.size + lineBytes > maxFileBytes) {
      const nextPart = currentFile.part + 1
      closeHandle()
      currentFile = null
      openFile(nextPart, date)
    }
  }

  function normalizeRuns(runs) {
    if (!Array.isArray(runs)) return []
    return runs.slice(0, MAX_RUNS).map((raw) => {
      const r = raw && typeof raw === 'object' ? raw : {}
      const out = {
        hook: typeof r.hook === 'string' && r.hook ? clip(r.hook, 80) : 'hook',
        outcome: r.outcome,
        durationMs: r.durationMs,
      }
      if (Number.isFinite(r.code)) out.code = r.code
      if (r.timedOut === true) out.timedOut = true
      if (includeReason && r.reason) out.reason = clip(r.reason, 400)
      return out
    })
  }

  function record(sessionId, event) {
    if (disposed) return
    if (!sessionId) return
    if (!event || typeof event !== 'object') return

    const entry = {
      v: 1,
      at: Number.isFinite(event.at) ? event.at : Date.now(),
      sessionId,
      profile,
    }
    if (Number.isFinite(event.id)) entry.id = event.id
    entry.event = event.event
    if (event.subject) entry.subject = clip(event.subject, 120)
    entry.outcome = event.outcome
    entry.durationMs = event.durationMs
    if (includeReason && event.reason) entry.reason = clip(event.reason, 400)
    entry.runs = normalizeRuns(event.runs)

    const line = JSON.stringify(entry) + '\n'
    const lineBytes = Buffer.byteLength(line, 'utf8')

    enqueue(async () => {
      ensureOpen(lineBytes)
      fs.writeSync(fd, line)
      currentFile.size += lineBytes
    })
  }

  async function flush() {
    await queue.catch(() => {})
  }

  async function query(filter = {}) {
    let limit = Number(filter.limit)
    if (!Number.isFinite(limit)) limit = 50
    limit = Math.max(1, Math.min(200, Math.floor(limit)))
    const before = Number(filter.before)
    const hasBefore = Number.isFinite(before)
    const sessionId = filter.sessionId

    let names
    try {
      names = await fsp.readdir(directory)
    } catch {
      return { entries: [], hasMore: false }
    }

    const stats = []
    for (const name of names) {
      if (!AUDIT_FILE_RE.test(name)) continue
      try {
        const st = await fsp.stat(path.join(directory, name))
        stats.push({ name, mtime: st.mtimeMs })
      } catch {
        continue
      }
    }
    stats.sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    const entries = []
    for (const { name } of stats) {
      let content
      try {
        content = await fsp.readFile(path.join(directory, name), 'utf8')
      } catch {
        continue
      }
      for (const line of content.split('\n')) {
        if (!line.trim()) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        if (!obj || obj.v !== 1) continue
        if (sessionId !== undefined && sessionId !== null && obj.sessionId !== sessionId) continue
        if (hasBefore && !(obj.at < before)) continue
        entries.push(obj)
      }
    }

    entries.sort((a, b) => b.at - a.at)
    const hasMore = entries.length > limit
    const slice = entries.slice(0, limit)
    const result = { entries: slice, hasMore }
    if (hasMore) result.nextBefore = slice[slice.length - 1].at
    return result
  }

  async function prune() {
    let names
    try {
      names = await fsp.readdir(directory)
    } catch {
      return { removed: 0 }
    }

    const openPath = currentFile ? currentFile.path : null
    const files = []
    for (const name of names) {
      if (!AUDIT_FILE_RE.test(name)) continue
      try {
        const st = await fsp.stat(path.join(directory, name))
        files.push({ path: path.join(directory, name), mtime: st.mtimeMs, size: st.size })
      } catch {
        continue
      }
    }

    let removed = 0
    const cutoff = now().getTime() - retentionDays * DAY_MS

    for (const item of files) {
      if (item.path === openPath) continue
      if (item.mtime < cutoff) {
        try {
          await fsp.rm(item.path)
          removed++
        } catch (err) {
          warnOnce(err)
        }
      }
    }

    let remaining = files.filter((item) => item.mtime >= cutoff)
    let total = remaining.reduce((sum, item) => sum + item.size, 0)
    remaining.sort((a, b) => a.mtime - b.mtime)
    for (const item of remaining) {
      if (total <= maxTotalBytes) break
      if (item.path === openPath) continue
      try {
        await fsp.rm(item.path)
        total -= item.size
        removed++
      } catch (err) {
        warnOnce(err)
      }
    }

    return { removed }
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    await flush()
    closeHandle()
  }

  return {
    enabled: true,
    directory,
    record,
    query,
    flush,
    prune,
    dispose,
  }
}
