import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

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
  for (const outcome of ['allowed', 'blocked', 'asked', 'context', 'timeout', 'error', 'observed']) {
    assert.ok(`outcome.${outcome}` in en)
    assert.ok(`outcome.${outcome}` in zh)
  }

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
