// The component rows from engine/tree.ts and the filter over them, shared by the tree page and the file list
// beside a preview.
import { $$ } from './dom'
import { filterBox } from './kit'

export type Rows = ReturnType<typeof filterRows>

/**
 * A filter for the links in `list`: a row matches by its path, and an export's row by its name as well.
 * `none` shows when nothing matches, and `top` scrolls back to the start while filtering.
 */
export function filterRows(list: HTMLElement, none: HTMLElement, top: () => void) {
  const { element, input } = filterBox('Filter components')
  const rows = $$<HTMLAnchorElement>('a', list).map((link) => {
    const query = new URL(link.href).searchParams
    const path = query.get('path') ?? ''
    const name = query.get('export')
    return { link, path, name, item: link.parentElement!, text: (path + ' ' + (name ?? '')).toLowerCase() }
  })
  // Folders, and files that list their exports, deepest first.
  const parents = $$('li:has(> ul)', list).reverse()
  let shown = rows.map((row) => row.link)
  let first: HTMLAnchorElement | undefined

  function filter() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
    // While filtering, the list keeps its height and starts at the top: nothing moves under the pointer.
    if (!words.length) list.style.minHeight = ''
    else if (!list.style.minHeight) list.style.minHeight = list.offsetHeight + 'px'
    top()
    const matches = rows.filter((row) => !(row.item.hidden = !words.every((word) => row.text.includes(word))))
    // A parent with no match of its own stays for what is left inside it.
    for (const item of parents) if (item.hidden || !item.querySelector(':scope > a')) item.hidden = !item.querySelector(':scope > ul > li:not([hidden])')
    shown = rows.filter((row) => !row.item.hidden).map((row) => row.link)
    // Enter opens the first match, so it is marked.
    first?.removeAttribute('data-first')
    first = words.length ? matches[0]?.link : undefined
    first?.setAttribute('data-first', '')
    none.hidden = matches.length > 0
  }
  input.oninput = filter

  return {
    element,
    input,
    /** Each row's link, with the file it opens and the export, if it opens one. */
    rows: rows.map(({ link, path, name }) => ({ link, path, name })),
    /**
     * Arrows move between the shown rows and from the first back up to the filter; in the filter, Enter opens
     * the first match and Escape clears it. Whether the key was used.
     */
    key(event: KeyboardEvent) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
      if (step) {
        event.preventDefault()
        const to = shown[shown.indexOf(document.activeElement as HTMLAnchorElement) + step] ?? (step < 0 ? input : null)
        to?.focus()
        return true
      }
      if (event.target !== input) return false
      if (event.key === 'Enter') (first ?? shown[0])?.click()
      else if (event.key === 'Escape' && input.value) {
        input.value = ''
        filter()
      } else return false
      return true
    },
  }
}
