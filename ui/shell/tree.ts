// The component tree: the page a directory opens on. Its rows are links rendered by engine/tree.ts;
// this adds the filter and the keys.
import { $, $$, typingIn } from './dom'
import { filterBox } from './kit'

const list = document.querySelector<HTMLElement>('.tree > ul')
if (list) startTree(list)

function startTree(list: HTMLElement) {
  const { element, input } = filterBox('Filter components')
  const none = $('.tree > [hidden]')
  // A row is found by its path, and an export's row by its name as well.
  const rows = $$<HTMLAnchorElement>('a', list).map((link) => {
    const query = new URL(link.href).searchParams
    return { link, item: link.parentElement!, text: (query.get('path') + ' ' + (query.get('export') ?? '')).toLowerCase() }
  })
  // Folders, and files that list their exports, deepest first.
  const parents = $$('li:has(> ul)', list).reverse()
  let shown = rows.map((row) => row.link)
  let first: HTMLAnchorElement | undefined
  $('.tree-head').append(element)

  function filter() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
    // While filtering, the list keeps its height and the page starts at the top: nothing moves under the pointer.
    if (!words.length) list.style.minHeight = ''
    else if (!list.style.minHeight) list.style.minHeight = list.offsetHeight + 'px'
    scrollTo(0, 0)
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

  // `/` or any character goes to the filter; arrows move between rows; Enter opens the first match.
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) {
      event.preventDefault()
      const to = shown[shown.indexOf(document.activeElement as HTMLAnchorElement) + step] ?? (step < 0 ? input : null)
      to?.focus()
    } else if (event.target === input) {
      if (event.key === 'Enter') (first ?? shown[0])?.click()
      if (event.key === 'Escape') {
        input.value = ''
        filter()
      }
    } else if (event.key.length === 1 && event.key !== ' ' && !typingIn(event.target)) {
      if (event.key === '/') event.preventDefault()
      input.focus()
    }
  })
}
