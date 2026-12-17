// The component tree: a directory can start empty and acquire its first component while open.
import { $, typingIn } from './dom'
import { filterRows, replaceRows, treeFilter, watchRows } from './rows'

const holder = $('.tree')
const none = $('.tree > [hidden]')
const list = holder.querySelector<HTMLElement>(':scope > ul')
// Keep the same filter through a transient empty tree during a save.
const box = treeFilter(holder, holder.dataset.scope + ':' + (new URL(location.href).searchParams.get('path') ?? ''))
$('.tree-head').prepend(box.folders.all)
const scroller = document.scrollingElement ?? document.documentElement
let rows = list ? filterRows(list, none, scroller, box) : undefined
if (rows) $('.tree-head').append(rows.element)

watchRows(location.href, holder.dataset.version ?? '', html => {
  rows = replaceRows(holder, none, rows, html, scroller, box)
  if (rows && !rows.element.isConnected) $('.tree-head').append(rows.element)
})

// `/` or any character goes to the filter; arrows move between rows; Enter opens the first match.
document.addEventListener('keydown', (event) => {
  if (!rows || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || rows.key(event)) return
  if (event.target !== rows.input && event.key.length === 1 && event.key !== ' ' && !typingIn(event.target)) {
    if (event.key === '/') event.preventDefault()
    rows.input.focus()
  }
})
