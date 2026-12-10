// The component tree: the page a directory opens on. Its rows are links rendered by engine/tree.ts;
// this adds the filter and the keys.
import { $, typingIn } from './dom'
import { filterRows } from './rows'

const list = document.querySelector<HTMLElement>('.tree > ul')
if (list) startTree(list)

function startTree(list: HTMLElement) {
  const rows = filterRows(list, $('.tree > [hidden]'), () => scrollTo(0, 0))
  $('.tree-head').append(rows.element)

  // `/` or any character goes to the filter; arrows move between rows; Enter opens the first match.
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || rows.key(event)) return
    if (event.target !== rows.input && event.key.length === 1 && event.key !== ' ' && !typingIn(event.target)) {
      if (event.key === '/') event.preventDefault()
      rows.input.focus()
    }
  })
}
