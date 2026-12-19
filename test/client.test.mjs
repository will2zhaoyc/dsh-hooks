import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function createFakeTimers() {
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout(fn, delay) {
      const id = nextId++
      timers.set(id, { fn, delay })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    pending() {
      return [...timers.values()]
    },
    runAll() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id)
        timer.fn()
      }
    },
  }
}

function createHookReact() {
  let hookValues = []
  let hookEffects = []
  let cursor = 0
  let pendingEffects = []
  let dirty = false
  let flushing = false
  let flushAgain = false
  let mounted = false
  let currentComponent = null
  let currentProps = null
  let tree = null

  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      const normalized = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(props || {}), children: normalized } }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in hookValues)) {
        hookValues[index] = typeof initial === 'function' ? initial() : initial
      }
      const setState = (next) => {
        if (!mounted) return
        const prev = hookValues[index]
        const value = typeof next === 'function' ? next(prev) : next
        if (Object.is(value, prev)) return
        hookValues[index] = value
        dirty = true
        if (!flushing) {
          doFlush()
        } else {
          flushAgain = true
        }
      }
      return [hookValues[index], setState]
    },
    useEffect(fn, deps) {
      pendingEffects.push({ index: cursor++, fn, deps })
    },
  }

  function doFlush() {
    if (flushing) {
      flushAgain = true
      return
    }
    flushing = true
    let guard = 0
    do {
      flushAgain = false
      dirty = false
      cursor = 0
      pendingEffects = []
      tree = currentComponent(currentProps)
      const effects = pendingEffects
      pendingEffects = []
      for (const effect of effects) {
        const slot = hookEffects[effect.index]
        const prevDeps = slot ? slot.deps : undefined
        const deps = effect.deps
        const changed = !slot || deps === undefined || !prevDeps
          || deps.length !== prevDeps.length
          || deps.some((value, index) => !Object.is(value, prevDeps[index]))
        if (!changed) continue
        if (slot && typeof slot.cleanup === 'function') {
          try {
            slot.cleanup()
          } catch {
            // ignore
          }
        }
        const record = { deps, cleanup: undefined }
        hookEffects[effect.index] = record
        const cleanup = effect.fn()
        if (typeof cleanup === 'function') record.cleanup = cleanup
      }
      if (dirty) flushAgain = true
      guard++
    } while (flushAgain && guard < 100)
    flushing = false
  }

  function mount(component, props) {
    hookValues = []
    hookEffects = []
    mounted = true
    currentComponent = component
    currentProps = props
    doFlush()
    return {
      rerender(nextProps) {
        currentProps = nextProps
        doFlush()
      },
      unmount() {
        mounted = false
        for (const slot of hookEffects) {
          if (slot && typeof slot.cleanup === 'function') {
            try {
              slot.cleanup()
            } catch {
              // ignore
            }
          }
        }
        hookEffects = []
      },
      getTree() {
        return tree
      },
    }
  }

  return { React, mount }
}

function loadPlugin(options = {}) {
  const timers = options.timers || createFakeTimers()
  let entry
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          entry = value
        },
      },
    },
    console: { warn() {}, log() {}, error() {} },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    AbortController,
    TextDecoder,
    encodeURIComponent,
    fetch: options.fetch || (async () => {
      throw new Error('unexpected fetch')
    }),
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const plugin = entry.factory((name) => {
    assert.equal(name, 'react')
    return options.React
  })
  const registrations = []
  const slots = {
    inject(name, callback) {
      registrations.push({ type: 'inject', name })
      return callback()
    },
    register(opts, component) {
      registrations.push({ type: 'register', options: opts, component })
      return () => {}
    },
  }
  const ctx = {
    effect(fn) {
      return fn()
    },
    locale: {
      register(ns, locale, dict) {
        registrations.push({ type: 'locale', ns, locale, dict })
        return () => {}
      },
      bind() {
        return (key) => key
      },
    },
    slots,
    inject(deps, callback) {
      registrations.push({ type: 'ctx.inject', deps })
      callback({ slots, configForms: { get: (id) => ({ id }) } })
    },
  }
  plugin.apply(ctx)
  const sectionReg = registrations.find((item) => item.type === 'register' && item.options.id === 'dsh-hooks')
  const configReg = registrations.find((item) => item.type === 'register' && item.options.name === 'plugins.row.config')
  return {
    plugin,
    registrations,
    timers,
    HooksSection: sectionReg?.component,
    ConfigSection: configReg?.component,
  }
}

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, predicate)
      if (hit) return hit
    }
    return null
  }
  if (predicate(node)) return node
  return findElement(node.props ? node.props.children : undefined, predicate)
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props) findAll(node.props.children, predicate, out)
  return out
}

function textOf(node) {
  if (node == null || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve))
    .then(() => new Promise((resolve) => setImmediate(resolve)))
    .then(() => new Promise((resolve) => setImmediate(resolve)))
}

test('client module registers the Hook events section and its dictionaries', () => {
  let entry
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          entry = value
        },
      },
    },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(entry?.id, '@will2zhaoyc/dsh-hooks')

  const React = {
    createElement: () => null,
    Fragment: Symbol('fragment'),
    useEffect: () => {},
    useState: (value) => [value, () => {}],
  }
  const plugin = entry.factory((name) => {
    assert.equal(name, 'react')
    return React
  })
  assert.deepEqual([...plugin.inject], ['slots', 'locale'])

  const registered = []
  const effects = []
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      effects.push(cleanup)
      return cleanup
    },
    locale: {
      register(ns, locale, dict) {
        registered.push({ type: 'locale', ns, locale, dict })
        return () => {}
      },
      bind() {
        return (key) => key
      },
    },
    slots: {
      inject(name, callback) {
        registered.push({ type: 'inject', name })
        return callback()
      },
      register(options, component) {
        registered.push({ type: 'register', options, component })
        return () => {}
      },
    },
  }

  plugin.apply(ctx)

  const locales = registered.filter((item) => item.type === 'locale')
  assert.deepEqual(locales.map((item) => item.locale).sort(), ['en', 'zh'])
  for (const locale of locales) assert.equal(locale.ns, 'dsh-hooks')
  const en = locales.find((item) => item.locale === 'en').dict
  const zh = locales.find((item) => item.locale === 'zh').dict
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const outcome of ['allowed', 'blocked', 'asked', 'context', 'timeout', 'error', 'observed', 'replaced']) {
    assert.ok(`outcome.${outcome}` in en)
    assert.ok(`outcome.${outcome}` in zh)
  }
  assert.equal(en['outcome.replaced'], 'Output replaced')
  assert.equal(zh['outcome.replaced'], '已替换输出')
  assert.ok(source.includes(".dsh-hooks-dot[data-outcome='replaced'] { background: var(--dsw-alias-brand-primary); }"))

  const injection = registered.find((item) => item.type === 'inject')
  assert.equal(injection.name, 'conversation.session.panel.section')
  const registration = registered.find((item) => item.type === 'register')
  assert.equal(registration.options.id, 'dsh-hooks')
  assert.equal(registration.options.order, 120)
  assert.equal(registration.options.locale, 'dsh-hooks')
  assert.equal(registration.options.label(), 'section.title')
  assert.equal(registration.component.name, 'HooksSection')
  assert.equal(effects.length, 2)
})

test('client registers the Plugins row config slot when configForms is available', () => {
  const runtime = createHookReact()
  const loaded = loadPlugin({ React: runtime.React })
  const injected = loaded.registrations.find((item) => item.type === 'ctx.inject')
  assert.deepEqual([...injected.deps], ['configForms'])
  const configReg = loaded.registrations.find((item) => item.type === 'register' && item.options.name === 'plugins.row.config')
  assert.ok(configReg)
  assert.equal(configReg.options.name, 'plugins.row.config')
  assert.equal(configReg.options.key, '@will2zhaoyc/dsh-hooks#dsh-hooks')
  assert.equal(configReg.options.locale, 'dsh-hooks')
  assert.equal(configReg.component.name, 'ConfigSection')
  assert.deepEqual(JSON.parse(JSON.stringify(configReg.options.inject())), { settings: { id: 'dsh-hooks' } })
})

test('ConfigSection summary view returns a translated summary without using hooks', () => {
  const runtime = createHookReact()
  const { ConfigSection } = loadPlugin({ React: runtime.React })
  assert.equal(typeof ConfigSection, 'function')
  const output = ConfigSection({ view: 'summary', t: (key) => `t:${key}` })
  assert.equal(output, 't:config.summary')
})

test('ConfigSection renders loading/unavailable and readonly states', () => {
  const t = (key) => key
  {
    const runtime = createHookReact()
    const { ConfigSection } = loadPlugin({ React: runtime.React })
    const settings = {
      getSnapshot: () => ({ status: 'loading', value: null, revision: 0, writable: false }),
      subscribe: () => () => {},
    }
    const mounted = runtime.mount(ConfigSection, { settings, view: 'page', t })
    assert.ok(textOf(mounted.getTree()).includes('config.loading'))
    mounted.unmount()
  }
  {
    const runtime = createHookReact()
    const { ConfigSection } = loadPlugin({ React: runtime.React })
    const settings = {
      getSnapshot: () => ({ status: 'unavailable', value: null, revision: 0, writable: false }),
      subscribe: () => () => {},
    }
    const mounted = runtime.mount(ConfigSection, { settings, view: 'page', t })
    assert.ok(textOf(mounted.getTree()).includes('config.unavailable'))
    mounted.unmount()
  }
  {
    const runtime = createHookReact()
    const timers = createFakeTimers()
    const { ConfigSection } = loadPlugin({
      React: runtime.React,
      timers,
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, valid: true, hints: [] }) }),
    })
    const settings = {
      getSnapshot: () => ({
        status: 'ready',
        value: { enabled: true, hooks: {}, systemPrompt: '' },
        revision: 1,
        writable: false,
      }),
      subscribe: () => () => {},
    }
    const mounted = runtime.mount(ConfigSection, { settings, view: 'page', t })
    const tree = mounted.getTree()
    assert.ok(textOf(tree).includes('config.readonly'))
    const button = findElement(tree, (el) => el.type === 'button')
    assert.equal(button.props.disabled, true)
    const checkbox = findElement(tree, (el) => el.type === 'input')
    assert.equal(checkbox.props.disabled, true)
    mounted.unmount()
  }
  {
    const runtime = createHookReact()
    const { ConfigSection } = loadPlugin({ React: runtime.React })
    const mounted = runtime.mount(ConfigSection, { settings: undefined, view: 'page', t })
    assert.ok(textOf(mounted.getTree()).includes('config.unavailable'))
    mounted.unmount()
  }
})

test('ConfigSection validates hooks remotely, saves with revision, and resets drafts on revision change', async () => {
  const runtime = createHookReact()
  const timers = createFakeTimers()
  const fetchCalls = []
  let validationPayload = { ok: true, valid: true, hints: [] }
  let failValidation = false
  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init })
    if (failValidation) throw new Error('network down')
    return { ok: true, status: 200, json: async () => validationPayload }
  }
  const { ConfigSection } = loadPlugin({ React: runtime.React, timers, fetch: fetchImpl })

  let snapshot = {
    status: 'ready',
    value: { enabled: true, hooks: { PreToolUse: [{ matcher: '*' }] }, systemPrompt: 'hello' },
    revision: 3,
    writable: true,
  }
  const listeners = new Set()
  const mutations = []
  let mutateResult = true
  const settings = {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async mutate(ops, revision) {
      mutations.push({ ops, revision })
      return mutateResult
    },
  }
  const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key)
  const mounted = runtime.mount(ConfigSection, { settings, view: 'page', t })
  const tree = () => mounted.getTree()
  const hooksArea = () => findElement(tree(), (el) => el.type === 'textarea' && String(el.props.className).includes('dsh-hooks-config-hooks'))
  const promptArea = () => findElement(tree(), (el) => el.type === 'textarea' && String(el.props.className).includes('dsh-hooks-config-system-prompt'))
  const saveButton = () => findElement(tree(), (el) => el.type === 'button')
  const alerts = () => findAll(tree(), (el) => el.props?.role === 'alert')

  assert.equal(timers.pending().length, 1)
  assert.equal(timers.pending()[0].delay, 250)
  assert.equal(saveButton().props.disabled, true)

  timers.runAll()
  await settle()
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, 'api/dsh-hooks/validate')
  assert.equal(fetchCalls[0].init.method, 'POST')
  assert.equal(fetchCalls[0].init.cache, 'no-store')
  assert.equal(fetchCalls[0].init.headers.accept, 'application/json')
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { hooks: { PreToolUse: [{ matcher: '*' }] } })
  assert.equal(saveButton().props.disabled, false)
  assert.equal(hooksArea().props.value, JSON.stringify({ PreToolUse: [{ matcher: '*' }] }, null, 2))
  assert.equal(hooksArea().props['aria-invalid'], 'false')

  hooksArea().props.onChange({ target: { value: '{' } })
  assert.ok(alerts().some((el) => textOf(el).startsWith('config.error.invalidJson')))
  assert.equal(hooksArea().props['aria-invalid'], 'true')
  assert.equal(saveButton().props.disabled, true)
  assert.equal(timers.pending().length, 0)

  hooksArea().props.onChange({ target: { value: '[]' } })
  assert.ok(alerts().some((el) => textOf(el).startsWith('config.error.hooksObject')))
  assert.equal(saveButton().props.disabled, true)

  hooksArea().props.onChange({ target: { value: '{"PostToolUse":[]}' } })
  assert.equal(timers.pending().length, 1)
  timers.runAll()
  await settle()
  assert.equal(fetchCalls.length, 2)
  assert.deepEqual(JSON.parse(fetchCalls[1].init.body), { hooks: { PostToolUse: [] } })
  assert.equal(saveButton().props.disabled, false)

  promptArea().props.onChange({ target: { value: 'be nice' } })
  findElement(tree(), (el) => el.type === 'input').props.onChange({ target: { checked: false } })
  assert.equal(saveButton().props.disabled, false)
  saveButton().props.onClick()
  await settle()
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [{
    ops: [
      { op: 'set', path: ['enabled'], value: false },
      { op: 'set', path: ['hooks'], value: { PostToolUse: [] } },
      { op: 'set', path: ['systemPrompt'], value: 'be nice' },
    ],
    revision: 3,
  }])
  assert.ok(findAll(tree(), (el) => el.props?.role === 'status').some((el) => textOf(el) === 'config.saved'))

  snapshot = {
    status: 'ready',
    value: { enabled: false, hooks: { Stop: [] }, systemPrompt: 'rev4' },
    revision: 4,
    writable: true,
  }
  for (const fn of [...listeners]) fn()
  assert.equal(hooksArea().props.value, JSON.stringify({ Stop: [] }, null, 2))
  assert.equal(promptArea().props.value, 'rev4')
  assert.equal(findElement(tree(), (el) => el.type === 'input').props.checked, false)
  assert.equal(timers.pending().length, 1)
  assert.equal(saveButton().props.disabled, true)

  validationPayload = {
    ok: true,
    valid: false,
    hints: [{ path: 'hooks.Stop', message: 'bad hook', severity: 'error' }],
  }
  timers.runAll()
  await settle()
  assert.ok(alerts().some((el) => {
    const text = textOf(el)
    return text.includes('config.validation.severity.error') && text.includes('hooks.Stop') && text.includes('bad hook')
  }))
  assert.equal(hooksArea().props['aria-invalid'], 'true')
  assert.equal(saveButton().props.disabled, true)

  failValidation = true
  hooksArea().props.onChange({ target: { value: '{"Stop":[]}' } })
  timers.runAll()
  await settle()
  assert.ok(alerts().some((el) => textOf(el) === 'config.validation.unavailable'))
  assert.equal(saveButton().props.disabled, true)

  failValidation = false
  validationPayload = { ok: true, valid: true, hints: [] }
  hooksArea().props.onChange({ target: { value: '{"Stop":[1]}' } })
  timers.runAll()
  await settle()
  assert.equal(saveButton().props.disabled, false)

  mutateResult = false
  saveButton().props.onClick()
  await settle()
  assert.ok(alerts().some((el) => textOf(el) === 'config.saveRejected'))
  assert.equal(hooksArea().props.value, '{"Stop":[1]}')

  mutateResult = true
  saveButton().props.onClick()
  await settle()
  assert.equal(mutations.length, 3)
  assert.equal(mutations[2].revision, 4)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[2].ops[1])), { op: 'set', path: ['hooks'], value: { Stop: [1] } })
  assert.ok(findAll(tree(), (el) => el.props?.role === 'status').some((el) => textOf(el) === 'config.saved'))

  mounted.unmount()
})

function createSseStream() {
  const encoder = new TextEncoder()
  let controller
  const stream = new ReadableStream({
    start(c) {
      controller = c
    },
  })
  const response = new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
  return {
    response,
    send(text) {
      controller.enqueue(encoder.encode(text))
    },
    close() {
      controller.close()
    },
    error() {
      controller.error(new Error('stream failed'))
    },
  }
}

function sseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function mountHooks(fetchImpl) {
  const runtime = createHookReact()
  const timers = createFakeTimers()
  const calls = []
  const wrapped = async (url, init) => {
    calls.push({ url, init })
    return fetchImpl(url, init, calls.length)
  }
  const { HooksSection } = loadPlugin({ React: runtime.React, timers, fetch: wrapped })
  const mounted = runtime.mount(HooksSection, {
    sessionId: 's1',
    t: (key) => key,
    renderFactorySlot: () => null,
  })
  return { runtime, timers, calls, mounted }
}

test('HooksSection consumes SSE snapshots and updates, ignores stale revisions, and reconnects on gaps', async () => {
  const streams = []
  const fetchImpl = async () => {
    const stream = createSseStream()
    streams.push(stream)
    return stream.response
  }
  const { calls, mounted } = mountHooks(fetchImpl)
  await settle()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'api/dsh-hooks/session/stream?sessionId=s1&limit=200')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.cache, 'no-store')
  assert.equal(calls[0].init.headers.accept, 'text/event-stream')

  streams[0].send(': keep-alive\n' + sseFrame('snapshot', {
    ok: true,
    sessionId: 's1',
    total: 2,
    retained: 2,
    revision: 1,
    counts: { blocked: 1 },
    events: [
      { id: 'e1', at: 1700000000000, event: 'PreToolUse', outcome: 'blocked', durationMs: 5, runs: [] },
    ],
  }))
  await settle()
  let rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].props['data-hooks-event'], 'PreToolUse')
  assert.equal(rows[0].props['data-hooks-outcome'], 'blocked')

  streams[0].send(sseFrame('update', {
    ok: true,
    sessionId: 's1',
    revision: 2,
    total: 3,
    retained: 3,
    counts: { blocked: 1, replaced: 1 },
    event: { id: 'e2', at: 1700000001000, event: 'PostToolUse', outcome: 'replaced', durationMs: 3, runs: [] },
  }))
  await settle()
  rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].props['data-hooks-event'], 'PostToolUse')
  assert.equal(rows[0].props['data-hooks-outcome'], 'replaced')

  streams[0].send(sseFrame('update', {
    ok: true,
    sessionId: 's1',
    revision: 2,
    total: 4,
    retained: 4,
    counts: {},
    event: { id: 'e3', at: 1700000002000, event: 'Stale', outcome: 'allowed', durationMs: 1, runs: [] },
  }))
  await settle()
  rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
  assert.equal(rows.length, 2)

  streams[0].send(sseFrame('update', {
    ok: true,
    sessionId: 's1',
    revision: 5,
    total: 4,
    retained: 4,
    counts: {},
    event: { id: 'e4', at: 1700000003000, event: 'Gap', outcome: 'allowed', durationMs: 1, runs: [] },
  }))
  await settle()
  assert.equal(calls.length, 2)

  streams[1].send(sseFrame('snapshot', {
    ok: true,
    sessionId: 's1',
    total: 5,
    retained: 5,
    revision: 5,
    counts: {},
    events: [
      { id: 'e5', at: 1700000004000, event: 'Resynced', outcome: 'observed', durationMs: 1, runs: [] },
    ],
  }))
  await settle()
  rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].props['data-hooks-event'], 'Resynced')

  mounted.unmount()
  assert.equal(calls[1].init.signal.aborted, true)
})

test('HooksSection falls back to JSON polling on 404 and on non-SSE content types', async () => {
  {
    const { calls, timers, mounted } = mountHooks(async (url) => {
      if (url.startsWith('api/dsh-hooks/session/stream')) {
        return { ok: false, status: 404, headers: { get: () => 'text/html' } }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          sessionId: 's1',
          total: 1,
          retained: 1,
          revision: 1,
          counts: {},
          events: [{ id: 'p1', at: 1700000000000, event: 'Polled', outcome: 'allowed', durationMs: 2, runs: [] }],
        }),
      }
    })
    await settle()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url, 'api/dsh-hooks/session?sessionId=s1&limit=200')
    assert.equal(calls[1].init.headers.accept, 'application/json')
    const rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].props['data-hooks-event'], 'Polled')
    assert.equal(timers.pending().length, 1)
    assert.equal(timers.pending()[0].delay, 2000)
    timers.runAll()
    await settle()
    assert.equal(calls.length, 3)
    mounted.unmount()
  }
  {
    const { calls, mounted } = mountHooks(async (url) => {
      if (url.startsWith('api/dsh-hooks/session/stream')) {
        return { ok: true, status: 200, headers: { get: () => 'application/json' } }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          sessionId: 's1',
          total: 1,
          retained: 1,
          revision: 1,
          counts: {},
          events: [{ id: 'p2', at: 1700000000000, event: 'Polled2', outcome: 'allowed', durationMs: 2, runs: [] }],
        }),
      }
    })
    await settle()
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url, 'api/dsh-hooks/session?sessionId=s1&limit=200')
    const rows = findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined)
    assert.equal(rows[0].props['data-hooks-event'], 'Polled2')
    mounted.unmount()
  }
})

test('HooksSection shows stale error, backs off exponentially, and retry reconnects immediately', async () => {
  const streams = []
  const { calls, timers, mounted } = mountHooks(async () => {
    const stream = createSseStream()
    streams.push(stream)
    return stream.response
  })
  await settle()
  assert.equal(calls.length, 1)

  streams[0].send(sseFrame('snapshot', {
    ok: true,
    sessionId: 's1',
    total: 1,
    retained: 1,
    revision: 1,
    counts: {},
    events: [{ id: 'e1', at: 1700000000000, event: 'PreToolUse', outcome: 'allowed', durationMs: 1, runs: [] }],
  }))
  await settle()
  assert.equal(findAll(mounted.getTree(), (el) => el.props && el.props['data-hooks-event'] !== undefined).length, 1)

  streams[0].error()
  await settle()
  assert.ok(findAll(mounted.getTree(), (el) => el.props?.role === 'status').some((el) => textOf(el) === 'error.stale'))
  assert.equal(timers.pending().length, 1)
  assert.equal(timers.pending()[0].delay, 500)
  assert.equal(calls.length, 1)

  timers.runAll()
  await settle()
  assert.equal(calls.length, 2)

  streams[1].error()
  await settle()
  assert.equal(timers.pending().length, 1)
  assert.equal(timers.pending()[0].delay, 1000)
  assert.equal(calls.length, 2)

  const retry = findElement(mounted.getTree(), (el) => el.type === 'button' && textOf(el) === 'error.retry')
  assert.ok(retry)
  retry.props.onClick()
  await settle()
  assert.equal(calls.length, 3)
  assert.equal(timers.pending().length, 0)

  streams[2].send(sseFrame('snapshot', {
    ok: true,
    sessionId: 's1',
    total: 1,
    retained: 1,
    revision: 1,
    counts: {},
    events: [{ id: 'e1', at: 1700000000000, event: 'PreToolUse', outcome: 'allowed', durationMs: 1, runs: [] }],
  }))
  await settle()
  assert.ok(!findAll(mounted.getTree(), (el) => el.props?.role === 'status').some((el) => textOf(el) === 'error.stale'))

  streams[2].error()
  await settle()
  assert.equal(timers.pending().length, 1)
  assert.equal(timers.pending()[0].delay, 500)

  mounted.unmount()
  assert.equal(timers.pending().length, 0)
})