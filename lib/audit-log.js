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
const CURSOR_PREFIX = 'c1.'

function encodeCursor(at, name, line) {
  const payload = JSON.stringify({
    v: 1,
    a: Number.isFinite(at) ? at : null,
    n: name,
    l: line,
  })
  return CURSOR_PREFIX + Buffer.from(payload, 'utf8').toString('base64url')
}

function decodeCursor(value) {
  if (typeof value !== 'string' || !value.startsWith(CURSOR_PREFIX)) return null
  const body = value.slice(CURSOR_PREFIX.length)
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null
  let decoded
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!decoded || decoded.v !== 1) return null
  if (decoded.a !== null && !Number.isFinite(decoded.a)) return null
  if (typeof decoded.n !== 'string' || !AUDIT_FILE_RE.test(decoded.n)) return null
  if (!Number.isInteger(decoded.l) || decoded.l < 0) return null
  return {
    at: decoded.a === null ? -Infinity : decoded.a,
    name: decoded.n,
    line: decoded.l,
  }
}

export function isAuditCursor(value) {
  return decodeCursor(value) !== null
}

function compareRecordOrder(a, b) {
  if (a.at !== b.at) return b.at - a.at
  if (a.name !== b.name) return a.name < b.name ? 1 : -1
  return b.line - a.line
}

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
    try {
      fs.chmodSync(directory, 0o700)
    } catch {
      // best effort: existing directories may have other permissions/owners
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
    let cursor = decodeCursor(filter.cursor)
    if (!cursor && typeof filter.before === 'string') {
      cursor = decodeCursor(filter.before)
    }
    const hasBefore = !cursor && Number.isFinite(before)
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

    const records = []
    for (const { name } of stats) {
      let content
      try {
        content = await fsp.readFile(path.join(directory, name), 'utf8')
      } catch {
        continue
      }
      const lines = content.split('\n')
      for (let line = 0; line < lines.length; line++) {
        if (!lines[line].trim()) continue
        let obj
        try {
          obj = JSON.parse(lines[line])
        } catch {
          continue
        }
        if (!obj || obj.v !== 1) continue
        if (sessionId !== undefined && sessionId !== null && obj.sessionId !== sessionId) continue
        if (hasBefore && !(obj.at < before)) continue
        records.push({
          entry: obj,
          at: Number.isFinite(obj.at) ? obj.at : -Infinity,
          name,
          line,
        })
      }
    }

    records.sort(compareRecordOrder)
    const eligible = cursor
      ? records.filter((record) => compareRecordOrder(record, cursor) > 0)
      : records
    const hasMore = eligible.length > limit
    const slice = eligible.slice(0, limit)
    const result = { entries: slice.map((record) => record.entry), hasMore }
    if (hasMore) {
      const last = slice[slice.length - 1]
      const nextCursor = encodeCursor(last.at, last.name, last.line)
      result.nextCursor = nextCursor
      // Backward-compatible field name; the value is now the opaque cursor.
      result.nextBefore = nextCursor
    }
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
