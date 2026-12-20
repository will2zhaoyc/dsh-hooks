import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createAuditLog, resolveAuditDirectory } from '../lib/audit-log.js'
import { handleAuditRequest } from '../index.js'

// Keep tests independent of the DSH profile/home of the invoking shell.
delete process.env.DSH_PROFILE
delete process.env.DSH_HOME

const FIXED_NOW = () => new Date('2026-01-15T10:00:00.000Z')

function makeTempDir(t, label) {
  const dir = mkdtempSync(join(tmpdir(), `audit-${label}-`))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readEntries(dir) {
  const files = readdirSync(dir).filter((f) => /^audit-.*\.jsonl$/.test(f))
  const entries = []
  for (const file of files) {
    const content = readFileSync(join(dir, file), 'utf8')
    for (const line of content.split('\n')) {
      if (!line.trim()) continue
      entries.push(JSON.parse(line))
    }
  }
  return entries
}

test('resolveAuditDirectory: explicit path, ~ expansion, DSH_HOME, default', () => {
  assert.equal(resolveAuditDirectory({ path: '/tmp/audit-explicit' }), '/tmp/audit-explicit')
  assert.equal(resolveAuditDirectory({ path: '~/audit-home' }), join(process.env.HOME, 'audit-home'))
  assert.equal(resolveAuditDirectory({ path: '~' }), process.env.HOME)
  assert.equal(
    resolveAuditDirectory({}, { DSH_HOME: '/tmp/dsh-home' }),
    join('/tmp/dsh-home', 'state', 'dsh-hooks', 'audit'),
  )
  assert.equal(
    resolveAuditDirectory({}),
    join(process.env.HOME, '.dsh', 'state', 'dsh-hooks', 'audit'),
  )
})

test('disabled instance writes nothing and exposes empty query', async (t) => {
  const dir = makeTempDir(t, 'disabled')
  const log = createAuditLog({ config: { enabled: false, path: dir } })
  assert.equal(log.enabled, false)
  assert.equal(log.directory, dir)

  log.record('s1', { event: 'PreToolUse', outcome: 'allow' })
  await log.flush()
  const result = await log.query()
  assert.deepEqual(result, { entries: [], hasMore: false })
  assert.equal(readdirSync(dir).length, 0)
  assert.deepEqual(await log.prune(), { removed: 0 })
  await log.dispose()
})

test('record + flush writes normalized entry with secure permissions', async (t) => {
  const dir = makeTempDir(t, 'basic')
  const warnings = []
  const log = createAuditLog({
    config: { enabled: true, path: dir },
    warn: (msg) => warnings.push(msg),
    now: FIXED_NOW,
  })

  log.record('s1', {
    event: 'PreToolUse',
    outcome: 'allow',
    durationMs: 12,
    id: 7,
    subject: 'ls -la',
    reason: 'policy ok',
    runs: [
      { hook: 'git-hook', outcome: 'allow', durationMs: 3, code: 0, timedOut: true, reason: 'run ok' },
    ],
  })
  await log.flush()

  const files = readdirSync(dir)
  assert.equal(files.length, 1)
  const entry = JSON.parse(readFileSync(join(dir, files[0]), 'utf8'))

  assert.equal(entry.v, 1)
  assert.equal(entry.sessionId, 's1')
  assert.equal(entry.profile, 'default')
  assert.equal(entry.id, 7)
  assert.equal(entry.event, 'PreToolUse')
  assert.equal(entry.subject, 'ls -la')
  assert.equal(entry.outcome, 'allow')
  assert.equal(entry.durationMs, 12)
  assert.equal(entry.reason, 'policy ok')
  assert.deepEqual(entry.runs, [
    { hook: 'git-hook', outcome: 'allow', durationMs: 3, code: 0, timedOut: true, reason: 'run ok' },
  ])
  assert.equal(Object.keys(entry).length, 11)

  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600)
  assert.equal(warnings.length, 0)
  await log.dispose()
})

test('clip truncates long subject/reason with an ellipsis within the limit', async (t) => {
  const dir = makeTempDir(t, 'clip')
  const longSubject = 'x'.repeat(150)
  const longReason = 'y'.repeat(500)
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })
  log.record('s1', { event: 'PreToolUse', outcome: 'allow', subject: longSubject, reason: longReason })
  await log.flush()

  const [entry] = readEntries(dir)
  assert.equal(entry.subject.length, 120)
  assert.equal(entry.subject.slice(0, -1), 'x'.repeat(119))
  assert.equal(entry.subject.at(-1), '…')
  assert.equal(entry.reason.length, 400)
  assert.equal(entry.reason.slice(0, -1), 'y'.repeat(399))
  assert.equal(entry.reason.at(-1), '…')
  await log.dispose()
})

test('includeReason false omits reason at top level and run level', async (t) => {
  const dir = makeTempDir(t, 'noreason')
  const log = createAuditLog({
    config: { enabled: true, path: dir, includeReason: false },
    now: FIXED_NOW,
  })

  log.record('s1', {
    event: 'PostToolUse',
    outcome: 'deny',
    durationMs: 5,
    reason: 'top secret',
    runs: [{ hook: 'hook-a', outcome: 'deny', durationMs: 2, reason: 'run secret' }],
  })
  await log.flush()

  const [entry] = readEntries(dir)
  assert.equal(entry.reason, undefined)
  assert.equal(entry.runs[0].reason, undefined)
  assert.equal(entry.runs[0].hook, 'hook-a')
  await log.dispose()
})

test('empty sessionId and non-object event are skipped', async (t) => {
  const dir = makeTempDir(t, 'skip')
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })

  log.record('', { event: 'PreToolUse', outcome: 'allow' })
  log.record(undefined, { event: 'PreToolUse', outcome: 'allow' })
  log.record(null, { event: 'PreToolUse', outcome: 'allow' })
  log.record('s1', null)
  log.record('s1', 'not-an-object')
  await log.flush()

  assert.equal(readdirSync(dir).length, 0)
  await log.dispose()
})

test('rotates to part 2 when maxFileBytes is exceeded across multiple records', async (t) => {
  const dir = makeTempDir(t, 'rotate')
  const maxFileBytes = 600
  const log = createAuditLog({
    config: { enabled: true, path: dir, maxFileBytes },
    now: FIXED_NOW,
  })

  for (let i = 1; i <= 6; i++) {
    log.record('s1', {
      event: 'PreToolUse',
      outcome: 'allow',
      durationMs: i,
      subject: `subject-line-number-${i}-padding-padding-padding`,
    })
  }
  await log.flush()

  const files = readdirSync(dir).sort()
  assert.equal(files.length, 2)
  assert.match(files[0], /^audit-default-2026-01-15-1\.jsonl$/)
  assert.match(files[1], /^audit-default-2026-01-15-2\.jsonl$/)

  const entries = readEntries(dir)
  assert.equal(entries.length, 6)
  const part1 = readFileSync(join(dir, files[0]), 'utf8').trim().split('\n')
  const part2 = readFileSync(join(dir, files[1]), 'utf8').trim().split('\n')
  assert.ok(part1.length >= 1)
  assert.ok(part2.length >= 1)
  assert.ok(part1.reduce((n, line) => n + Buffer.byteLength(line, 'utf8'), 0) <= maxFileBytes)
  await log.dispose()
})

test('query filters by session, paginates with cursor, orders new-to-old, tolerates corrupt lines', async (t) => {
  const dir = makeTempDir(t, 'query')
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })

  const events = [
    { at: 1000, sessionId: 's1', outcome: 'allow' },
    { at: 2000, sessionId: 's2', outcome: 'deny' },
    { at: 3000, sessionId: 's1', outcome: 'allow' },
    { at: 4000, sessionId: 's2', outcome: 'allow' },
  ]
  for (const ev of events) log.record(ev.sessionId, { event: 'PreToolUse', ...ev })
  await log.flush()

  // corrupt line in one file
  const [file] = readdirSync(dir)
  writeFileSync(join(dir, file), 'this is not json\n', { flag: 'a' })

  const all = await log.query({ limit: 2 })
  assert.equal(all.entries.length, 2)
  assert.deepEqual(all.entries.map((e) => e.at), [4000, 3000])
  assert.equal(all.hasMore, true)
  assert.equal(typeof all.nextCursor, 'string')
  assert.equal(all.nextBefore, all.nextCursor)

  const page2 = await log.query({ limit: 2, before: all.nextBefore })
  assert.deepEqual(page2.entries.map((e) => e.at), [2000, 1000])
  assert.equal(page2.hasMore, false)
  assert.equal(page2.nextBefore, undefined)
  assert.equal(page2.nextCursor, undefined)

  const legacyPage2 = await log.query({ limit: 2, before: 3000 })
  assert.deepEqual(legacyPage2.entries.map((e) => e.at), [2000, 1000])
  assert.equal(legacyPage2.hasMore, false)

  const bySession = await log.query({ sessionId: 's2' })
  assert.deepEqual(bySession.entries.map((e) => e.at), [4000, 2000])

  const missing = await createAuditLog({ config: { enabled: true, path: join(dir, 'nope') } }).query()
  assert.deepEqual(missing, { entries: [], hasMore: false })
  await log.dispose()
})

test('query paginates same-timestamp ties with an opaque cursor and skips appended same-at records', async (t) => {
  const dir = makeTempDir(t, 'ties')
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })

  for (let i = 1; i <= 4; i++) {
    log.record('s1', { event: 'PreToolUse', at: 5000, outcome: 'allow', durationMs: i })
  }
  await log.flush()

  const first = await log.query({ limit: 2 })
  assert.equal(first.entries.length, 2)
  assert.equal(first.hasMore, true)
  assert.equal(typeof first.nextCursor, 'string')
  assert.equal(first.nextBefore, first.nextCursor)

  for (const entry of first.entries) {
    for (const key of ['name', 'file', 'line', 'sort', 'cursor']) {
      assert.equal(Object.prototype.hasOwnProperty.call(entry, key), false)
    }
  }

  // A later record with the same timestamp is appended to the same file.
  log.record('s1', { event: 'PostToolUse', at: 5000, outcome: 'allow', durationMs: 5 })
  await log.flush()

  const second = await log.query({ limit: 2, cursor: first.nextCursor })
  assert.equal(second.entries.length, 2)
  assert.equal(second.hasMore, false)
  assert.equal(second.nextCursor, undefined)
  assert.equal(second.nextBefore, undefined)

  const seen = [...first.entries, ...second.entries]
  assert.equal(seen.length, 4)
  assert.deepEqual(seen.map((e) => e.durationMs).sort((a, b) => a - b), [1, 2, 3, 4])
  assert.equal(new Set(seen.map((e) => e.durationMs)).size, 4)
  await log.dispose()
})

test('query orders cross-file same-at ties deterministically and paginates without gaps', async (t) => {
  const dir = makeTempDir(t, 'cross-file-ties')
  const file1 = 'audit-default-2026-01-15-1.jsonl'
  const file2 = 'audit-default-2026-01-15-2.jsonl'
  const line = (event) =>
    JSON.stringify({ v: 1, at: 5000, sessionId: 's1', profile: 'default', event, outcome: 'allow', durationMs: 0, runs: [] })
  writeFileSync(join(dir, file1), `${line('old-file-0')}\n${line('old-file-1')}\n`)
  writeFileSync(join(dir, file2), `${line('new-file-0')}\n${line('new-file-1')}\n`)

  // Filename ordering, not mtime ordering, must decide ties.
  const newer = new Date('2026-01-15T12:00:00.000Z')
  const older = new Date('2026-01-15T00:00:00.000Z')
  utimesSync(join(dir, file1), newer, newer)
  utimesSync(join(dir, file2), older, older)

  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })
  const first = await log.query({ limit: 2 })
  assert.deepEqual(first.entries.map((e) => e.event), ['new-file-1', 'new-file-0'])
  assert.equal(first.hasMore, true)

  const second = await log.query({ limit: 2, cursor: first.nextCursor })
  assert.deepEqual(second.entries.map((e) => e.event), ['old-file-1', 'old-file-0'])
  assert.equal(second.hasMore, false)

  const repeatedA = await log.query({ limit: 4 })
  const repeatedB = await log.query({ limit: 4 })
  assert.deepEqual(
    repeatedA.entries.map((e) => e.event),
    ['new-file-1', 'new-file-0', 'old-file-1', 'old-file-0'],
  )
  assert.deepEqual(repeatedA.entries.map((e) => e.event), repeatedB.entries.map((e) => e.event))
  await log.dispose()
})

test('audit route carries the opaque cursor through before and cursor parameters', async (t) => {
  const dir = makeTempDir(t, 'route-cursor')
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })
  for (let i = 1; i <= 4; i++) {
    log.record('s1', { event: 'PreToolUse', at: 6000, outcome: 'allow', durationMs: i })
  }
  await log.flush()

  const read = async (query) => {
    const response = await handleAuditRequest(
      new Request(`http://dsh.test/api/dsh-hooks/audit?sessionId=s1&${query}`),
      log,
    )
    return { status: response.status, body: await response.json() }
  }
  const first = await read('limit=2')
  assert.equal(first.status, 200)
  assert.equal(first.body.nextBefore, first.body.nextCursor)
  const beforePage = await read(`limit=2&before=${encodeURIComponent(first.body.nextBefore)}`)
  assert.equal(beforePage.body.entries.length, 2)
  assert.equal(beforePage.body.hasMore, false)
  const cursorPage = await read(`limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`)
  assert.equal(cursorPage.body.entries.length, 2)
  assert.equal(cursorPage.body.hasMore, false)
  assert.equal((await read('cursor=not-a-cursor')).status, 400)
  assert.equal((await read('before=not-a-timestamp')).status, 400)
  await log.dispose()
})

test('writing tightens an existing 0755 audit directory to 0700', async (t) => {
  const dir = makeTempDir(t, 'chmod-existing')
  chmodSync(dir, 0o755)
  assert.equal(statSync(dir).mode & 0o777, 0o755)

  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })
  log.record('s1', { event: 'PreToolUse', outcome: 'allow' })
  await log.flush()

  assert.equal(statSync(dir).mode & 0o777, 0o700)
  await log.dispose()
})

test('prune removes expired files by retentionDays and then oldest files over maxTotalBytes', async (t) => {
  const dir = makeTempDir(t, 'prune')
  const oldFile = join(dir, 'audit-old-2025-12-01-1.jsonl')
  const freshA = join(dir, 'audit-fresh-2026-01-15-1.jsonl')
  const freshB = join(dir, 'audit-fresh-2026-01-15-2.jsonl')
  writeFileSync(oldFile, 'x'.repeat(100))
  writeFileSync(freshA, 'y'.repeat(100))
  writeFileSync(freshB, 'z'.repeat(550))

  const oldMtime = new Date('2025-12-01T00:00:00Z')
  const freshMtime = new Date('2026-01-15T00:00:00Z')
  utimesSync(oldFile, oldMtime, oldMtime)
  utimesSync(freshA, freshMtime, freshMtime)
  utimesSync(freshB, freshMtime, freshMtime)

  const log = createAuditLog({
    config: { enabled: true, path: dir, retentionDays: 30, maxTotalBytes: 600 },
    now: FIXED_NOW,
  })
  const result = await log.prune()

  assert.equal(result.removed, 2) // expired old file + oldest fresh file over total budget
  assert.equal(statSync(freshB).size, 550)
  assert.equal(readdirSync(dir).length, 1)
  await log.dispose()
})

test('prune on missing directory reports removed 0', async (t) => {
  const dir = makeTempDir(t, 'prune-missing')
  const log = createAuditLog({ config: { enabled: true, path: join(dir, 'missing') } })
  assert.deepEqual(await log.prune(), { removed: 0 })
  await log.dispose()
})

test('record never throws when directory is not writable; warn is reported once', async (t) => {
  const dir = makeTempDir(t, 'readonly')
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'not-a-directory')
  const target = join(blocker, 'audit')

  const warnings = []
  const log = createAuditLog({
    config: { enabled: true, path: target },
    warn: (msg) => warnings.push(msg),
    now: FIXED_NOW,
  })

  assert.doesNotThrow(() => {
    log.record('s1', { event: 'PreToolUse', outcome: 'allow' })
    log.record('s1', { event: 'PreToolUse', outcome: 'allow' })
  })
  await log.flush()

  assert.ok(warnings.length >= 1)
  assert.equal(new Set(warnings).size, warnings.length)
  await log.dispose()
})

test('flush and dispose are idempotent; record after dispose is a no-op', async (t) => {
  const dir = makeTempDir(t, 'idempotent')
  const log = createAuditLog({ config: { enabled: true, path: dir }, now: FIXED_NOW })

  log.record('s1', { event: 'PreToolUse', outcome: 'allow' })
  await log.flush()
  await log.flush()

  await log.dispose()
  await log.dispose()

  log.record('s2', { event: 'PostToolUse', outcome: 'deny' })
  await log.flush()
  const result = await log.query()
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].sessionId, 's1')
})
