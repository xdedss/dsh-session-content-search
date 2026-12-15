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

    function snippet(text, at, length, preview = false) {
      let start = Math.max(0, at - (preview ? 1200 : 56))
      let end = Math.min(text.length, at + length + (preview ? 1200 : 84))
      if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
      if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end++
      const format = value => preview ? value : value.replace(/\s+/gu, ' ')
      return {
        before: (start > 0 ? '…' : '') + format(text.slice(start, at)),
        match: format(text.slice(at, at + length)),
        after: format(text.slice(at + length, end)) + (end < text.length ? '…' : ''),
      }
    }

    const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

    function findHits(batches, query, { roleFilter, reasoning, tools }, limit) {
      const hits = []
      if (!query) return { hits, more: false }
      const literal = new RegExp(escapePattern(query), 'giu')
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        const batch = batches[batchIndex]
        for (let rowIndex = 0; rowIndex < batch.length; rowIndex++) {
          const entry = batch[rowIndex]
          if (roleFilter !== 'all' && entry.role !== roleFilter) continue
          if (entry.type === 'reasoning' && !reasoning) continue
          if ((entry.type === 'toolCall' || entry.type === 'toolResult') && !tools) continue
          literal.lastIndex = 0
          for (let match = literal.exec(entry.text); match; match = literal.exec(entry.text)) {
            if (hits.length === limit) return { hits, more: true }
            const { role, type, time, seq, nodeId, reasoningIndex, id: entryId } = entry
            hits.push({
              id: `${entryId}:${match.index}`, role, type, time, seq, nodeId, reasoningIndex, offset: match.index,
              batchIndex, rowIndex, matchLength: match[0].length,
              ...snippet(entry.text, match.index, match[0].length),
            })
          }
        }
      }
      return { hits, more: false }
    }

    function adjacentMessage(batches, hit, direction) {
      let remaining = pageSize
      for (let i = hit.batchIndex; i >= 0 && i < batches.length; i += direction) {
        const batch = batches[i]
        const edge = direction > 0 ? 0 : batch.length - 1
        const start = i === hit.batchIndex ? hit.rowIndex + direction : edge
        for (let j = start; j >= 0 && j < batch.length; j += direction) {
          const row = batch[j]
          if (row.seq !== hit.seq && row.type === 'text' && /\S/u.test(row.text)) {
            let end = Math.min(row.text.length, 320)
            if (/[\uDC00-\uDFFF]/u.test(row.text.charAt(end))) end++
            return { ...row, text: row.text.slice(0, end) + (end < row.text.length ? '…' : '') }
          }
          if (--remaining === 0) return
        }
      }
    }

    function previewFor(batches, hit) {
      const row = batches[hit.batchIndex][hit.rowIndex]
      return {
        id: hit.id,
        match: snippet(row.text, hit.offset, hit.matchLength, true),
        earlier: adjacentMessage(batches, hit, 1),
        later: adjacentMessage(batches, hit, -1),
      }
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

    function observeHistoryStart(source) {
      let previous
      let firstSeq
      const firstEventSeq = entries => entries.find(entry => entry.type === 'event')?.event.seq
      return {
        subscribe: listener => source?.subscribe(listener) ?? (() => {}),
        getSnapshot() {
          const snapshot = source?.getSnapshot()
          if (snapshot === previous) return firstSeq
          const sequential = previous && snapshot.revision === previous.revision + 1
          previous = snapshot
          const { change } = snapshot
          // Appends and stream updates normally leave the boundary in place. Reuse
          // the delta so rendering the results never materializes the full window on each append.
          if (!sequential) firstSeq = firstEventSeq(snapshot.entries)
          else if (change.kind === 'replace') firstSeq = firstEventSeq(change.entries)
          else if (change.kind === 'prepend') firstSeq = firstEventSeq(change.entries) ?? firstSeq
          else if (change.kind === 'append' && firstSeq === undefined) firstSeq = firstEventSeq(change.entries)
          else if (change.kind === 'settle-assistant' && change.entry) {
            const seq = change.entry.event.seq
            firstSeq = firstSeq === undefined ? seq : Math.min(firstSeq, seq)
          }
          return firstSeq
        },
      }
    }

    function hasLoadedHit(binding, seq) {
      const { entries } = binding.eventSource.getSnapshot()
      return entries.length > 0 && entries[0].event.seq <= seq
        && entries.some(entry => entry.type === 'event' && entry.event.seq === seq)
    }

    function waitForHistoryReady(session, signal) {
      const ready = () => {
        const { openState, loadingOlder } = session.getSnapshot()
        return openState === 'error' || (openState === 'open' && !loadingOlder)
      }
      if (ready() || signal.aborted) return Promise.resolve()
      return new Promise(resolve => {
        const unsubscribe = session.subscribe(() => { if (ready()) finish() })
        function finish() {
          unsubscribe()
          signal.removeEventListener('abort', finish)
          resolve()
        }
        signal.addEventListener('abort', finish, { once: true })
        if (ready() || signal.aborted) finish()
      })
    }

    async function loadHitHistory(binding, seq, signal) {
      const { session } = binding
      await waitForHistoryReady(session, signal)
      if (signal.aborted || session.getSnapshot().openState !== 'open') return false
      if (!hasLoadedHit(binding, seq)) await session.loadThrough(seq)
      return !signal.aborted && hasLoadedHit(binding, seq)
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

    async function jumpToHit(ctx, sessionId, hit, signal, force) {
      const binding = ctx.sessions.binding(sessionId)
      if (!binding || signal.aborted) return false
      const loaded = hasLoadedHit(binding, hit.seq)
      if (!loaded && !force) return false

      const selector = `[data-conversation-content][data-conversation-session="${CSS.escape(sessionId)}"]`
      const conversation = Array.from(document.querySelectorAll(selector))
        .find(element => !element.closest('[data-sidebar-right-session]'))
      const scrollport = conversation?.querySelector('[data-conversation-scroll]')
      if (!scrollport) return false

      // Chat owns the first conversation tab. Use the existing tab action if another view is selected.
      const findFlow = () => scrollport.querySelector('[data-chat-flow]')
      if (!findFlow()) {
        conversation.closest('[data-phase]')?.querySelector('[data-conversation-tabs] [role="tab"]')?.click()
      }
      if (!loaded && !await loadHitHistory(binding, hit.seq, signal)) return false
      if (signal.aborted || ctx.sessions.binding(sessionId) !== binding) return false
      const chat = ctx.uiConversation.binding(binding).target('chat')
      let inspected
      let node
      const target = await waitFor(() => {
        const flow = findFlow()
        if (!flow) return
        const snapshot = chat.getSnapshot()
        if (snapshot !== inspected) {
          inspected = snapshot
          node = snapshot?.nodes.values().find(node => matchesChatNode(node, hit))
        }
        return node && findChatTarget(flow, node, hit)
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

    function HitMeta({ row, dateFormat, t }) {
      const date = new Date(row.time)
      return h('span', { className: 'dsh-scs-meta' },
        h('span', { className: 'dsh-scs-role' }, t(`role.${row.role}`)),
        h('span', null, t(`type.${row.type}`)),
        h('time', { dateTime: date.toISOString() }, dateFormat.format(date)))
    }

    function HitPreview({ id, hit, preview, dateFormat, t, unloaded, onClose, onForce }) {
      const closeRef = React.useRef(null)
      const matchRef = React.useRef(null)
      const forceLoading = preview.forceStatus === 'forceLoading'
      const showWarning = unloaded || forceLoading
      const warningId = `${id}-force-warning`
      useEffect(() => {
        closeRef.current?.focus({ preventScroll: true })
        matchRef.current?.scrollIntoView({ block: 'center', inline: 'nearest', container: 'nearest' })
      }, [])
      const context = row => row && h('div', { className: 'dsh-scs-preview-context' },
        h(HitMeta, { row, dateFormat, t }), h('p', { dir: 'auto' }, row.text))
      const { before, match, after } = preview.match
      return h('section', { id, className: 'dsh-scs-preview', 'aria-label': t('previewTitle'), onKeyDown: event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      } },
        h('div', { className: 'dsh-scs-preview-header' },
          h('div', { className: 'dsh-scs-preview-heading' },
            h('strong', null, t('previewTitle')),
            h('button', { ref: closeRef, className: 'dsh-scs-button', type: 'button', onClick: onClose }, t('closePreview'))),
          onForce && h('div', { className: 'dsh-scs-preview-force' },
            h('div', { className: 'dsh-scs-force-action' },
              h('button', { className: 'dsh-scs-button', type: 'button', 'aria-describedby': showWarning ? warningId : undefined,
                'aria-disabled': forceLoading || undefined, onClick: () => { if (!forceLoading) onForce() } },
                t(showWarning ? 'forceJump' : 'openOriginal')),
              showWarning && h('p', { id: warningId }, t('forceWarning'))),
            h('div', { className: 'dsh-scs-force-status', role: 'status' }, preview.forceStatus && t(preview.forceStatus)))),
        context(preview.earlier),
        h('div', { className: 'dsh-scs-preview-match' },
          h(HitMeta, { row: hit, dateFormat, t }),
          h('p', { dir: 'auto' }, before, h('mark', { ref: matchRef }, match), after)),
        context(preview.later))
    }

    function Hit({ hit, dateFormat, t, preview, unloaded, showBoundary, boundaryId, onSelect, onClose }) {
      const buttonRef = React.useRef(null)
      const previewId = React.useId()
      function closePreview() {
        onClose()
        buttonRef.current?.focus()
      }
      return h('li', { className: 'dsh-scs-hit' },
        showBoundary && h('div', { id: boundaryId, className: 'dsh-scs-history-boundary' }, t('unloadedBoundary')),
        h('button', { ref: buttonRef, className: 'dsh-scs-hit-button', type: 'button',
          'aria-describedby': unloaded ? boundaryId : undefined,
          'aria-expanded': preview ? true : undefined, 'aria-controls': preview ? previewId : undefined,
          onClick: preview ? closePreview : () => onSelect(hit) },
          h(HitMeta, { row: hit, dateFormat, t }),
          h('span', { className: 'dsh-scs-snippet' }, hit.before, h('mark', null, hit.match), hit.after)),
        preview && h(HitPreview, { id: previewId, hit, preview, dateFormat, t, unloaded, onClose: closePreview,
          onForce: preview.canForce
            ? () => onSelect(hit, true, () => buttonRef.current?.focus({ preventScroll: true })) : undefined }))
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
        const boundaryId = React.useId()
        const [jumpStatus, setJumpStatus] = useState(null)
        const [preview, setPreview] = useState(null)
        const eventSource = tab.visible && started ? ctx.sessions.binding(sessionId)?.eventSource : undefined
        const historyStart = useMemo(() => observeHistoryStart(eventSource), [eventSource])
        const firstLoadedSeq = React.useSyncExternalStore(historyStart.subscribe, historyStart.getSnapshot)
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
          setPreview(null)
        }, [tab.visible])

        useEffect(() => {
          if (nextFocus.current === null) return
          resultsRef.current?.children[nextFocus.current]?.querySelector('button')?.focus()
          nextFocus.current = null
        }, [limit])

        const { hits, more } = useMemo(() => findHits(corpus.batches, query, { roleFilter, reasoning, tools }, limit),
          [corpus.batches, query, roleFilter, reasoning, tools, limit])
        const firstUnloaded = hits.findIndex(hit => firstLoadedSeq === undefined || hit.seq < firstLoadedSeq)
        const previewDropped = preview !== null && !hits.some(hit => hit.id === preview.id)
        React.useLayoutEffect(() => {
          if (!previewDropped) return
          activeJump.current?.abort()
          activeJump.current = null
          setPreview(null)
          const input = inputRef.current
          if (input && input.ownerDocument.activeElement === input.ownerDocument.body) input.focus({ preventScroll: true })
        }, [previewDropped])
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
          setPreview(null)
          if (scroll.current) scroll.current.scrollTop = 0
        }

        function closePreview() {
          activeJump.current?.abort()
          activeJump.current = null
          setPreview(null)
        }

        async function onSelect(hit, force = false, onLanded) {
          activeJump.current?.abort()
          const controller = new AbortController()
          activeJump.current = controller
          const signal = AbortSignal.any([controller.signal, tab.signal])
          setPreview(current => force ? { ...current, forceStatus: 'forceLoading' } : null)
          setJumpStatus(force ? null : 'jumpLoading')
          let landed = false
          try {
            landed = await jumpToHit(ctx, sessionId, hit, signal, force)
          } catch {
            // If the Chat view cannot land, the sidebar can still show the match.
          }
          if (signal.aborted || activeJump.current !== controller) return
          activeJump.current = null
          setJumpStatus(landed === 'record' ? 'jumpRecord' : null)
          if (!landed) {
            setPreview(current => force ? { ...current, forceStatus: 'forceError' } : {
              ...previewFor(corpus.batches, hit), canForce: firstLoadedSeq === undefined || hit.seq < firstLoadedSeq,
            })
            return
          }
          if (force) {
            onLanded?.()
            setPreview(null)
          }
          if (sidebar.fullscreen && !panel.isFloating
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
                resetResults()
                inputRef.current?.focus({ preventScroll: true })
                setRetry(value => value + 1)
              },
            }, t('retry')) : null,
            hasQuery && hits.length > 0
              ? h('ol', { className: 'dsh-scs-results', ref: resultsRef, 'aria-label': t('results') },
                hits.map((hit, index) => h(Hit, { key: hit.id, hit, dateFormat, t, onSelect, boundaryId,
                  unloaded: firstUnloaded >= 0 && index >= firstUnloaded, showBoundary: index === firstUnloaded,
                  preview: preview?.id === hit.id ? preview : null, onClose: closePreview }))) : null,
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
      jumpLoading: 'Finding this match in chat…', jumpRecord: 'Jumped to the matching message or tool card.',
      previewTitle: 'Match preview', closePreview: 'Close preview',
      unloadedBoundary: 'Older results not loaded in Chat', forceJump: 'Force jump to original', openOriginal: 'Jump to original',
      forceWarning: 'Loads the intervening history. Long conversations may become very slow.',
      forceLoading: 'Loading older history and opening the match…', forceError: 'Could not open the match. The preview is still available.',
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
      jumpLoading: '正在定位会话中的命中…', jumpRecord: '已定位到对应消息或工具卡片。',
      previewTitle: '命中预览', closePreview: '关闭预览',
      unloadedBoundary: '以下结果尚未加载到 Chat', forceJump: '强制跳转到原文', openOriginal: '跳转到原文',
      forceWarning: '会一并加载中间的历史记录，长对话可能明显卡顿。',
      forceLoading: '正在加载旧历史并定位命中…', forceError: '未能定位到原文，仍可查看此处的预览。',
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
      .dsh-scs-history-boundary { margin:7px 6px 0; padding:7px 0 3px; border-top:1px dashed var(--dsw-alias-border-l2); color:var(--dsw-alias-label-secondary); font-size:12px; font-weight:600; }
      .dsh-scs-hit { border-bottom:1px solid var(--dsw-alias-border-l2); }
      .dsh-scs-hit-button { display:block; width:100%; padding:12px 6px; border:0; border-radius:6px; background:transparent; color:inherit; font:inherit; text-align:start; cursor:pointer; }
      .dsh-scs-hit-button:hover { background:var(--dsw-alias-card-fill-hover); }
      .dsh-scs-hit-button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px; }
      .dsh-scs-meta { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 8px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .dsh-scs-role { color:var(--dsw-alias-label-primary); font-weight:600; }
      .dsh-scs-meta time { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
      .dsh-scs-snippet { display:block; margin-top:5px; line-height:1.6; overflow-wrap:anywhere; }
      .dsh-scs-hit mark { background:var(--dsw-alias-bg-document-selection); color:inherit; border-radius:2px; font-weight:600; }
      .dsh-scs-preview { display:grid; gap:8px; margin:0 0 12px; padding:10px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-card-fill); }
      .dsh-scs-preview-header { position:sticky; top:0; z-index:1; padding:4px 0; background:var(--dsw-alias-card-fill); }
      .dsh-scs-preview-heading { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px; }
      .dsh-scs-preview-header .dsh-scs-button { margin:0; }
      .dsh-scs-preview-force { display:grid; gap:5px; margin-top:8px; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .dsh-scs-force-action { display:flex; align-items:center; gap:8px; min-width:0; }
      .dsh-scs-force-action .dsh-scs-button { min-width:0; overflow-wrap:anywhere; }
      .dsh-scs-force-action .dsh-scs-button[aria-describedby] { max-width:55%; }
      .dsh-scs-preview .dsh-scs-force-action p { flex:1; min-width:0; margin:0; }
      .dsh-scs-preview-force button[aria-disabled="true"] { opacity:.65; cursor:wait; }
      .dsh-scs-force-status:empty { position:absolute; }
      .dsh-scs-preview-context, .dsh-scs-preview-match { padding:8px; border-radius:6px; }
      .dsh-scs-preview-context { color:var(--dsw-alias-label-secondary); }
      .dsh-scs-preview-match { background:var(--dsw-alias-state-business-tertiary); }
      .dsh-scs-preview p { margin:4px 0 0; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.6; }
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
