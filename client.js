window.__ModuleLoader__.load({
  id: '@will2zhaoyc/dsh-hooks',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const NS = 'dsh-hooks'
    const API_PATH = 'api/dsh-hooks/session'
    const STREAM_PATH = 'api/dsh-hooks/session/stream'
    const VALIDATE_PATH = 'api/dsh-hooks/validate'
    const PAGE_LIMIT = 200
    const VISIBLE_LIMIT = 5
    const POLL_MS = 2000
    const CLOCK_FORMAT = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })

    const EN = {
      'section.title': 'Hook events',
      'summary.events': '{count} events',
      'summary.window': 'Latest {shown} of {total} events',
      'summary.blocked': '{count} blocked',
      'summary.asked': '{count} approval requests',
      'summary.errors': '{count} failed',
      'outcome.allowed': 'Allowed',
      'outcome.blocked': 'Blocked',
      'outcome.asked': 'Approval requested',
      'outcome.context': 'Context added',
      'outcome.timeout': 'Timed out',
      'outcome.error': 'Failed',
      'outcome.observed': 'Observed',
      'outcome.replaced': 'Output replaced',
      'hooks.count': '{count} hooks',
      'fold.more': 'Show {count} more',
      'fold.less': 'Show less',
      'fold.name': '{label} (hook events)',
      'detail.meta': 'Time: {time} · Duration: {duration}',
      'detail.exit': 'exit {code}',
      'error.load': 'Could not load hook events.',
      'error.stale': 'Showing the last loaded hook events.',
      'error.retry': 'Retry',
      'config.summary': 'Hook configuration',
      'config.title': 'Hooks configuration',
      'config.loading': 'Loading hooks configuration…',
      'config.unavailable': 'Hooks configuration is unavailable.',
      'config.readonly': 'This configuration is read-only.',
      'config.field.enabled': 'Enabled',
      'config.field.hooks': 'Hooks',
      'config.field.hooksHelp': 'JSON object mapping hook events to matchers and commands.',
      'config.field.systemPrompt': 'System prompt',
      'config.field.systemPromptHelp': 'Text appended to the session system prompt while hooks are enabled.',
      'config.field.yamlOnly': 'env and systemPromptOrder are YAML-only settings; edit them in the profile config file.',
      'config.error.invalidJson': 'Hooks must be valid JSON: {message}',
      'config.error.hooksObject': 'Hooks must be a JSON object.',
      'config.validation.validating': 'Validating…',
      'config.validation.valid': 'Validation passed.',
      'config.validation.unavailable': 'Validation is unavailable; saving is disabled until validation succeeds.',
      'config.validation.severity.error': 'Error',
      'config.validation.severity.warning': 'Warning',
      'config.save': 'Save',
      'config.saving': 'Saving…',
      'config.saved': 'Saved.',
      'config.saveRejected': 'Save was rejected; your changes are kept.',
      'config.saveError': 'Could not save hooks configuration.',
    }

    const ZH = {
      'section.title': '钩子事件',
      'summary.events': '{count} 次事件',
      'summary.window': '最近 {shown} / {total} 次事件',
      'summary.blocked': '{count} 次拦截',
      'summary.asked': '{count} 次确认请求',
      'summary.errors': '{count} 次异常',
      'outcome.allowed': '已放行',
      'outcome.blocked': '已拦截',
      'outcome.asked': '已请求确认',
      'outcome.context': '已注入上下文',
      'outcome.timeout': '已超时',
      'outcome.error': '执行失败',
      'outcome.observed': '已记录',
      'outcome.replaced': '已替换输出',
      'hooks.count': '{count} 个钩子',
      'fold.more': '展开其余 {count} 条',
      'fold.less': '收起',
      'fold.name': '{label}（钩子事件）',
      'detail.meta': '时间：{time} · 耗时：{duration}',
      'detail.exit': '退出码 {code}',
      'error.load': '无法加载钩子事件。',
      'error.stale': '当前显示上次加载的钩子事件。',
      'error.retry': '重试',
      'config.summary': '钩子配置',
      'config.title': '钩子配置',
      'config.loading': '正在加载钩子配置…',
      'config.unavailable': '钩子配置不可用。',
      'config.readonly': '当前配置为只读。',
      'config.field.enabled': '启用',
      'config.field.hooks': '钩子',
      'config.field.hooksHelp': '映射钩子事件到匹配器与命令的 JSON 对象。',
      'config.field.systemPrompt': '系统提示词',
      'config.field.systemPromptHelp': '启用钩子时追加到会话系统提示词的文本。',
      'config.field.yamlOnly': 'env 和 systemPromptOrder 仅支持 YAML 配置，请在 profile 配置文件中编辑。',
      'config.error.invalidJson': '钩子配置必须是合法 JSON：{message}',
      'config.error.hooksObject': '钩子配置必须是 JSON 对象。',
      'config.validation.validating': '正在校验…',
      'config.validation.valid': '校验通过。',
      'config.validation.unavailable': '校验服务不可用，在校验成功前无法保存。',
      'config.validation.severity.error': '错误',
      'config.validation.severity.warning': '警告',
      'config.save': '保存',
      'config.saving': '保存中…',
      'config.saved': '已保存。',
      'config.saveRejected': '保存被拒绝，修改已保留。',
      'config.saveError': '无法保存钩子配置。',
    }

    const CSS = `
.dsh-hooks-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  padding: 0 6px 4px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.dsh-hooks-summary > span { white-space: nowrap; }
.dsh-hooks-sep { opacity: 0.6; }
.dsh-hooks-summary [data-outcome='blocked'],
.dsh-hooks-summary [data-outcome='asked'],
.dsh-hooks-summary [data-outcome='error'] {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-hooks-dot[data-outcome='allowed'] { background: var(--dsw-alias-state-success-primary); }
.dsh-hooks-dot[data-outcome='blocked'],
.dsh-hooks-dot[data-outcome='error'] { background: var(--dsw-alias-state-error-primary); }
.dsh-hooks-dot[data-outcome='asked'],
.dsh-hooks-dot[data-outcome='timeout'] { background: var(--dsw-alias-state-warn-primary); }
.dsh-hooks-dot[data-outcome='context'] { background: var(--dsw-alias-brand-primary); }
.dsh-hooks-dot[data-outcome='replaced'] { background: var(--dsw-alias-brand-primary); }
.dsh-hooks-dot[data-outcome='observed'] { background: var(--dsw-alias-state-idle-primary); }
.dsh-hooks-row { font-variant-numeric: tabular-nums; }
.dsh-hooks-dot {
  display: inline-block;
  box-sizing: border-box;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}
.dsh-hooks-row-detail { min-width: 0; }
.dsh-hooks-trailing {
  pointer-events: none;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-hooks-trailing-inner { display: inline-flex; align-items: center; gap: 2px; }
.dsh-hooks-chevron { display: block; flex: none; }
.dsh-hooks-details {
  margin: 0 6px 4px 30px;
  padding: 4px 0 6px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 17px;
  overflow-wrap: anywhere;
}
.dsh-hooks-details-meta {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-hooks-details-title {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  overflow-wrap: anywhere;
}
.dsh-hooks-runs {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
.dsh-hooks-run-line {
  color: var(--dsw-alias-label-secondary);
}
.dsh-hooks-run-outcome { color: var(--dsw-alias-label-primary); }
.dsh-hooks-dim { color: var(--dsw-alias-label-secondary); }
.dsh-hooks-reason {
  margin-top: 2px;
  padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
}
.dsh-hooks-reason + .dsh-hooks-runs { margin-top: 6px; }
.dsh-hooks-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  padding: 0 6px 4px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
}
.dsh-hooks-error button {
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.dsh-hooks-error button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
  border-radius: 2px;
}
.dsh-hooks-config {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13, var(--dsw-font-xxs-12));
}
.dsh-hooks-config-title {
  font-weight: 600;
}
.dsh-hooks-config-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsh-hooks-config-check {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}
.dsh-hooks-config-label {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-hooks-config-help,
.dsh-hooks-config-note {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 17px;
}
.dsh-hooks-config textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 64px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-l0, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  resize: vertical;
}
.dsh-hooks-config textarea.dsh-hooks-config-json {
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 17px;
  white-space: pre;
}
.dsh-hooks-config textarea[aria-invalid='true'] {
  border-color: var(--dsw-alias-state-error-primary);
}
.dsh-hooks-config-hints {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  line-height: 17px;
}
.dsh-hooks-config-hint {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-hooks-config-hint[data-severity='warning'] {
  color: var(--dsw-alias-state-warn-primary);
}
.dsh-hooks-config-status {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 17px;
}
.dsh-hooks-config-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.dsh-hooks-config-actions button {
  margin: 0;
  padding: 4px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-on-brand, #fff);
  font: inherit;
  cursor: pointer;
}
.dsh-hooks-config-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.dsh-hooks-config-actions button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
`

    function formatDuration(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value < 0) return '0ms'
      if (value < 1000) return `${Math.round(value)}ms`
      if (value < 60000) return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`
      const minutes = Math.floor(value / 60000)
      const seconds = Math.round((value % 60000) / 1000)
      return `${minutes}m ${seconds}s`
    }

    function formatClock(at) {
      const date = new Date(at)
      if (Number.isNaN(date.getTime())) return ''
      return CLOCK_FORMAT.format(date)
    }

    function formatDateTime(at) {
      const date = new Date(at)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleString()
    }

    function outcomeLabel(t, outcome) {
      return t(`outcome.${outcome}`)
    }

    function eventTitle(event) {
      return event.subject ? `${event.event} · ${event.subject}` : event.event
    }

    function runsSummary(t, runs) {
      if (!Array.isArray(runs) || runs.length === 0) return ''
      if (runs.length === 1) return runs[0].hook
      return t('hooks.count', { count: runs.length })
    }

    function detailText(t, event) {
      const outcome = outcomeLabel(t, event.outcome)
      const flagged = event.outcome !== 'allowed' && event.outcome !== 'observed'
      const runReason = Array.isArray(event.runs)
        ? event.runs.find((run) => typeof run.reason === 'string' && run.reason.trim())?.reason
        : undefined
      const reason = event.reason || (flagged ? runReason : undefined)
      if (typeof reason === 'string' && reason.trim()) return `${outcome} · ${reason.trim()}`
      const summary = runsSummary(t, event.runs)
      return summary ? `${outcome} · ${summary}` : outcome
    }

    function Chevron({ open }) {
      return h(
        'svg',
        {
          className: 'dsh-hooks-chevron',
          width: 14,
          height: 14,
          viewBox: '0 0 14 14',
          fill: 'none',
          'aria-hidden': 'true',
        },
        h('path', {
          d: open ? 'M3.5 5.5 7 9l3.5-3.5' : 'M5.5 3.5 9 7l-3.5 3.5',
          stroke: 'currentColor',
          strokeWidth: 1.25,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function EventDetails({ event, t }) {
      const runs = Array.isArray(event.runs) ? event.runs : []
      const topReason = typeof event.reason === 'string' && event.reason.trim()
        && !runs.some((run) => run.reason === event.reason)
        ? event.reason.trim()
        : ''
      return h(
        'div',
        { className: 'dsh-hooks-details' },
        h('div', { className: 'dsh-hooks-details-title' }, eventTitle(event)),
        h(
          'div',
          { className: 'dsh-hooks-details-meta' },
          t('detail.meta', {
            time: formatDateTime(event.at),
            duration: formatDuration(event.durationMs),
          }),
        ),
        topReason ? h('div', { className: 'dsh-hooks-reason' }, topReason) : null,
        runs.length > 0
          ? h(
              'ul',
              { className: 'dsh-hooks-runs' },
              runs.map((run, index) => h(
                'li',
                { key: index },
                h(
                  'div',
                  { className: 'dsh-hooks-run-line' },
                  h(
                    'span',
                    { className: 'dsh-hooks-run-outcome', 'data-outcome': run.outcome },
                    outcomeLabel(t, run.outcome),
                  ),
                  h(
                    'span',
                    { className: 'dsh-hooks-dim' },
                    ` · ${run.hook} · ${formatDuration(run.durationMs)}`,
                  ),
                  typeof run.code === 'number' && run.code !== 0
                    ? h('span', { className: 'dsh-hooks-dim' }, ` · ${t('detail.exit', { code: run.code })}`)
                    : null,
                ),
                typeof run.reason === 'string' && run.reason.trim()
                  ? h('div', { className: 'dsh-hooks-reason' }, run.reason)
                  : null,
              )),
            )
          : null,
      )
    }

    function isPlainObject(value) {
      return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    }

    function readConfigSnapshot(settings) {
      if (!settings || typeof settings.getSnapshot !== 'function') return null
      try {
        const snapshot = settings.getSnapshot()
        return snapshot && typeof snapshot === 'object' ? snapshot : null
      } catch {
        return null
      }
    }

    function configSnapshotState(snapshot) {
      if (!snapshot) return 'loading'
      const status = typeof snapshot.status === 'string' ? snapshot.status : ''
      if (status === 'ready' || status === 'ok') return 'ready'
      if (status === 'loading' || status === 'pending' || status === 'idle') return 'loading'
      if (status === 'unavailable' || status === 'disabled' || status === 'error') return 'unavailable'
      return snapshot.value != null ? 'ready' : 'loading'
    }

    function draftFromConfigSnapshot(snapshot) {
      const value = snapshot && isPlainObject(snapshot.value) ? snapshot.value : {}
      const hooks = isPlainObject(value.hooks) ? value.hooks : {}
      let hooksText = '{}'
      try {
        hooksText = JSON.stringify(hooks, null, 2)
      } catch {
        hooksText = '{}'
      }
      return {
        enabled: value.enabled === true,
        hooksText,
        systemPrompt: typeof value.systemPrompt === 'string' ? value.systemPrompt : '',
        revision: snapshot && snapshot.revision !== undefined ? snapshot.revision : null,
      }
    }

    function parseHooksText(text) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        return {
          errorKey: 'config.error.invalidJson',
          message: error && error.message ? String(error.message) : '',
        }
      }
      if (!isPlainObject(parsed)) return { errorKey: 'config.error.hooksObject', message: '' }
      return { value: parsed }
    }

    function normalizeHints(hints) {
      if (!Array.isArray(hints)) return []
      const result = []
      for (const hint of hints) {
        if (!isPlainObject(hint)) continue
        let path = ''
        if (Array.isArray(hint.path)) path = hint.path.join('.')
        else if (hint.path != null) path = String(hint.path)
        result.push({
          path,
          message: hint.message == null ? '' : String(hint.message),
          severity: hint.severity === 'error' ? 'error' : 'warning',
        })
      }
      return result
    }

    function ConfigSection(props) {
      const { settings, view, t } = props || {}
      if (view === 'summary') return t('config.summary')

      const [snapshot, setSnapshot] = useState(() => readConfigSnapshot(settings))
      const [draft, setDraft] = useState(() => draftFromConfigSnapshot(readConfigSnapshot(settings)))
      const [saving, setSaving] = useState(false)
      const [saveState, setSaveState] = useState(null)
      const [validation, setValidation] = useState({ status: 'idle', hints: [] })

      const snapshotState = configSnapshotState(snapshot)
      const snapshotReady = snapshotState === 'ready'
      const snapshotRevision = snapshot && snapshot.revision !== undefined ? snapshot.revision : null
      const hooksText = draft ? draft.hooksText : ''
      const draftRevision = draft ? draft.revision : null

      useEffect(() => {
        let active = true
        if (!settings || typeof settings.getSnapshot !== 'function' || typeof settings.subscribe !== 'function') {
          setSnapshot(null)
          return undefined
        }
        const sync = () => {
          if (!active) return
          setSnapshot(readConfigSnapshot(settings))
        }
        sync()
        let dispose
        try {
          dispose = settings.subscribe(sync)
        } catch {
          dispose = null
        }
        return () => {
          active = false
          if (typeof dispose === 'function') dispose()
        }
      }, [settings])

      useEffect(() => {
        if (!snapshot || !snapshotReady) return
        setDraft(draftFromConfigSnapshot(snapshot))
        setValidation({ status: 'idle', hints: [] })
        setSaveState((current) => (current === 'saved' ? current : null))
      }, [snapshotRevision, snapshotReady])

      useEffect(() => {
        if (!draft || !snapshotReady) return undefined
        const parsed = parseHooksText(draft.hooksText)
        if (parsed.errorKey) {
          setValidation({ status: 'idle', hints: [] })
          return undefined
        }
        const controller = new AbortController()
        let active = true
        setValidation({ status: 'validating', hints: [] })
        const timer = setTimeout(async () => {
          try {
            const response = await fetch(VALIDATE_PATH, {
              method: 'POST',
              cache: 'no-store',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({ hooks: parsed.value }),
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const payload = await response.json()
            if (!payload || payload.ok !== true || typeof payload.valid !== 'boolean') {
              throw new Error(payload?.error?.message || 'invalid validation response')
            }
            if (!active) return
            setValidation({
              status: payload.valid ? 'valid' : 'invalid',
              hints: normalizeHints(payload.hints),
            })
          } catch (error) {
            if (!active || error?.name === 'AbortError') return
            setValidation({ status: 'unavailable', hints: [] })
          }
        }, 250)
        return () => {
          active = false
          clearTimeout(timer)
          controller.abort()
        }
      }, [hooksText, draftRevision, snapshotReady])

      const displayStatus = !settings ? 'unavailable' : snapshotState
      if (displayStatus !== 'ready' || !draft) {
        return h(
          'div',
          { className: 'dsh-hooks-config' },
          h('style', { 'data-dsh-hooks-style': '' }, CSS),
          h('div', { className: 'dsh-hooks-config-title' }, t('config.title')),
          h(
            'div',
            { className: 'dsh-hooks-config-status', role: 'status' },
            t(displayStatus === 'loading' ? 'config.loading' : 'config.unavailable'),
          ),
        )
      }

      const writable = Boolean(snapshot && snapshot.writable)
      const parsedLocal = parseHooksText(draft.hooksText)
      const localError = parsedLocal.errorKey ? parsedLocal : null
      const errorHints = validation.hints.filter((hint) => hint.severity === 'error')
      const hasErrorHint = errorHints.length > 0
      const validationReady = validation.status === 'valid' || validation.status === 'invalid'
      const saveDisabled = !writable || saving || Boolean(localError) || hasErrorHint || !validationReady
      const hintForField = (field) => {
        for (const hint of errorHints) {
          if (hint.path === field || hint.path.startsWith(`${field}.`) || hint.path.startsWith(`${field}[`)) {
            return hint
          }
        }
        return null
      }
      const hooksErrorHint = hintForField('hooks')
      const systemPromptErrorHint = hintForField('systemPrompt')
      const enabledErrorHint = hintForField('enabled')

      const updateDraft = (patch) => {
        setDraft((current) => (current ? { ...current, ...patch } : current))
        setSaveState(null)
      }

      const handleSave = async () => {
        if (saveDisabled || !draft || !settings || typeof settings.mutate !== 'function') return
        const parsed = parseHooksText(draft.hooksText)
        if (parsed.errorKey) return
        setSaving(true)
        setSaveState(null)
        try {
          const ok = await settings.mutate(
            [
              { op: 'set', path: ['enabled'], value: draft.enabled },
              { op: 'set', path: ['hooks'], value: parsed.value },
              { op: 'set', path: ['systemPrompt'], value: draft.systemPrompt },
            ],
            snapshot ? snapshot.revision : draft.revision,
          )
          setSaveState(ok === true ? 'saved' : 'rejected')
        } catch {
          setSaveState('error')
        } finally {
          setSaving(false)
        }
      }

      const hintNodes = validation.hints.map((hint, index) => {
        const severityLabel = t(`config.validation.severity.${hint.severity}`)
        const parts = [severityLabel]
        if (hint.path) parts.push(hint.path)
        if (hint.message) parts.push(hint.message)
        return h(
          'div',
          {
            key: `hint-${index}`,
            className: 'dsh-hooks-config-hint',
            'data-severity': hint.severity,
            role: hint.severity === 'error' ? 'alert' : 'status',
          },
          parts.join(' · '),
        )
      })

      return h(
        'div',
        { className: 'dsh-hooks-config' },
        h('style', { 'data-dsh-hooks-style': '' }, CSS),
        h('div', { className: 'dsh-hooks-config-title' }, t('config.title')),
        h(
          'label',
          { className: 'dsh-hooks-config-field dsh-hooks-config-check' },
          h('input', {
            type: 'checkbox',
            checked: draft.enabled,
            disabled: !writable || saving,
            'aria-invalid': enabledErrorHint ? 'true' : 'false',
            onChange: (event) => updateDraft({
              enabled: Boolean(event && event.target ? event.target.checked : event),
            }),
          }),
          h('span', { className: 'dsh-hooks-config-label' }, t('config.field.enabled')),
        ),
        h(
          'label',
          { className: 'dsh-hooks-config-field' },
          h('span', { className: 'dsh-hooks-config-label' }, t('config.field.hooks')),
          h('textarea', {
            className: 'dsh-hooks-config-json dsh-hooks-config-hooks',
            value: draft.hooksText,
            rows: 10,
            spellCheck: false,
            disabled: !writable || saving,
            'aria-invalid': localError || hooksErrorHint ? 'true' : 'false',
            onChange: (event) => updateDraft({
              hooksText: String(event && event.target ? event.target.value : ''),
            }),
          }),
          h('span', { className: 'dsh-hooks-config-help' }, t('config.field.hooksHelp')),
        ),
        h(
          'label',
          { className: 'dsh-hooks-config-field' },
          h('span', { className: 'dsh-hooks-config-label' }, t('config.field.systemPrompt')),
          h('textarea', {
            className: 'dsh-hooks-config-system-prompt',
            value: draft.systemPrompt,
            rows: 4,
            disabled: !writable || saving,
            'aria-invalid': systemPromptErrorHint ? 'true' : 'false',
            onChange: (event) => updateDraft({
              systemPrompt: String(event && event.target ? event.target.value : ''),
            }),
          }),
          h('span', { className: 'dsh-hooks-config-help' }, t('config.field.systemPromptHelp')),
        ),
        h('div', { className: 'dsh-hooks-config-note' }, t('config.field.yamlOnly')),
        !writable
          ? h('div', { className: 'dsh-hooks-config-note', role: 'status' }, t('config.readonly'))
          : null,
        h(
          'div',
          { className: 'dsh-hooks-config-hints', 'aria-live': 'polite' },
          localError
            ? h(
                'div',
                { className: 'dsh-hooks-config-hint', 'data-severity': 'error', role: 'alert' },
                t(localError.errorKey, { message: localError.message || '' }),
              )
            : null,
          validation.status === 'unavailable'
            ? h(
                'div',
                { className: 'dsh-hooks-config-hint', 'data-severity': 'error', role: 'alert' },
                t('config.validation.unavailable'),
              )
            : null,
          validation.status === 'validating'
            ? h('div', { className: 'dsh-hooks-config-status', role: 'status' }, t('config.validation.validating'))
            : null,
          validation.status === 'valid'
            ? h('div', { className: 'dsh-hooks-config-status', role: 'status' }, t('config.validation.valid'))
            : null,
          hintNodes,
        ),
        h(
          'div',
          { className: 'dsh-hooks-config-actions' },
          h(
            'button',
            {
              type: 'button',
              disabled: saveDisabled,
              onClick: handleSave,
            },
            t(saving ? 'config.saving' : 'config.save'),
          ),
          saveState === 'saved'
            ? h('span', { className: 'dsh-hooks-config-status', role: 'status' }, t('config.saved'))
            : null,
          saveState === 'rejected'
            ? h('span', { className: 'dsh-hooks-config-hint', 'data-severity': 'error', role: 'alert' }, t('config.saveRejected'))
            : null,
          saveState === 'error'
            ? h('span', { className: 'dsh-hooks-config-hint', 'data-severity': 'error', role: 'alert' }, t('config.saveError'))
            : null,
        ),
      )
    }

    function HooksSection({ sessionId, t, renderFactorySlot }) {
      const [data, setData] = useState(null)
      const [folded, setFolded] = useState(false)
      const [openId, setOpenId] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [retryKey, setRetryKey] = useState(0)

      useEffect(() => {
        setFolded(false)
        setOpenId(null)
      }, [sessionId])

      useEffect(() => {
        let stopped = false
        let timer = null
        let controller = null
        let backoff = 500
        let localData = data && data.sessionId === sessionId ? data : null

        const startPolling = () => {
          if (stopped) return
          const schedule = () => {
            if (stopped) return
            timer = setTimeout(load, POLL_MS)
          }
          const load = async () => {
            if (stopped) return
            const abort = new AbortController()
            controller = abort
            try {
              const query = `sessionId=${encodeURIComponent(sessionId)}&limit=${PAGE_LIMIT}`
              const response = await fetch(`${API_PATH}?${query}`, {
                method: 'GET',
                cache: 'no-store',
                headers: { accept: 'application/json' },
                signal: abort.signal,
              })
              if (!response.ok) throw new Error(`HTTP ${response.status}`)
              const payload = await response.json()
              if (!payload || payload.ok !== true || !Array.isArray(payload.events)) {
                throw new Error(payload?.error?.message || 'invalid hook event response')
              }
              if (stopped) return
              localData = payload.sessionId === sessionId ? payload : localData
              setLoadError(null)
              setData((current) => {
                if (
                  current
                  && current.sessionId === payload.sessionId
                  && current.revision === payload.revision
                  && current.total === payload.total
                  && current.retained === payload.retained
                ) return current
                return payload
              })
            } catch (error) {
              if (stopped || error?.name === 'AbortError') return
              setLoadError(sessionId)
              console.warn('[dsh-hooks] could not load session hook events:', error?.message || error)
            } finally {
              if (!stopped) schedule()
            }
          }
          void load()
        }

        const scheduleReconnect = () => {
          if (stopped) return
          const delay = backoff
          backoff = Math.min(backoff * 2, 8000)
          timer = setTimeout(() => {
            timer = null
            void connect()
          }, delay)
        }

        const connect = async () => {
          if (stopped) return
          const abort = new AbortController()
          controller = abort
          const query = `sessionId=${encodeURIComponent(sessionId)}&limit=${PAGE_LIMIT}`
          let response
          try {
            response = await fetch(`${STREAM_PATH}?${query}`, {
              method: 'GET',
              cache: 'no-store',
              headers: { accept: 'text/event-stream' },
              signal: abort.signal,
            })
          } catch (error) {
            if (stopped || abort.signal.aborted || error?.name === 'AbortError') return
            setLoadError(sessionId)
            console.warn('[dsh-hooks] could not open hook event stream:', error?.message || error)
            scheduleReconnect()
            return
          }
          if (stopped) return
          if (response.status === 404 || response.status === 405 || response.status === 501) {
            startPolling()
            return
          }
          let contentType = ''
          try {
            contentType = response.headers && typeof response.headers.get === 'function'
              ? String(response.headers.get('content-type') || '')
              : ''
          } catch {
            contentType = ''
          }
          if (!contentType.toLowerCase().includes('text/event-stream')) {
            startPolling()
            return
          }
          if (!response.ok || !response.body || typeof response.body.getReader !== 'function') {
            setLoadError(sessionId)
            console.warn('[dsh-hooks] hook event stream unavailable:', `HTTP ${response.status}`)
            scheduleReconnect()
            return
          }

          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let eventName = ''
          let dataLines = []
          let resync = false
          let snapshotReceived = false

          const handleFrame = (name, payload) => {
            if (!payload || typeof payload !== 'object') return
            if (name === 'snapshot') {
              if (payload.ok !== true || !Array.isArray(payload.events)) return
              localData = payload.sessionId === sessionId ? payload : null
              backoff = 500
              snapshotReceived = true
              setLoadError(null)
              setData(payload)
              return
            }
            if (name !== 'update') return
            if (payload.ok !== true) return
            if (!payload.event || typeof payload.event !== 'object' || Array.isArray(payload.event)) return
            if (payload.sessionId && payload.sessionId !== sessionId) return
            const current = localData && localData.sessionId === sessionId ? localData : null
            if (!current) {
              resync = true
              return
            }
            const nextRevision = Number(payload.revision)
            const currentRevision = Number(current.revision)
            if (!Number.isFinite(nextRevision) || !Number.isFinite(currentRevision)) {
              resync = true
              return
            }
            if (nextRevision <= currentRevision) return
            if (nextRevision > currentRevision + 1) {
              resync = true
              return
            }
            const currentEvents = Array.isArray(current.events) ? current.events : []
            const merged = {
              ...current,
              sessionId,
              total: Number.isFinite(payload.total) ? payload.total : current.total,
              retained: Number.isFinite(payload.retained) ? payload.retained : current.retained,
              revision: nextRevision,
              counts: payload.counts && typeof payload.counts === 'object' ? payload.counts : current.counts,
              events: [payload.event, ...currentEvents].slice(0, PAGE_LIMIT),
            }
            localData = merged
            setLoadError(null)
            setData(merged)
          }

          const dispatchFrame = () => {
            const name = eventName || 'message'
            const dataText = dataLines.join('\n')
            eventName = ''
            dataLines = []
            if (!dataText) return
            let payload
            try {
              payload = JSON.parse(dataText)
            } catch {
              return
            }
            handleFrame(name, payload)
          }

          const handleLine = (rawLine) => {
            const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
            if (line === '') {
              dispatchFrame()
              return
            }
            if (line.startsWith(':')) return
            const separator = line.indexOf(':')
            const field = separator === -1 ? line : line.slice(0, separator)
            let value = separator === -1 ? '' : line.slice(separator + 1)
            if (value.startsWith(' ')) value = value.slice(1)
            if (field === 'event') eventName = value
            else if (field === 'data') dataLines.push(value)
          }

          let failed = false
          try {
            while (!stopped && !resync) {
              const chunk = await reader.read()
              if (chunk.done) break
              buffer += decoder.decode(chunk.value, { stream: true })
              let newline = buffer.indexOf('\n')
              while (newline !== -1) {
                const line = buffer.slice(0, newline)
                buffer = buffer.slice(newline + 1)
                handleLine(line)
                if (stopped || resync) break
                newline = buffer.indexOf('\n')
              }
            }
          } catch (error) {
            if (stopped || abort.signal.aborted || error?.name === 'AbortError') return
            failed = true
            setLoadError(sessionId)
            console.warn('[dsh-hooks] hook event stream error:', error?.message || error)
          }
          if (stopped) return
          if (resync) {
            try {
              await reader.cancel()
            } catch {
              // ignore
            }
            controller = null
            void connect()
            return
          }
          try {
            await reader.cancel()
          } catch {
            // ignore
          }
          if (stopped) return
          if (!failed) {
            console.warn('[dsh-hooks] hook event stream closed; reconnecting')
          }
          if (!snapshotReceived || failed) setLoadError(sessionId)
          scheduleReconnect()
        }

        setLoadError(null)
        void connect()
        return () => {
          stopped = true
          clearTimeout(timer)
          controller?.abort()
        }
      }, [sessionId, retryKey])

      const current = data && data.sessionId === sessionId ? data : null
      const retry = () => setRetryKey((value) => value + 1)
      const errorRow = loadError === sessionId
        ? h(
            'div',
            { className: 'dsh-hooks-error' },
            h('span', { role: 'status' }, t(current ? 'error.stale' : 'error.load')),
            h('button', { type: 'button', onClick: retry }, t('error.retry')),
          )
        : null
      if (!current || !Number.isFinite(current.total) || current.total <= 0) {
        if (!errorRow) return null
        return h(
          React.Fragment,
          null,
          h('style', { 'data-dsh-hooks-style': '' }, CSS),
          errorRow,
        )
      }
      const events = Array.isArray(current.events) ? current.events : []
      if (events.length === 0) {
        if (!errorRow) return null
        return h(
          React.Fragment,
          null,
          h('style', { 'data-dsh-hooks-style': '' }, CSS),
          errorRow,
        )
      }

      const hiddenCount = events.length - VISIBLE_LIMIT
      const canFold = hiddenCount > 1
      const shown = folded || !canFold ? events : events.slice(0, VISIBLE_LIMIT)
      const counts = current.counts || {}
      const countLabel = current.total > events.length
        ? t('summary.window', { shown: events.length, total: current.total })
        : t('summary.events', { count: current.total })
      const summaryBits = [
        { key: 'events', text: countLabel },
      ]
      if (Number(counts.blocked) > 0) {
        summaryBits.push({
          key: 'blocked',
          text: t('summary.blocked', { count: counts.blocked }),
          outcome: 'blocked',
        })
      }
      if (Number(counts.asked) > 0) {
        summaryBits.push({
          key: 'asked',
          text: t('summary.asked', { count: counts.asked }),
          outcome: 'asked',
        })
      }
      const errors = Number(counts.error || 0) + Number(counts.timeout || 0)
      if (errors > 0) {
        summaryBits.push({
          key: 'errors',
          text: t('summary.errors', { count: errors }),
          outcome: 'error',
        })
      }
      const foldLabel = folded ? t('fold.less') : t('fold.more', { count: Math.max(0, hiddenCount) })

      return h(
        React.Fragment,
        null,
        h('style', { 'data-dsh-hooks-style': '' }, CSS),
        h(
          'div',
          { className: 'dsh-hooks-summary' },
          summaryBits.flatMap((bit, index) => {
            const children = []
            if (index > 0) {
              children.push(h('span', { key: `sep-${index}`, className: 'dsh-hooks-sep', 'aria-hidden': 'true' }, '·'))
            }
            children.push(h(
              'span',
              {
                key: bit.key,
                'data-outcome': bit.outcome,
              },
              bit.text,
            ))
            return children
          }),
        ),
        errorRow,
        shown.map((event) => {
          const open = openId === event.id
          const title = eventTitle(event)
          return h(
            React.Fragment,
            { key: event.id },
            h(
              'div',
              {
                className: 'dsh-hooks-row',
                'data-session-panel-row': '',
                'data-hooks-event': event.event,
                'data-hooks-outcome': event.outcome,
              },
              h(
                'button',
                {
                  type: 'button',
                  'data-row-part': 'body',
                  'aria-expanded': open,
                  title: `${title} · ${formatDateTime(event.at)}`,
                  onClick: () => setOpenId((currentId) => (currentId === event.id ? null : event.id)),
                },
                h(
                  'span',
                  { 'data-row-part': 'icon', 'aria-hidden': 'true' },
                  h('span', {
                    className: 'dsh-hooks-dot',
                    'data-outcome': event.outcome,
                  }),
                ),
                h(
                  'span',
                  { 'data-row-part': 'lines', className: 'dsh-hooks-row-detail' },
                  h('span', { 'data-row-part': 'content' }, title),
                  h('span', { 'data-row-part': 'detail' }, detailText(t, event)),
                ),
              ),
              h(
                'span',
                { 'data-row-part': 'trailing', className: 'dsh-hooks-trailing' },
                h(
                  'span',
                  { className: 'dsh-hooks-trailing-inner' },
                  h('span', null, formatClock(event.at)),
                  h(Chevron, { open }),
                ),
              ),
            ),
            open ? h(EventDetails, { key: 'details', event, t }) : null,
          )
        }),
        canFold
          ? renderFactorySlot('conversation.session.panel.fold', {
              expanded: folded,
              label: foldLabel,
              name: t('fold.name', { label: foldLabel }),
              onToggle: () => setFolded((value) => !value),
            })
          : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'en', EN))
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH))
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'dsh-hooks',
          order: 120,
          label: () => t('section.title'),
          locale: NS,
        }, HooksSection))
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms'], (scope) => {
            if (!scope || !scope.slots || !scope.configForms) return
            scope.slots.inject('plugins.row.config', () => scope.slots.register({
              name: 'plugins.row.config',
              key: '@will2zhaoyc/dsh-hooks#dsh-hooks',
              locale: NS,
              inject: () => ({ settings: scope.configForms.get('dsh-hooks') }),
            }, ConfigSection))
          })
        }
      },
    }
  },
})
