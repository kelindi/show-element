import type { TreeEdit } from '../../engine/tree'
// The component rows from engine/tree.ts and the filter over them, shared by the tree page and the file list
// beside a preview.
import { subscribe } from './subscription'
import { $$, h } from './dom'
import { containingFolder, treeFolders } from './folders'
import { treeHover } from './tree-hover'
import { filterBox } from './kit'

export type Rows = ReturnType<typeof filterRows>

// A retained link always belongs to the same file and list item. Reuse
// its decoded query and searchable text across unrelated tree edits.
const indexed = new WeakMap<HTMLAnchorElement, ReturnType<typeof describeLink>>()
function describeLink(link: HTMLAnchorElement) {
  const query = new URLSearchParams(link.getAttribute('href')!)
  const path = query.get('path') ?? ''
  // A mixed JS file can point at its first safe view. The child is
  // still the export row for keyboard filtering and aria-current.
  const name = link.nextElementSibling?.tagName === 'UL' ? null : query.get('export')
  return { link, path, name, item: link.parentElement!, text: [path, name, link.title, link.textContent].join(' ').toLowerCase() }
}

function indexLink(link: HTMLAnchorElement) {
  let row = indexed.get(link)
  if (!row) indexed.set(link, row = describeLink(link))
  return row
}

export function treeFilter(holder: HTMLElement, scope: string) {
  const { element, input } = filterBox('Filter components')
  function clearFilter() {
    input.focus({ preventScroll: true })
    input.value = ''
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new Event('change'))
  }
  // This input outlives the rows, including during a save that briefly
  // leaves the directory empty or while the first response is pending.
  function escapeFilter(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !input.value || event.isComposing ||
        event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    clearFilter()
  }
  input.addEventListener('keydown', escapeFilter)
  holder.addEventListener('keydown', escapeFilter)
  const clear = h('button', {
    type: 'button', className: 'tree-clear', aria: { label: 'Clear filter' }, onclick: clearFilter,
  })
  clear.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="m5.5 5.5 5 5m0-5-5 5" stroke="var(--body)" stroke-width="1.5" stroke-linecap="round"/></svg>'
  element.append(h('kbd', { aria: { hidden: 'true' } }, '/'), clear)
  return {
    element, input, folders: treeFolders(scope), clearHover: treeHover(holder),
    located: undefined as string | undefined,
    origin: undefined as { scroll: number; current: Element | null } | undefined,
  }
}

/** Match files by path and exports by name. Live changes keep the same search box. */
export function filterRows(list: HTMLElement, none: HTMLElement, scroller: Element, box: ReturnType<typeof treeFilter>) {
  const { element, input } = box
  // Before first paint the sidebar needs only the open file.
  type Row = ReturnType<typeof indexLink>
  let index: Row[] | undefined
  const all = () => index ??= $$<HTMLAnchorElement>('a', list).map(indexLink)
  // The list is fixed until the sidebar is rebuilt. Track visibility here so typing
  // doesn't query every subtree or rewrite thousands of unchanged hidden attributes.
  let visible: Set<HTMLElement> | undefined
  let shown: HTMLElement[] | undefined
  let first: HTMLAnchorElement | undefined

  // Extending a query can only narrow its results. Keep a few recent
  // searches for backspace, scoped to this version of the tree.
  const recent = new Map<string, Row[]>()
  function matches(query: string) {
    if (!query) return all()
    const cached = recent.get(query)
    if (cached) return cached
    let candidates = all()
    for (const [prefix, previous] of recent) {
      if (previous.length < candidates.length && query.startsWith(prefix)) candidates = previous
    }
    const words = query.split(/\s+/)
    const result = candidates.filter(row => words.every(word => row.text.includes(word)))
    if (recent.size >= 8) recent.delete(recent.keys().next().value!)
    recent.set(query, result)
    return result
  }

  function filter(resetScroll = true) {
    box.clearHover()
    if (resetScroll) box.located = undefined
    const query = input.value.toLowerCase().trim()
    // Remember the user's place once. Keeping the full list height while
    // filtering leaves thousands of empty rows below a short result set.
    if (query && !box.origin) box.origin = { scroll: scroller.scrollTop, current: list.querySelector('[aria-current]') }
    list.toggleAttribute('data-filtering', !!query)
    if (resetScroll && query) scroller.scrollTop = 0
    const next = new Set<HTMLElement>()
    const results = matches(query)
    // The current file can be shown for context without becoming a
    // keyboard search result or changing the user's query.
    const located = box.located && list.querySelector<HTMLAnchorElement>('a[href="' + CSS.escape(box.located) + '"]')
    for (const row of located ? [...results, indexLink(located)] : results) {
      // Keep the containing file and folders visible for a matching export.
      let item: HTMLElement | null = row.item
      while (item?.tagName === 'LI' && !next.has(item)) {
        next.add(item)
        item = item.parentElement === list ? null : item.parentElement?.parentElement ?? null
      }
    }
    // Live updates retain filtered rows alongside newly inserted, visible ones.
    visible ??= new Set($$<HTMLElement>('li:not([hidden])', list))
    for (const item of visible) if (!next.has(item)) item.hidden = true
    for (const item of next) if (!visible.has(item)) item.hidden = false
    visible = next
    box.folders.sync(list, query, !resetScroll)
    updateTargets(query, results)
    none.hidden = !!results.length || !!located
    if (!query && box.origin) {
      const current = list.querySelector('[aria-current]')
      scroller.scrollTop = box.origin.scroll
      if (current && current !== box.origin.current) current.scrollIntoView({ block: 'nearest' })
      box.origin = undefined
    }
  }
  // Enter opens a visible match. Arrows also stop at closed branches
  // so they can be reopened without tabbing through unrelated controls.
  function updateTargets(query: string, results: Row[]) {
    first?.removeAttribute('data-first')
    first = undefined
    shown = undefined
    if (!query) return
    if (!box.folders.foldedResults) {
      shown = results.map(row => row.link)
      first = results[0]?.link
    } else {
      shown = []
      let branch: HTMLElement | null = null
      for (const { link } of results) {
        if (branch?.contains(link)) continue
        branch = link.closest<HTMLElement>('ul[hidden]')
        if (branch) {
          // Nested folds contribute just the outermost visible button.
          let outer: HTMLElement | null
          while ((outer = branch.parentElement!.closest<HTMLElement>('ul[hidden]'))) branch = outer
          shown.push(branch.previousElementSibling as HTMLElement)
        } else {
          first ??= link
          shown.push(link)
        }
      }
    }
    first?.setAttribute('data-first', '')
  }
  function toggle(button: HTMLButtonElement) {
    box.clearHover()
    box.folders.toggle(button)
    box.folders.refresh(list)
    const query = input.value.toLowerCase().trim()
    if (query) updateTargets(query, matches(query))
  }
  box.folders.all.onclick = () => {
    box.clearHover()
    box.folders.toggleAll(list)
    scroller.scrollTop = 0
  }
  list.onclick = event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-folder]')
    if (button) toggle(button)
  }
  const onInput = () => filter()
  input.oninput = onInput
  if (input.value) filter(false)
  else box.folders.sync(list, '', true)

  // Decode large directories a few rows at a time while idle. If typing
  // wins the race, all() reuses the rows already decoded. A live edit
  // replaces the input handler, invalidating even a retained list's order.
  if (!index && list.hasAttribute('data-compact') && typeof requestIdleCallback === 'function') {
    let links: NodeListOf<HTMLAnchorElement> | undefined
    const pending: Row[] = []
    function warm(deadline: IdleDeadline) {
      if (index || input.oninput !== onInput || !list.isConnected) return
      const end = performance.now() + Math.min(3, deadline.timeRemaining())
      links ??= list.querySelectorAll('a')
      while (pending.length < links.length) {
        pending.push(indexLink(links[pending.length]))
        if (pending.length % 32 === 0 && performance.now() >= end) {
          requestIdleCallback(warm)
          return
        }
      }
      index = pending
    }
    requestIdleCallback(warm)
  }

  // Walk only as far as the next row. Rejecting a hidden list skips its
  // entire branch, even when the project contains thousands of links.
  const walker = document.createTreeWalker(list, NodeFilter.SHOW_ELEMENT, node => {
    const el = node as HTMLElement
    if (el.hidden) return NodeFilter.FILTER_REJECT
    if (el.tagName === 'A' || el.getAttribute('aria-expanded') === 'false') return NodeFilter.FILTER_ACCEPT
    return NodeFilter.FILTER_SKIP
  })
  function adjacent(target: HTMLElement, step: number) {
    const inside = list.contains(target)
    if (shown) {
      // A filtered file heading can receive focus via Tab even when only
      // its exports match. Continue from its position in document order.
      let at = shown.indexOf(target)
      if (at < 0 && inside) {
        const after = shown.findIndex(item => target.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING)
        at = (after < 0 ? shown.length : after) - (step > 0 ? 1 : 0)
      }
      return shown[at + step]
    }
    walker.currentNode = inside ? target : list
    return (step > 0 ? walker.nextNode() : walker.previousNode()) as HTMLElement | null
  }

  return {
    element,
    input,
    locate(link: HTMLAnchorElement) {
      if (input.value.trim() && link.closest('li[hidden]')) {
        box.located = link.getAttribute('href')!
        filter(false)
      }
      this.reveal(link)
    },
    releaseLocation(next?: HTMLAnchorElement) {
      if (!box.located || box.located === next?.getAttribute('href')) return
      box.located = undefined
      filter(false)
    },
    reveal(link: HTMLAnchorElement) {
      const query = input.value.toLowerCase().trim()
      const folded = box.folders.foldedResults
      box.folders.reveal(list, link)
      box.folders.refresh(list)
      if (query && folded) updateTargets(query, matches(query))
    },
    /** Each row's link, with the file it opens and the export, if it opens one. */
    forPath(path: string) {
      if (index) return index.filter(row => row.path === path)
      // engine/tree.ts emits the encoded path first on every link.
      return $$<HTMLAnchorElement>('a[href^="?path=' + encodeURIComponent(path) + '&"]', list).map(indexLink)
    },
    /**
     * Arrows move between the shown rows and from the first back up to the filter; in the filter, Enter opens
     * the first match. Whether the key was used.
     */
    key(event: KeyboardEvent) {
      if (event.isComposing) return false
      const target = event.target as HTMLElement
      const folder = target instanceof HTMLButtonElement && target.hasAttribute('data-folder')
      if (folder && event.key === 'ArrowRight') {
        event.preventDefault()
        if (target.getAttribute('aria-expanded') === 'false') toggle(target)
        else target.nextElementSibling?.querySelector<HTMLElement>(':scope > li:not([hidden]) > :is(button,a)')?.focus()
        return true
      }
      if ((folder || target instanceof HTMLAnchorElement) && event.key === 'ArrowLeft') {
        event.preventDefault()
        if (folder && target.getAttribute('aria-expanded') === 'true') toggle(target)
        else containingFolder(target)?.focus()
        return true
      }
      if (list.contains(target) && (event.key === 'Home' || event.key === 'End')) {
        event.preventDefault()
        const start = event.key === 'Home'
        walker.currentNode = list
        const edge = shown ? shown.at(start ? 0 : -1) : start ? walker.firstChild() : walker.lastChild()
        if (edge instanceof HTMLElement) edge.focus()
        return true
      }
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
      if (step) {
        event.preventDefault()
        const to = adjacent(target, step) ?? (step < 0 ? input : null)
        to?.focus()
        return true
      }
      if (event.target !== input || event.key !== 'Enter') return false
      event.preventDefault()
      const firstMatch = shown ? first : adjacent(input, 1)
      firstMatch?.focus()
      firstMatch?.click()
      return true
    },
  }
}


function retainItem(match: Element, item: Element) {
  if (match.isEqualNode(item)) return true
  // Ignore local hidden, aria-current and highlight attributes. The key
  // identifies the destination. Labels and search aliases can still change.
  const label = item.firstElementChild!
  const previous = match.firstElementChild!
  if (label.getAttribute('href') === previous.getAttribute('href') &&
      label.tagName === previous.tagName && label.textContent === previous.textContent &&
      label.getAttribute('title') === previous.getAttribute('title') &&
      !!label.nextElementSibling === !!previous.nextElementSibling) {
    if (label.nextElementSibling) mergeList(previous.nextElementSibling!, label.nextElementSibling)
    return true
  }
  return false
}

// Keep unchanged branches mounted so a single file addition does not
// rebuild layout for every link, including during a filtered search.
function mergeList(list: Element, incoming: Element) {
  const key = (item: Element) => {
    const label = item.firstElementChild!
    return label.getAttribute('href') ?? '/' + label.textContent
  }
  const existing = new Map(Array.from(list.children, item => [key(item), item]))
  const ordered = Array.from(incoming.children, item => {
    const id = key(item)
    const match = existing.get(id)
    if (!match) return item
    existing.delete(id)
    if (retainItem(match, item)) return match
    match.remove()
    return item
  })
  for (const removed of existing.values()) removed.remove()
  let cursor = list.firstElementChild
  for (const item of ordered) {
    if (cursor === item) cursor = cursor.nextElementSibling
    else list.insertBefore(item, cursor)
  }
}

/** Keep the same search input while replacing links. A removed keyboard
 * target returns focus to the search field, so arrows still work. */
export function replaceRows(holder: HTMLElement, none: HTMLElement, rows: Rows | undefined, update: string | TreeEdit, scroller: Element, box: ReturnType<typeof treeFilter>) {
  box.clearHover()
  const focused = document.activeElement
  const folder = focused instanceof HTMLButtonElement && holder.contains(focused) ? focused.dataset.folder : undefined
  const href = focused instanceof HTMLAnchorElement && holder.contains(focused) ? focused.getAttribute('href') : undefined
  const scroll = rows ? scroller.scrollTop : 0
  // Keep a visible link at its screen position when siblings above it change.
  // At the top leave the new first row visible.
  let anchor: HTMLAnchorElement | undefined
  let y = 0
  if (rows && scroll > 0) {
    const box = holder.getBoundingClientRect()
    const top = Math.max(0, box.top)
    const bottom = Math.min(innerHeight, box.bottom)
    const middle = document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2)?.closest('a')
    const candidate = href ? focused : middle
    if (candidate instanceof HTMLAnchorElement && holder.contains(candidate)) {
      anchor = candidate
      y = anchor.getBoundingClientRect().top
    }
  }
  none.hidden = true
  const fragment = document.createElement('template')
  fragment.innerHTML = typeof update === 'string' ? update : update.html
  const incoming = fragment.content.firstElementChild
  let list = holder.querySelector<HTMLElement>(':scope > ul')
  if (typeof update !== 'string') {
    const selector = 'a[href^="?path=' + encodeURIComponent(update.path) + '&"]'
    const item = list?.querySelector(selector)?.parentElement
    if (!item || incoming?.tagName !== 'LI' || !incoming.firstElementChild?.matches(selector)) {
      throw new Error('Tree edit does not match the current list')
    }
    list!.querySelector('[data-first]')?.removeAttribute('data-first')
    if (!retainItem(item, incoming)) item.replaceWith(incoming)
  } else if (rows && list && incoming?.tagName === 'UL') {
    list.querySelector('[data-first]')?.removeAttribute('data-first')
    // The size cutoff is for first paint. If a save crosses it, new
    // branches should follow this page's default just like retained ones.
    const compact = list.hasAttribute('data-compact')
    if (compact !== incoming.hasAttribute('data-compact')) {
      for (const button of incoming.querySelectorAll('button[data-folder]')) {
        button.setAttribute('aria-expanded', String(!compact))
        button.nextElementSibling!.toggleAttribute('hidden', compact)
      }
    }
    mergeList(list, incoming)
  } else {
    holder.replaceChildren(none, fragment.content)
    list = holder.querySelector<HTMLElement>(':scope > ul')
  }
  if (!list) {
    box.located = undefined
    box.input.oninput = null
    box.folders.all.hidden = true
    box.folders.all.onclick = null
    if (href || folder) box.input.focus({ preventScroll: true })
    return
  }
  const next = filterRows(list, none, scroller, box)
  if (scroll) scroller.scrollTop = scroll
  // Restoring a single row must not decode the entire project's search
  // index. Most edits keep the focused element mounted.
  const findLink = (href: string) => list.querySelector<HTMLAnchorElement>('a[href="' + CSS.escape(href) + '"]')
  if (anchor) {
    const target = anchor.isConnected ? anchor : findLink(anchor.getAttribute('href')!)
    if (target && !target.closest('[hidden]')) scroller.scrollTop += target.getBoundingClientRect().top - y
  }
  if (folder || href) {
    let target = focused instanceof HTMLElement && focused.isConnected ? focused : null
    if (!target && href) target = findLink(href)
    if (!target && folder) target = list.querySelector('button[data-folder="' + CSS.escape(folder) + '"]')
    if (!target || target.closest('[hidden]')) target = next.input
    target.focus({ preventScroll: true })
  }
  return next
}

/** Share Vite's watcher. Hidden tabs and collapsed sidebars release the
 * HTTP connection and catch up by content version when visible again. */
export function watchRows(directory: string, version: string, update: (rows: string | TreeEdit) => void, unavailable?: () => void) {
  let unsubscribe: (() => void) | undefined
  let enabled = true
  function stop() {
    unsubscribe?.()
    unsubscribe = undefined
  }
  function sync() {
    if (!enabled || document.hidden) return stop()
    if (unsubscribe) return
    unsubscribe = subscribe(() => {
      const url = new URL(directory, location.href)
      url.searchParams.set('tree-events', version)
      const source = new EventSource(url)
      source.onmessage = event => {
        try {
          const rows = JSON.parse(event.data)
          if (!event.lastEventId || (typeof rows !== 'string' &&
              (rows?.base !== version || typeof rows.path !== 'string' || typeof rows.html !== 'string'))) {
            throw new Error('Missing tree version or invalid edit')
          }
          update(rows)
          version = event.lastEventId
        } catch {
          // A missed edit or stale DOM requires a complete snapshot.
          source.dispatchEvent(new Event('error'))
        }
      }
      return source
    }, async signal => {
      const url = new URL(directory, location.href)
      url.searchParams.set('rows', version)
      try {
        const response = await fetch(url, {signal})
        const next = response.headers.get('X-Element-Tree')
        if (!response.ok || !next) throw Error()
        if (next === version) return
        const html = await response.text()
        if (!signal.aborted) {
          update(html)
          version = next
        }
      } catch {
        if (!version && !signal.aborted) unavailable?.()
      }
    }, { needsInitialData: () => !version })
  }
  addEventListener('pagehide', stop)
  addEventListener('pageshow', sync)
  document.addEventListener('visibilitychange', sync)
  sync()
  return (on: boolean) => {
    enabled = on
    sync()
  }
}
