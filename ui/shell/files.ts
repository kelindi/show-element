// The project's components down the left of a preview: the component tree, compact, so moving to another
// component doesn't mean going back to the tree. S or the panel's Components button shows and hides it.
import type { ShellConfig } from '../../engine/shell'
import type { Store } from './state'
import { $ } from './dom'
import { trackMovedFile } from './moved-file'
import { replaceRows, treeFilter, watchRows, type Rows } from './rows'
import { readStored, writeStored } from './storage'

const SHOWN = 'element:files'

export type Files = ReturnType<typeof createFiles>

export function createFiles(store: Store, changeFile: (config: ShellConfig) => void) {
  let { config } = store
  const nav = $('#files')
  const button = $<HTMLButtonElement>('.pm-all')
  const holder = $('.files-rows')
  const { tree } = config
  let rows: Rows | undefined
  let watching: ((on: boolean) => void) | undefined
  const message = $(':scope > .pm-empty', holder)
  let active: string | null | undefined
  let current: HTMLAnchorElement | undefined
  let localRows: ReturnType<Rows['forPath']> = []
  if (!tree) return { selectExport, search() {}, toggle() {}, sync(_active?: string | null) {} }

  const name = $<HTMLAnchorElement>('.files-name')
  name.textContent = tree.name
  name.href = tree.url
  button.hidden = false
  button.onclick = () => toggle()
  const locate = $<HTMLButtonElement>('.files-locate')
  locate.onclick = () => {
    if (!current || !rows) return
    rows.locate(current)
    current.focus({ preventScroll: true })
    reveal()
  }
  $('.files-hide').onclick = () => toggle(false)
  nav.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey) rows?.key(event)
  })
  // Where the list was scrolled survives moving to the next component.
  const session = () => sessionStorage
  const scrollKey = 'element:files-scroll:' + tree.authScope
  const filterKey = 'element:files-filter:' + tree.authScope
  const fromTree = new URL(location.href).searchParams.get('tree') === '1'
  // Only carry the sidebar search to a link chosen inside it. Opening a file
  // from the project root should always show its full surroundings.
  const saved = readStored(filterKey, session)
  if (saved) writeStored(filterKey, null, session)
  function rememberFilter(value: string) {
    if (history.state?.filesFilter !== value) history.replaceState({ ...history.state, filesFilter: value }, '')
  }
  // Keep the input usable during the first request and across empty trees.
  const box = treeFilter(holder, tree.authScope + ':')
  $('.files-hide').before(box.folders.all)
  const moved = trackMovedFile(nav, path => {
    const targets = rows?.forPath(path)
    const match = targets?.find(row => row.name === active) ?? targets?.[0]
    if (!match) return
    cancel()
    void openFile(new URL(match.link.href), false, config.tree?.fileId)
  })
  const status = $('.files-status', nav)
  const label = $('span', status)
  const retry = $<HTMLButtonElement>('button', status)
  status.before(box.element)
  const prefix = location.href + '\n'
  const initial = saved?.startsWith(prefix) ? saved.slice(prefix.length) : history.state?.filesFilter
  if (initial) {
    box.input.value = initial
    rememberFilter(initial)
  }
  box.input.addEventListener('change', () => rememberFilter(box.input.value))

  let pending: AbortController | undefined
  let opening: { link: HTMLAnchorElement; url: URL } | undefined
  function clearOpening() {
    opening?.link.removeAttribute('data-opening')
    opening = undefined
  }
  function cancel() {
    status.hidden = true
    retry.onclick = null
    clearOpening()
    pending?.abort()
    pending = undefined
    nav.removeAttribute('aria-busy')
  }
  addEventListener('pagehide', cancel)

  function push(url: URL) {
    if (url.href !== location.href) {
      history.pushState({ filesOpen: !nav.hidden, filesFilter: box.input.value }, '', url)
    }
  }

  // The browser changes location before a Back/Forward fetch settles.
  // A choice inside the still-mounted frame belongs to that frame's file.
  function selectExport(name: string) {
    if (!store.tree) return store.patch({ export: name })
    cancel()
    const url = new URL(location.href)
    url.searchParams.set('path', config.path)
    url.searchParams.set('export', name)
    push(url)
    store.navigateExport(name)
    reveal()
  }

  async function openFile(url: URL, traversal: boolean, expectedId?: string) {
    const request = pending = new AbortController()
    nav.setAttribute('aria-busy', 'true')
    const file = url.searchParams.get('path')?.split('/').pop()
    const timer = setTimeout(() => request.abort(), 10000)
    const slow = setTimeout(() => {
      if (pending !== request) return
      label.textContent = label.title = 'Opening ' + file + '…'
      retry.hidden = true
      status.hidden = false
    }, 300)
    let next: ShellConfig
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/vnd.element.preview+json' }, signal: request.signal,
      })
      if (!response.ok) throw Error()
      next = await response.json()
      if (pending !== request) return
      // A proxy can return a successful JSON error envelope. Keep the
      // current frame and its edits if this is not a preview configuration.
      if (!next?.file || !next.stage || typeof next.frame !== 'string' ||
          next.path !== url.searchParams.get('path') || (expectedId && next.tree?.fileId !== expectedId)) throw Error()
      // Directory responses include every export's schemas and presets.
      // Retarget only the selection and frame when a later click changed it.
      if (opening && opening.url.href !== url.href) {
        url = opening.url
        const selected = url.searchParams.get('export')
        const target = new URL(next.frame, location.href)
        if (selected) target.searchParams.set('export', selected)
        else target.searchParams.delete('export')
        next.frame = target.pathname + target.search
        next.exportName = selected ?? undefined
      }
    } catch {
      if (pending !== request) return
      url = opening?.url ?? url
      // A file can disappear while the watcher catches up, or the server
      // can be restarting. Keep the mounted preview and its unsaved work.
      if (traversal || new URL(location.href).searchParams.get('path') !== config.path) {
        const previous = new URL(location.href)
        previous.searchParams.set('path', config.path)
        if (store.state.export) previous.searchParams.set('export', store.state.export)
        else previous.searchParams.delete('export')
        history.replaceState(history.state, '', previous)
      }
      if (nav.hidden) toggle(true)
      label.textContent = label.title = 'Could not open ' + file
      retry.hidden = status.hidden = false
      retry.onclick = () => {
        cancel()
        void openFile(url, traversal, expectedId)
      }
      return
    } finally {
      clearTimeout(timer)
      clearTimeout(slow)
      if (pending === request) {
        clearOpening()
        pending = undefined
        nav.removeAttribute('aria-busy')
      }
    }
    if (request.signal.aborted) return
    status.hidden = true
    try {
      // A different server or a CLI-owned session needs a new shell.
      if (next.tree?.authScope !== tree!.authScope || next.apiUrl || next.compare) throw Error()
      if (!traversal && !expectedId) push(url)
      else if (url.href !== location.href) history.replaceState(history.state, '', url)
      moved.reset()
      config = next
      localRows = rows?.forPath(config.path) ?? []
      active = undefined
      changeFile(next)
      if (expectedId && box.input.value && !localRows.some(row => row.link.getClientRects().length)) {
        box.input.value = ''
        box.input.dispatchEvent(new Event('input'))
        rememberFilter('')
      }
      if (traversal || expectedId) reveal()
    } catch {
      if (url.href === location.href) location.reload()
      else {
        writeStored(filterKey, url.href + '\n' + box.input.value, session)
        location.assign(url)
      }
    }
  }

  holder.addEventListener('click', event => {
    const link = (event.target as Element).closest('a')
    if (!link || !rows || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    rememberFilter(rows.input.value)
    const url = new URL(link.href)
    const local = store.tree && url.origin === location.origin && url.pathname === location.pathname
    const path = url.searchParams.get('path')
    if (local && path !== config.path) {
      event.preventDefault()
      // Repeated clicks and export changes share a fetch and its timeout.
      // Traversals and verified moves never set opening.
      const reuse = opening && pending && !pending.signal.aborted && path === opening.url.searchParams.get('path')
      if (!reuse) cancel()
      if (opening?.link !== link) {
        clearOpening()
        opening = { link, url }
        link.setAttribute('data-opening', '')
      }
      if (!reuse) void openFile(url, false)
      return
    }
    cancel()
    if (local) {
      const name = url.searchParams.get('export')
      if (!name || store.exports.names.includes(name)) {
        event.preventDefault()
        push(url)
        if (current === link && box.input.value.trim()) rows.reveal(link)
        store.navigateExport(name)
        return
      }
    }
    writeStored(filterKey, link.href + '\n' + rows.input.value, session)
  })
  if (store.tree) addEventListener('popstate', event => {
    cancel()
    const url = new URL(location.href)
    const filter = event.state?.filesFilter ?? ''
    if (box.input.value !== filter) {
      box.input.value = filter
      box.input.dispatchEvent(new Event('input'))
    }
    show(event.state?.filesOpen ?? true)
    if (url.searchParams.get('path') === config.path) {
      store.navigateExport(url.searchParams.get('export'))
      reveal()
    } else void openFile(url, true)
  })
  function rememberScroll() {
    if (rows && !nav.hidden) writeStored(scrollKey, String(holder.scrollTop), session)
  }
  addEventListener('pagehide', rememberScroll)

  // An empty version requests the initial list over the live connection.
  // The same subscription handles retries and short-request fallback.
  function load() {
    let initial = true
    message.hidden = true
    watching = watchRows(tree!.url, '', html => {
      message.textContent = 'No matching components.'
      const wasPresent = !!localRows.length
      rows = replaceRows(holder, message, rows, html, holder, box)
      localRows = rows?.forPath(config.path) ?? []
      if (store.tree) moved.update(config, wasPresent, !!localRows.length)
      current = undefined
      locate.disabled = true
      mark()
      if (!initial || !rows) return
      initial = false
      const savedScroll = Number(readStored(scrollKey, session))
      if (savedScroll) holder.scrollTop = savedScroll
      reveal()
    }, () => {
      message.textContent = 'Could not load components. Retrying…'
      message.hidden = false
    })
  }

  function reveal(previousHeight?: number) {
    if (nav.hidden || !current?.getClientRects().length) return
    const at = current.getBoundingClientRect()
    const box = holder.getBoundingClientRect()
    // Follow a visible selection when a split pane shrinks, but leave
    // someone browsing elsewhere in the tree at their own scroll position.
    if (previousHeight && (at.top < box.top || at.bottom > box.top + previousHeight)) return
    if (at.top < box.top || at.bottom > box.bottom) holder.scrollTop += at.top - box.top - (box.height - at.height) / 2
  }
  let listHeight = 0
  new ResizeObserver(() => {
    const height = holder.getBoundingClientRect().height
    if (height && height < listHeight) reveal(listHeight)
    if (height) listHeight = height
  }).observe(holder)

  /** Marks this preview's row: the export's own row where the file lists its exports, otherwise the file's. */
  function mark() {
    if (!rows) return
    const row = localRows.find(row => row.name === active) ?? localRows.find(row => row.name === null)
    rows.releaseLocation(row?.link)
    if (row?.link === current) return
    current?.removeAttribute('aria-current')
    current = row?.link
    locate.disabled = !current
    if (current && !current.hasAttribute('aria-current')) {
      rows.reveal(current)
      current.setAttribute('aria-current', 'page')
    }
  }

  function show(on: boolean) {
    if (!on) rememberScroll()
    nav.hidden = !on
    document.body.toggleAttribute('data-files', on)
    button.setAttribute('aria-expanded', String(on))
    if (watching) watching(on)
    else if (on) load()
  }

  function toggle(on = nav.hidden) {
    show(on)
    writeStored(SHOWN, on ? '1' : '0')
    history.replaceState({ ...history.state, filesOpen: on, filesFilter: box.input.value }, '')
  }

  const stored = readStored(SHOWN)
  if (history.state?.filesOpen ?? (fromTree || (stored ? stored === '1' : tree.open))) show(true)

  return {
    selectExport,
    /** Shows or hides the list, and remembers which. */
    toggle,
    search() {
      if (nav.hidden) toggle(true)
      box.input.focus()
      box.input.select()
    },
    /** Follows the export being previewed. */
    sync(exportName?: string | null) {
      if (active === exportName) return
      active = exportName
      mark()
    },
  }
}
