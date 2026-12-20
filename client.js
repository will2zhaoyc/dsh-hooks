window.__ModuleLoader__.load({
  id: '@will2zhaoyc/dsh-hooks',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const NS = 'dsh-hooks'
    const API_PATH = 'api/dsh-hooks/session'
    const STREAM_PATH = 'api/dsh-hooks/session/stream'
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
      },
    }
  },
})
