import { h } from './dom'
import { readStored, writeStored } from './storage'

type Folder = HTMLButtonElement

// An export row may be nested under its file before reaching a folder.
export function containingFolder(item: Element): Folder | undefined {
  for (let list = item.closest('ul'); list; list = list.parentElement?.closest('ul') ?? null) {
    const button = list.previousElementSibling
    if (button instanceof HTMLButtonElement && button.hasAttribute('data-folder')) return button
  }
}

function expand(button: Folder, open: boolean) {
  const children = button.nextElementSibling as HTMLElement
  if (children.hidden === open) {
    children.hidden = !open
    button.setAttribute('aria-expanded', String(open))
  }
}

/** Root and sidebar share folder choices in this tab. Searching opens
 * branches temporarily, without rewriting the user's normal layout. */
export function treeFolders(scope: string) {
  const key = 'element:folders:' + scope
  const session = () => sessionStorage
  let choices = new Map<string, boolean>()
  try { choices = new Map(JSON.parse(readStored(key, session) ?? '[]')) } catch { /* Ignore a malformed preference. */ }
  // The current selection is temporary. Only direct folder actions
  // should change the layout remembered by the directory and sidebar.
  const revealed = new Set<string>()
  const foldedResults = new Set<string>()
  let search = ''
  const all = h('button', { type: 'button', hidden: true, className: 'pm-icon-btn tree-fold' })
  all.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.5 8 2l3.5 3.5"/><path d="M4.5 10.5 8 14l3.5-3.5"/></svg>'
  const defaultOpen = (list: HTMLElement) => choices.get('') ?? !list.hasAttribute('data-compact')
  function refresh(list: HTMLElement) {
    if (search) return
    all.hidden = !list.querySelector('button[data-folder]')
    const collapse = !!list.querySelector(':scope > li > button[aria-expanded=true]')
    all.toggleAttribute('data-collapse', collapse)
    all.title = collapse ? 'Collapse all folders' : 'Expand all folders'
    all.setAttribute('aria-label', all.title)
  }
  function toggleAll(list: HTMLElement) {
    if (search) return
    const open = !all.hasAttribute('data-collapse')
    revealed.clear()
    choices.clear()
    // No folder has an empty path. Keep one default even for huge projects.
    choices.set('', open)
    save()
    sync(list, '', true)
  }
  function save() {
    writeStored(key, JSON.stringify([...choices]), session)
  }
  function toggle(button: Folder) {
    const path = button.dataset.folder!
    const open = button.getAttribute('aria-expanded') === 'false'
    expand(button, open)
    if (search) {
      if (open) foldedResults.delete(path)
      else foldedResults.add(path)
    } else {
      revealed.delete(path)
      choices.set(path, open)
      // Explicitly opening a subfolder also keeps its path reachable.
      if (open) {
        for (let parent = containingFolder(button); parent; parent = containingFolder(parent)) {
          choices.set(parent.dataset.folder!, true)
        }
      }
      save()
    }
  }
  function sync(list: HTMLElement, query: string, initial = false) {
    if (search === query && !initial) return
    const restore = foldedResults.size > 0
    if (search !== query) foldedResults.clear()
    const changed = !!search !== !!query
    search = query
    if (changed || initial) all.disabled = !!query
    if (!changed && !initial && !restore) return
    if (initial && !changed && !query && !choices.size && !revealed.size) return refresh(list)
    const open = defaultOpen(list)
    for (const button of list.querySelectorAll<Folder>('button[data-folder]')) {
      const path = button.dataset.folder!
      expand(button, search ? !foldedResults.has(path) : revealed.has(path) || (choices.get(path) ?? open))
    }
    refresh(list)
  }
  function reveal(list: HTMLElement, link: Element) {
    const previous = new Set(revealed)
    revealed.clear()
    const open = defaultOpen(list)
    for (let button = containingFolder(link); button; button = containingFolder(button)) {
      const path = button.dataset.folder!
      expand(button, true)
      foldedResults.delete(path)
      previous.delete(path)
      if (!(choices.get(path) ?? open)) revealed.add(path)
    }
    // While filtering the matches determine visibility. Clearing the search
    // restores the normal layout with just the latest selection revealed.
    if (search) return
    for (const path of previous) {
      const button = list.querySelector<Folder>('button[data-folder="' + CSS.escape(path) + '"]')
      if (button) expand(button, choices.get(path) ?? open)
    }
  }
  return { all, refresh, toggleAll, sync, toggle, reveal, get foldedResults() { return foldedResults.size > 0 } }
}
