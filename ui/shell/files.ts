// The project's components down the left of a preview: the component tree, compact, so moving to another
// component doesn't mean going back to the tree. S or the panel's Components button shows and hides it.
import type { ShellConfig } from '../../engine/shell'
import { $ } from './dom'
import { filterRows, type Rows } from './rows'
import { readStored, writeStored } from './storage'

const SHOWN = 'element:files'
const SCROLL = 'element:files-scroll'
// Narrower than this, the list covers the preview instead of standing beside it, so it never opens by itself.
const wide = matchMedia('(min-width: 701px)')

export type Files = ReturnType<typeof createFiles>

export function createFiles(config: ShellConfig) {
  const nav = $('#files')
  const button = $<HTMLButtonElement>('.pm-all')
  const holder = $('.files-rows')
  const { tree } = config
  let rows: Rows | undefined
  let active: string | null | undefined
  let current: HTMLAnchorElement | undefined
  if (!tree) return { toggle() {}, sync(_active?: string | null) {} }

  const name = $<HTMLAnchorElement>('.files-name')
  name.textContent = tree.name
  name.href = tree.url
  button.hidden = false
  button.onclick = () => toggle()
  $('.files-hide').onclick = () => toggle(false)
  nav.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey) rows?.key(event)
  })
  // Where the list was scrolled survives moving to the next component.
  const session = () => sessionStorage
  addEventListener('pagehide', () => writeStored(SCROLL, String(holder.scrollTop), session))

  async function load() {
    const url = new URL(tree!.url, location.href)
    url.searchParams.set('rows', '')
    const html = await fetch(url).then((response) => (response.ok ? response.text() : ''))
    holder.insertAdjacentHTML('beforeend', html)
    const list = holder.querySelector<HTMLElement>(':scope > ul')
    if (!list) return
    rows = filterRows(list, $(':scope > [hidden]', holder), () => (holder.scrollTop = 0))
    holder.before(rows.element)
    holder.scrollTop = Number(readStored(SCROLL, session)) || 0
    mark()
    // Where the list was left shows this preview's row too, unless the move came from elsewhere: then it is centred.
    const at = current?.getBoundingClientRect()
    const box = holder.getBoundingClientRect()
    if (at && (at.top < box.top || at.bottom > box.bottom)) holder.scrollTop += at.top - box.top - (box.height - at.height) / 2
  }

  /** Marks this preview's row: the export's own row where the file lists its exports, otherwise the file's. */
  function mark() {
    if (!rows) return
    const here = rows.rows.filter((row) => row.path === config.path)
    const row = here.find((row) => row.name === active) ?? here.find((row) => row.name === null)
    if (row?.link === current) return
    current?.removeAttribute('aria-current')
    current = row?.link
    current?.setAttribute('aria-current', 'page')
  }

  function show(on: boolean) {
    nav.hidden = !on
    document.body.toggleAttribute('data-files', on)
    button.setAttribute('aria-expanded', String(on))
    if (on && !rows) load()
  }

  function toggle(on = nav.hidden) {
    show(on)
    writeStored(SHOWN, on ? '1' : '0')
  }

  const stored = readStored(SHOWN)
  if (wide.matches && (stored ? stored === '1' : tree.open)) show(true)

  return {
    /** Shows or hides the list, and remembers which. */
    toggle,
    /** Follows the export being previewed. */
    sync(exportName?: string | null) {
      active = exportName
      mark()
    },
  }
}
