window.__ModuleLoader__.load({
  id: '@local/dsh-session-content-search',
  factory(require) {
    const React = require('react')
    const { createElement: h, useDeferredValue, useEffect, useMemo, useState } = React
    const id = '@local/dsh-session-content-search'
    const namespace = 'localSessionContentSearch'
    const kind = 'local-session-content-search'
    const pageSize = 25
    const resultBatch = 40
    const initialCorpus = { batches: [], phase: 'loading' }

    function reasoningForChat(text) {
      const open = '<signature>'
      if (open.startsWith(text)) return ''
      if (!text.startsWith(open)) return text
      const close = '</signature>'
      const end = text.indexOf(close, open.length)
      return end === -1 ? '' : text.slice(end + close.length).replace(/^(?:\r?\n)+/u, '')
    }

    function rowsFor(event) {
      const { data, seq, time } = event
      const row = (text, role, type, index, nodeId, reasoningIndex) => ({
        text, role, type, time, seq, nodeId, reasoningIndex, id: `${seq}:${index}`,
      })
      if (event.type === 'user/message' && event.surfaceOp === 'append' && data.source.kind === 'user') {
        return data.content.flatMap((block, index) => block.type === 'text'
          ? [row(block.text, 'user', 'text', index, data.id)] : [])
      }
      if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
        const nodeId = `${data.turn}:${data.step}`
        let reasoningIndex = 0
        return data.message.content.flatMap((block, index) => {
          if (block.type === 'text') return [row(block.text, 'assistant', 'text', index, nodeId)]
          if (block.type !== 'reasoning') return []
          const text = reasoningForChat(block.text)
          return text.trim() ? [row(text, 'assistant', 'reasoning', index, nodeId, reasoningIndex++)] : []
        })
      }
      if (event.type === 'tool/call') {
        return [row(`${data.name}\n${data.arguments}`, 'assistant', 'toolCall', 0, data.callId)]
      }
      if (event.type === 'tool/result' && event.surfaceOp === 'append') {
        return data.message.content.flatMap((block, index) => block.type === 'text'
          ? [row(block.text, 'tool', 'toolResult', index, data.message.source.callId)] : [])
      }
      return []
    }

    function rowsForPage(records) {
      return Array.from(records).reverse().flatMap(({ event }) => rowsFor(event))
    }

    function snippet(text, at, length) {
      let start = Math.max(0, at - 56)
      let end = Math.min(text.length, at + length + 84)
      if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
      if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end++
      const compact = value => value.replace(/\s+/gu, ' ')
      return {
        before: (start > 0 ? '…' : '') + compact(text.slice(start, at)),
        match: compact(text.slice(at, at + length)),
        after: compact(text.slice(at + length, end)) + (end < text.length ? '…' : ''),
      }
    }

    const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

    function findHits(batches, query, { roleFilter, reasoning, tools }, limit) {
      const hits = []
      if (!query) return { hits, more: false }
      const literal = new RegExp(escapePattern(query), 'giu')
      for (const batch of batches) {
        for (const entry of batch) {
          if (roleFilter !== 'all' && entry.role !== roleFilter) continue
          if (entry.type === 'reasoning' && !reasoning) continue
          if ((entry.type === 'toolCall' || entry.type === 'toolResult') && !tools) continue
          literal.lastIndex = 0
          for (let match = literal.exec(entry.text); match; match = literal.exec(entry.text)) {
            if (hits.length === limit) return { hits, more: true }
            const { role, type, time, seq, nodeId, reasoningIndex, id: entryId } = entry
            hits.push({
              id: `${entryId}:${match.index}`, role, type, time, seq, nodeId, reasoningIndex, offset: match.index,
              ...snippet(entry.text, match.index, match[0].length),
            })
          }
        }
      }
      return { hits, more: false }
    }

    async function readOlder(remote, request, snapshot, signal, update) {
      let page = snapshot
      while (page.hasMore && !signal.aborted) {
        const beforeSeq = page.records[0]?.event.seq
        if (!Number.isSafeInteger(beforeSeq) || beforeSeq <= 0) throw new Error('Missing history cursor')
        const result = await remote.events({ ...request, beforeSeq, throughSeq: snapshot.cursor }, signal)
        if (signal.aborted) return
        if (!result.ok) throw result.error
        page = result.value
        if (page.records[0]?.event.seq >= beforeSeq) throw new Error('History did not advance')
        const rows = rowsForPage(page.records)
        const phase = page.hasMore ? 'older' : 'ready'
        update(current => ({ batches: rows.length ? [...current.batches, rows] : current.batches, phase }))
      }
    }

    async function startHistory(remote, address, signal, update) {
      const older = new AbortController()
      const historySignal = AbortSignal.any([signal, older.signal])
      const request = { address, maxMessages: pageSize }
      const reportError = () => {
        if (!signal.aborted) update(current => ({ ...current, phase: 'error' }))
      }
      try {
        for await (const frame of remote.follow(request, signal)) {
          if (signal.aborted) break
          if (frame.type === 'snapshot') {
            update({ batches: [rowsForPage(frame.records)], phase: frame.hasMore ? 'older' : 'ready' })
            void readOlder(remote, request, frame, historySignal, update).catch(() => {
              if (!historySignal.aborted) reportError()
            })
          } else if (frame.type === 'event') {
            const rows = rowsFor(frame.event)
            if (rows.length) update(current => ({ ...current, batches: [rows, ...current.batches] }))
          }
        }
        reportError()
      } catch {
        reportError()
      } finally {
        older.abort()
      }
    }

    function nextPaint(signal) {
      return new Promise(resolve => {
        if (signal.aborted) return resolve()
        const frame = requestAnimationFrame(done)
        function done() {
          cancelAnimationFrame(frame)
          signal.removeEventListener('abort', done)
          resolve()
        }
        signal.addEventListener('abort', done, { once: true })
      })
    }

    async function waitFor(read, signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)])
      while (!deadline.aborted) {
        const value = read()
        if (value) return value
        await nextPaint(deadline)
      }
    }

    function waitForChatHistory(session, signal) {
      const ready = () => {
        const { openState, loadingOlder } = session.getSnapshot()
        return openState !== 'cold' && openState !== 'loading' && !loadingOlder
      }
      if (ready() || signal.aborted) return Promise.resolve()
      return new Promise(resolve => {
        const unsubscribe = session.subscribe(() => { if (ready()) done() })
        function done() {
          unsubscribe()
          signal.removeEventListener('abort', done)
          resolve()
        }
        signal.addEventListener('abort', done, { once: true })
        if (ready() || signal.aborted) done()
      })
    }

    function matchesChatNode(node, hit) {
      if (node.id !== hit.nodeId) return false
      if (hit.role === 'user') return (node.kind === 'user' || node.kind === 'steering') && node.data.seq === hit.seq
      if (hit.type === 'toolCall' || hit.type === 'toolResult') return node.kind === 'tool-call'
      return node.kind === 'assistant-step' && node.data.finalNode?.seq === hit.seq
    }

    function findChatTarget(flow, node, hit) {
      const selector = `[data-chat-node-key="${CSS.escape(node.key)}"]`
      const rows = Array.from(flow.querySelectorAll(selector))
      if (hit.type === 'reasoning') {
        const row = rows.find(row => row.dataset.chatGroupPart === 'reasoning') ?? rows[0]
        return row?.querySelectorAll('[data-variant="think"]')[hit.reasoningIndex] ?? row
      }
      return rows.find(row => row.dataset.chatGroupPart !== 'reasoning')
    }

    function nearbyMatch(text, hit) {
      if (!hit.match) return
      const pattern = new RegExp(hit.match.split(/\s+/u).map(escapePattern).join('\\s+'), 'giu')
      const normalized = value => value.replace(/\s+/gu, ' ').toLowerCase()
      const before = normalized(hit.before.replace(/^…/u, ''))
      const after = normalized(hit.after.replace(/…$/u, ''))
      let best
      for (const value of text.matchAll(pattern)) {
        const start = value.index
        const end = start + value[0].length
        const left = normalized(text.slice(Math.max(0, start - 160), start))
        const right = normalized(text.slice(end, end + 180))
        let score = 0
        while (score < before.length && score < left.length && before.at(-score - 1) === left.at(-score - 1)) score++
        for (let i = 0; i < after.length && i < right.length && after[i] === right[i]; i++) score++
        const distance = Math.abs(start - hit.offset)
        if (!best || score > best.score || (score === best.score && distance < best.distance)) {
          best = { start, end, score, distance }
        }
      }
      return best
    }

    function matchRange(target, hit) {
      const owner = target.ownerDocument
      const parts = []
      let text = ''
      const walker = owner.createTreeWalker(target, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (!node.data || parent.closest('button, [aria-hidden="true"], [hidden]') || !parent.getClientRects().length) continue
        const start = text.length
        text += node.data
        parts.push({ node, start, end: text.length })
      }
      const match = nearbyMatch(text, hit)
      if (!match) return
      const first = parts.find(part => part.end > match.start)
      const last = parts.find(part => part.end >= match.end)
      if (!first || !last) return
      const range = owner.createRange()
      range.setStart(first.node, match.start - first.start)
      range.setEnd(last.node, match.end - last.start)
      if (range.getClientRects().length) return range
    }

    function scrollToMatch(target, scrollport, hit, signal) {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const range = matchRange(target, hit)
      if (!range) {
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          target.animate([{ backgroundColor: 'var(--dsw-alias-bg-document-selection)' }, { backgroundColor: 'transparent' }], 1400)
        }
        return 'record'
      }
      for (let parent = range.startContainer.parentElement; parent; parent = parent.parentElement) {
        if (parent === scrollport || (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)
          && parent.scrollHeight > parent.clientHeight)) {
          const viewport = parent.getBoundingClientRect()
          const match = range.getBoundingClientRect()
          parent.scrollTop += match.top + match.height / 2 - viewport.top - parent.clientHeight / 2
        }
        if (parent === scrollport) break
      }
      if (!CSS.highlights || typeof Highlight !== 'function') return 'match'
      const name = 'dsh-scs-jump'
      const highlight = new Highlight(range)
      CSS.highlights.set(name, highlight)
      const timeout = setTimeout(clear, 2500)
      function clear() {
        clearTimeout(timeout)
        if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name)
        signal.removeEventListener('abort', clear)
      }
      signal.addEventListener('abort', clear, { once: true })
      return 'match'
    }

    async function jumpToHit(ctx, sessionId, hit, signal) {
      const selector = `[data-conversation-content][data-conversation-session="${CSS.escape(sessionId)}"]`
      const conversation = Array.from(document.querySelectorAll(selector))
        .find(element => !element.closest('[data-sidebar-right-session]'))
      const scrollport = conversation?.querySelector('[data-conversation-scroll]')
      const binding = ctx.sessions.binding(sessionId)
      if (!scrollport || !binding || signal.aborted) return false

      // Chat owns the first conversation tab. Use the existing tab action if another view is selected.
      const findFlow = () => scrollport.querySelector('[data-chat-flow]')
      if (!findFlow()) {
        conversation.closest('[data-phase]')?.querySelector('[data-conversation-tabs] [role="tab"]')?.click()
      }
      const chat = ctx.uiConversation.binding(binding).target('chat')
      await waitForChatHistory(binding.session, signal)
      if (signal.aborted) return false
      await binding.session.loadThrough(hit.seq)
      const target = await waitFor(() => {
        const flow = findFlow()
        const node = chat.getSnapshot()?.nodes.values().find(node => matchesChatNode(node, hit))
        return flow && node && findChatTarget(flow, node, hit)
      }, signal)
      if (!target || signal.aborted) return false

      // Chat already uses beforematch to reveal the turn, group, and inline process rows.
      target.dispatchEvent(new Event('beforematch', { bubbles: true }))
      if (!await waitFor(() => target.isConnected && !target.closest('[hidden]') && target.offsetHeight > 0, signal)) return false
      if (hit.type !== 'text') {
        target.querySelector('button[aria-expanded="false"]')?.click()
        await nextPaint(AbortSignal.any([signal, AbortSignal.timeout(2000)]))
      }
      if (signal.aborted || !target.isConnected) return false
      return scrollToMatch(target, scrollport, hit, signal)
    }

    function installFindShortcut(shortcuts, sidebar) {
      const useCommand = shortcuts.platform === 'macos'
      const web = shortcuts.runtime === 'web'
      let lastPointerTarget
      const rememberPointer = event => {
        lastPointerTarget = event.composedPath().find(node => node instanceof Element)
      }
      const forgetPointer = event => {
        if (event.target !== document.body && event.target !== document.documentElement) lastPointerTarget = undefined
      }
      if (web) {
        document.addEventListener('pointerdown', rememberPointer, true)
        document.addEventListener('focusin', forgetPointer, true)
      }
      const stopObserving = shortcuts.observeFixedInput(input => {
        if (input.type !== 'keydown') return
        const { gesture, context } = input
        const primaryOnly = useCommand ? gesture.meta && !gesture.control : gesture.control && !gesture.meta
        if (gesture.code !== 'KeyF' || !primaryOnly
          || gesture.alt || gesture.shift || gesture.composing || gesture.defaultPrevented
          || context.modal !== null || context.region === 'terminal' || !context.target) return

        const focused = context.target
        const documentTarget = focused === focused.ownerDocument.body || focused === focused.ownerDocument.documentElement
        // On Web, a click on chat text can leave DOM focus on the document itself.
        const target = web && documentTarget ? lastPointerTarget : focused
        if (!target?.isConnected || target.closest('[hidden], [inert], [role="menu"], iframe, webview, .xterm')) return

        const sessionId = sidebar.mounted.getSnapshot()
        if (sessionId === undefined) return
        const search = target.closest('[data-dsh-scs-session]')
        if (search?.dataset.dshScsSession === sessionId) {
          input.consume()
          if (!gesture.repeat) search.querySelector('input[type="search"]')?.focus({ preventScroll: true })
          return
        }
        if (target.closest('[data-sidebar-right-session]')) {
          const page = sidebar.focusedTarget(target)
          const isSearchTab = page?.sessionId === sessionId && sidebar.openTabs.getSnapshot()
            .some(tab => tab.sessionId === sessionId && tab.tabId === page.tabId && tab.kind === kind)
          if (!isSearchTab) return
          input.consume()
          if (gesture.repeat) return
          const field = target.closest('[data-dockkit-float]')?.querySelector('[data-dsh-scs-session] input[type="search"]')
          if (field) field.focus({ preventScroll: true })
          else sidebar.openTabFromTarget(kind, page)
          return
        }

        const conversation = target.closest('[data-conversation-content][data-conversation-session]')
          ?? target.closest('header[data-window-drag]')?.closest('[data-phase]')
            ?.querySelector('[data-conversation-content][data-conversation-session]')
        if ((web || !documentTarget) && conversation?.dataset.conversationSession !== sessionId) return
        const page = sidebar.commandTarget(target)
        if (page?.sessionId !== sessionId) return
        input.consume()
        if (!gesture.repeat) sidebar.openTabFromTarget(kind, page)
      })
      return () => {
        stopObserving()
        if (web) {
          document.removeEventListener('pointerdown', rememberPointer, true)
          document.removeEventListener('focusin', forgetPointer, true)
        }
      }
    }

    function SearchIcon({ size = 16, className } = {}) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, className, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
      h('circle', { cx: 10.5, cy: 10.5, r: 5.8 }), h('path', { d: 'm15 15 4 4' }))
    }

    function Filter({ checked, onChange, children }) {
      return h('label', { className: 'dsh-scs-filter' },
        h('input', { type: 'checkbox', role: 'switch', checked, 'aria-checked': checked,
          onChange: event => onChange(event.target.checked) }),
        h('span', { className: 'dsh-scs-switch', 'aria-hidden': true }), children)
    }

    function RoleFilter({ value, onChange, t }) {
      const name = React.useId()
      return h('fieldset', { className: 'dsh-scs-role-filter', 'aria-label': t('filterByRole') },
        ['all', 'user', 'assistant'].map(role => h('label', { key: role },
          h('input', { type: 'radio', name, value: role, checked: value === role, onChange: () => onChange(role) }),
          h('span', null, t(`role.${role}`)))))
    }

    function Hit({ hit, dateFormat, t, onJump }) {
      const date = new Date(hit.time)
      return h('li', { className: 'dsh-scs-hit' },
        h('button', { className: 'dsh-scs-hit-button', type: 'button', onClick: () => onJump(hit), title: t('jumpToHit') },
          h('span', { className: 'dsh-scs-meta' },
            h('span', { className: 'dsh-scs-role' }, t(`role.${hit.role}`)),
            h('span', null, t(`type.${hit.type}`)),
            h('time', { dateTime: date.toISOString() }, dateFormat.format(date))),
          h('span', { className: 'dsh-scs-snippet' }, hit.before, h('mark', null, hit.match), hit.after)))
    }

    function createPanel(ctx) {
      function Search({ t, sessionId, useSession, useTabInfo }) {
        const { tab, panel, sidebar } = useTabInfo()
        const childAddress = useSession(state => state.subagent?.address)
        const [input, setInput] = useState('')
        const [started, setStarted] = useState(false)
        const [roleFilter, setRoleFilter] = useState('all')
        const [reasoning, setReasoning] = useState(false)
        const [tools, setTools] = useState(false)
        const [limit, setLimit] = useState(resultBatch)
        const [retry, setRetry] = useState(0)
        const [corpus, setCorpus] = useState(initialCorpus)
        const scroll = React.useRef(null)
        const inputRef = React.useRef(null)
        const resultsRef = React.useRef(null)
        const nextFocus = React.useRef(null)
        const activeJump = React.useRef(null)
        const [jumpStatus, setJumpStatus] = useState(null)
        const query = useDeferredValue(input.trim())
        const locale = ctx.locale.getSnapshot().active === 'zh' ? 'zh-CN' : 'en'
        const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, {
          year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }), [locale])

        useEffect(() => {
          setCorpus(initialCorpus)
          if (!started || !tab.visible) return
          const controller = new AbortController()
          const signal = AbortSignal.any([controller.signal, tab.signal])
          void startHistory(ctx.remote.session, childAddress ?? { kind: 'session', sessionId }, signal, setCorpus)
          return () => controller.abort()
        }, [started, retry, sessionId, childAddress, tab.signal, tab.visible])

        useEffect(() => {
          if (!tab.visible) return
          // The sidebar focuses its pane after committing navigation; move focus afterwards.
          const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
          return () => cancelAnimationFrame(frame)
        }, [tab.visible, tab.navigation.revision])

        useEffect(() => {
          if (tab.visible) return () => activeJump.current?.abort()
          setJumpStatus(null)
        }, [tab.visible])

        useEffect(() => {
          if (nextFocus.current === null) return
          resultsRef.current?.children[nextFocus.current]?.querySelector('button')?.focus()
          nextFocus.current = null
        }, [limit])

        const { hits, more } = useMemo(() => findHits(corpus.batches, query, { roleFilter, reasoning, tools }, limit),
          [corpus.batches, query, roleFilter, reasoning, tools, limit])
        const hasQuery = input.trim().length > 0
        const phase = corpus.phase
        let status = 'emptyQuery'
        if (hasQuery) {
          if (phase === 'error') status = 'historyError'
          else if (phase === 'loading') status = 'loading'
          else if (phase === 'older') status = 'older'
          else if (hits.length === 0) status = 'noResults'
          else if (more) status = 'firstResults'
          else status = hits.length === 1 ? 'oneResult' : 'resultCount'
        }
        const count = hits.length.toLocaleString(locale)

        function resetResults() {
          activeJump.current?.abort()
          activeJump.current = null
          setLimit(resultBatch)
          setJumpStatus(null)
          if (scroll.current) scroll.current.scrollTop = 0
        }

        async function onJump(hit) {
          activeJump.current?.abort()
          const controller = new AbortController()
          activeJump.current = controller
          const signal = AbortSignal.any([controller.signal, tab.signal])
          setJumpStatus('jumpLoading')
          let landed = false
          try {
            landed = await jumpToHit(ctx, sessionId, hit, signal)
          } catch {
            // The localized status covers both history and view navigation failures.
          }
          if (signal.aborted || activeJump.current !== controller) return
          activeJump.current = null
          setJumpStatus(landed === 'match' ? null : landed === 'record' ? 'jumpRecord' : 'jumpError')
          if (landed && sidebar.fullscreen && !panel.isFloating
            && ctx.sidebarRight.mounted.getSnapshot() === sessionId && ctx.sidebarRight.isExpanded()) {
            ctx.sidebarRight.toggleExpanded()
          }
        }

        return h('section', { className: 'dsh-scs', 'data-dsh-scs-session': sessionId, 'aria-label': t('title') },
          h('style', null, styles),
          h('div', { className: 'dsh-scs-controls' },
            h('div', { className: 'dsh-scs-input' }, h(SearchIcon),
              h('input', {
                ref: inputRef, type: 'search', value: input, placeholder: t('placeholder'), 'aria-label': t('placeholder'),
                autoComplete: 'off', spellCheck: false,
                onChange: event => {
                  const value = event.target.value
                  setInput(value)
                  if (value.trim()) setStarted(true)
                  resetResults()
                },
              })),
            h(RoleFilter, { value: roleFilter, onChange: value => { setRoleFilter(value); resetResults() }, t }),
            h('div', { className: 'dsh-scs-filters' },
              h(Filter, { checked: reasoning, onChange: value => { setReasoning(value); resetResults() } }, t('includeReasoning')),
              h(Filter, { checked: tools, onChange: value => { setTools(value); resetResults() } }, t('includeTools')))),
          h('div', { className: 'dsh-scs-scroll', ref: scroll },
            h('div', { className: 'dsh-scs-feedback', role: 'status' }, jumpStatus ? t(jumpStatus) : t(status, { count })),
            phase === 'error' && hasQuery ? h('button', {
              className: 'dsh-scs-button', type: 'button', onClick: () => {
                inputRef.current?.focus({ preventScroll: true })
                setRetry(value => value + 1)
              },
            }, t('retry')) : null,
            hasQuery && hits.length > 0
              ? h('ol', { className: 'dsh-scs-results', ref: resultsRef, 'aria-label': t('results') },
                hits.map(hit => h(Hit, { key: hit.id, hit, dateFormat, t, onJump }))) : null,
            hasQuery && more ? h('button', {
              className: 'dsh-scs-button', type: 'button', onClick: event => {
                if (event.detail === 0) nextFocus.current = hits.length
                setLimit(value => value + resultBatch)
              },
            }, t('more')) : null))
      }
      return function SearchTab(props) {
        return h(Search, { ...props, key: props.sessionId })
      }
    }

    const en = {
      title: 'Search this session', placeholder: 'Find text in this session',
      includeReasoning: 'Include reasoning', includeTools: 'Include tools',
      emptyQuery: 'Enter a keyword to search this conversation.', loading: 'Loading conversation history…',
      older: 'Searching older messages…', noResults: 'No matches found.', oneResult: '1 match',
      resultCount: '{count} matches', firstResults: 'Showing the first {count} matches',
      historyError: 'Could not finish reading session history.', retry: 'Retry', results: 'Search results', more: 'Show more results',
      jumpToHit: 'Go to this match in chat', jumpLoading: 'Finding this match in chat…', jumpError: 'Could not open this location in chat.',
      jumpRecord: 'Jumped to the matching message or tool card.',
      filterByRole: 'Filter by role', 'role.all': 'All', 'role.user': 'User', 'role.assistant': 'Assistant', 'role.tool': 'Tool',
      'type.text': 'Message text', 'type.reasoning': 'Reasoning', 'type.toolCall': 'Tool call', 'type.toolResult': 'Tool result',
    }
    const zh = {
      title: '搜索当前会话', placeholder: '在当前会话中查找',
      includeReasoning: '包含思考', includeTools: '包含工具记录',
      emptyQuery: '输入关键词，搜索这段会话。', loading: '正在读取会话历史…',
      older: '正在搜索更早的记录…', noResults: '没有匹配的内容。', oneResult: '1 处匹配',
      resultCount: '{count} 处匹配', firstResults: '当前显示前 {count} 处匹配',
      historyError: '未能读完会话历史。', retry: '重试', results: '搜索结果', more: '显示更多结果',
      jumpToHit: '跳到会话中的此处', jumpLoading: '正在定位会话中的命中…', jumpError: '无法打开会话中的对应位置。',
      jumpRecord: '已定位到对应消息或工具卡片。',
      filterByRole: '按角色筛选', 'role.all': '全部', 'role.user': '用户', 'role.assistant': '助手', 'role.tool': '工具',
      'type.text': '正文', 'type.reasoning': '思考', 'type.toolCall': '工具调用', 'type.toolResult': '工具结果',
    }

    const styles = `
      .dsh-scs { display:flex; flex-direction:column; height:100%; min-height:0; min-width:0; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); font-size:13px; }
      .dsh-scs-controls { flex:none; display:grid; gap:11px; padding:14px 14px 12px; border-bottom:1px solid var(--dsw-alias-border-l2); }
      .dsh-scs-input { display:flex; align-items:center; gap:7px; padding:0 9px; min-height:36px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-card-fill); color:var(--dsw-alias-label-secondary); }
      .dsh-scs-input svg { flex:none; }
      .dsh-scs-input:focus-within { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px; }
      .dsh-scs-input input { width:100%; min-width:0; padding:7px 0; border:0; outline:none; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; }
      .dsh-scs-input input::placeholder { color:var(--dsw-alias-label-secondary); opacity:1; }
      .dsh-scs-role-filter { display:flex; flex-wrap:wrap; gap:4px; min-width:0; margin:0; padding:0; border:0; }
      .dsh-scs-role-filter label { position:relative; }
      .dsh-scs-role-filter input { position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0; cursor:pointer; }
      .dsh-scs-role-filter span { display:flex; align-items:center; min-height:28px; box-sizing:border-box; padding:3px 9px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .dsh-scs-role-filter label:hover span { background:var(--dsw-alias-card-fill-hover); }
      .dsh-scs-role-filter input:checked + span { background:var(--dsw-alias-state-business-tertiary); border-color:var(--dsw-alias-border-selected); color:var(--dsw-alias-label-primary); font-weight:600; }
      .dsh-scs-role-filter input:focus-visible + span { outline:2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset:1px; }
      .dsh-scs-filters { display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; }
      .dsh-scs-filter { display:inline-flex; position:relative; align-items:center; gap:6px; min-height:24px; color:var(--dsw-alias-label-secondary); cursor:pointer; font-size:12px; }
      .dsh-scs-filter input { position:absolute; width:26px; height:16px; margin:0; opacity:0; }
      .dsh-scs-switch { position:relative; display:inline-block; width:26px; height:16px; flex:none; box-sizing:border-box; border:1px solid var(--dsw-alias-border-l2); border-radius:20px; corner-shape:round; background:var(--dsw-alias-card-fill-hover); }
      .dsh-scs-switch::after { content:''; position:absolute; width:10px; height:10px; top:2px; left:2px; border-radius:50%; corner-shape:round; background:var(--dsw-alias-switch-thumb); box-shadow:0 0 0 1px var(--dsw-alias-border-l2); }
      .dsh-scs-filter input:checked + .dsh-scs-switch { background:var(--dsw-alias-state-business-primary); }
      .dsh-scs-filter input:checked + .dsh-scs-switch::after { left:12px; }
      .dsh-scs-filter input:focus-visible + .dsh-scs-switch, .dsh-scs-button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px; }
      .dsh-scs-scroll { flex:1; min-height:0; overflow:auto; padding:0 14px 14px; }
      .dsh-scs-feedback:not(:empty) { margin:14px 0; color:var(--dsw-alias-label-secondary); line-height:1.5; }
      .dsh-scs-results { list-style:none; padding:0; margin:0; }
      .dsh-scs-hit { border-bottom:1px solid var(--dsw-alias-border-l2); }
      .dsh-scs-hit-button { display:block; width:100%; padding:12px 6px; border:0; border-radius:6px; background:transparent; color:inherit; font:inherit; text-align:start; cursor:pointer; }
      .dsh-scs-hit-button:hover { background:var(--dsw-alias-card-fill-hover); }
      .dsh-scs-hit-button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px; }
      .dsh-scs-meta { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 8px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .dsh-scs-role { color:var(--dsw-alias-label-primary); font-weight:600; }
      .dsh-scs-meta time { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
      .dsh-scs-snippet { display:block; margin-top:5px; line-height:1.6; overflow-wrap:anywhere; }
      .dsh-scs-hit mark { background:var(--dsw-alias-bg-document-selection); color:inherit; border-radius:2px; font-weight:600; }
      ::highlight(dsh-scs-jump) { background-color:var(--dsw-alias-bg-document-selection); }
      .dsh-scs-button { margin-top:10px; padding:5px 10px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; color:inherit; background:var(--dsw-alias-card-fill); font:inherit; cursor:pointer; }
      .dsh-scs-button:hover { background:var(--dsw-alias-card-fill-hover); }
      @media (pointer:coarse) { .dsh-scs-input input { font-size:16px; } .dsh-scs-filter, .dsh-scs-role-filter span { min-height:36px; } }
    `

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'uiConversation', 'remote', 'remote.session'],
      apply(ctx) {
        const t = ctx.locale.bind(namespace)
        const title = () => t('title')
        ctx.effect(() => ctx.locale.register(namespace, { en, zh }), `${id}: locale`)
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id, kind, title, keepMounted: true, guide: [{ id: 'search', order: 30, title, icon: SearchIcon }],
        }), `${id}: tab type`)
        ctx.inject(['shortcuts'], scope => {
          scope.effect(() => installFindShortcut(scope.shortcuts, scope.sidebarRight), `${id}: session find shortcut`)
        })
        for (const [name, body] of [
          ['sidebar.right.pane.tab', createPanel(ctx)],
          ['sidebar.right.pane.tab.title', ({ t }) => t('title')],
        ]) {
          ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({ name, key: id, locale: namespace }, body)),
            `${id}: ${name}`)
        }
      },
    }
  },
})
