// The panel's parts. Stage and Props are both built from these, so every row looks and behaves alike.
import { $, byHand, clamp, h } from './dom'

/** A piece of the panel: its element, and how to show the current value. */
export interface Part {
  element: HTMLElement
  sync(): void
}

export interface Option<T> {
  value: T
  /** The accessible name, and the text shown unless `text` or `icon` replaces it. */
  label: string
  text?: string
  /** SVG markup shown instead of text. */
  icon?: string
}

const CHEVRON =
  '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.75 5 6.5 8 3.75" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const LENS =
  '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'

let groups = 0

/** A text field. */
export const field = (label: string, placeholder: string, className = '') =>
  h('input', { type: 'text', className: 'pm-txt ' + className, placeholder, spellcheck: false, autocomplete: 'off', aria: { label } })

/** A field behind a lens, for narrowing a list as you type. */
export function filterBox(label: string) {
  const input = field(label, label)
  const element = h('div', { className: 'pm-inset pm-filter' }, input)
  element.insertAdjacentHTML('afterbegin', LENS)
  return { element, input }
}

/** A label and its controls, with a × in the gutter that undoes the change (shown on hover while changed). */
export function row(
  name: string,
  parts: Part | Part[],
  { changed, reset, top, title, required }: { changed(): boolean; reset(): void; top?: boolean; title?: string; required?: boolean },
): Part {
  const list = [parts].flat()
  const undo = h('button', { type: 'button', className: 'pm-undo', textContent: '×', title: `Reset ${name}`, aria: { label: `Reset ${name}` } })
  undo.onclick = (event) => {
    byHand(event)
    reset()
  }
  const label = h('span', { className: 'pm-label', textContent: name, title: title ? `${name} — ${title}` : name })
  if (required) label.append(h('b', { textContent: '*', title: 'Required' }))
  const controls = h('div', { className: 'pm-ctl' }, ...list.map((part) => part.element))
  const element = h('div', { className: 'pm-row' + (top ? ' pm-row-top' : '') }, undo, label, controls)
  return {
    element,
    sync() {
      const on = changed()
      element.toggleAttribute('data-changed', on)
      undo.hidden = !on
      for (const part of list) part.sync()
    },
  }
}

/** Every option on show, one click each: radios over a thumb that slides to the checked one. */
export function seg<T>(label: string, options: Option<T>[], get: () => T, set: (value: T) => void): Part {
  const name = 'pm-seg-' + ++groups
  const radios = options.map((option) => {
    const radio = h('input', { type: 'radio', name, aria: { label: option.label } })
    radio.onclick = (event) => {
      byHand(event)
      if (option.value !== get()) set(option.value)
    }
    return radio
  })
  const faces = options.map((option, index) => {
    const face = h('label', { title: option.icon ? option.label : '' }, radios[index])
    if (option.icon) face.insertAdjacentHTML('beforeend', option.icon)
    else face.append(option.text ?? option.label)
    return face
  })
  const element = h('div', { className: 'pm-seg', role: 'radiogroup', aria: { label } }, ...faces)
  element.style.setProperty('--n', String(options.length))
  return {
    element,
    sync() {
      const value = get()
      const index = options.findIndex((option) => option.value === value)
      for (const [i, radio] of radios.entries()) radio.checked = i === index
      element.toggleAttribute('data-none', index < 0)
      if (index >= 0) element.style.setProperty('--i', String(index))
    },
  }
}

/** A switch. */
export function toggle(label: string, get: () => boolean, set: (on: boolean) => void): Part {
  const element = h('input', { type: 'checkbox', role: 'switch', className: 'pm-switch', aria: { label } })
  element.onclick = (event) => {
    byHand(event)
    set(element.checked)
  }
  return { element, sync: () => void (element.checked = get()) }
}

/** A footer button. */
export function action(text: string, onclick: (event: MouseEvent) => void, className = '') {
  const element = h('button', { type: 'button', className: 'pm-action ' + className, textContent: text })
  element.onclick = onclick
  return element
}

// ───── Floating layers: the menu and the colour field open over the panel, so nothing in it moves ─────

let floating: { layer: HTMLElement; anchor: HTMLElement; gap: number; offset: number } | null = null

export const floatingFrom = (anchor: HTMLElement) => floating?.anchor === anchor

/** Opens `layer` under `anchor` (above it when there is no room), growing from the anchor. One layer is open at a time. */
export function float(layer: HTMLElement, anchor: HTMLElement, { gap = 4, left = anchor.getBoundingClientRect().left, instant = false } = {}) {
  dismiss()
  floating = { layer, anchor, gap, offset: left - anchor.getBoundingClientRect().left }
  anchor.setAttribute('aria-expanded', 'true')
  layer.toggleAttribute('data-instant', instant)
  layer.showPopover()
  placeFloat()
}

function placeFloat() {
  if (!floating) return
  const { layer, anchor, gap, offset } = floating
  const box = anchor.getBoundingClientRect()
  const menu = layer.id === 'pm-menu'
  if (menu) {
    layer.style.maxHeight = ''
    layer.style.minWidth = Math.min(innerWidth - 16, Math.max(120, anchor.offsetWidth)) + 'px'
  }
  const above = box.top - gap - 8
  const below = innerHeight - box.bottom - gap - 8
  const up = layer.offsetHeight > below && above > below
  if (menu) layer.style.maxHeight = Math.max(0, up ? above : below) + 'px'
  const x = clamp(box.left + offset, 8, Math.max(8, innerWidth - layer.offsetWidth - 8))
  layer.style.left = x + 'px'
  layer.style.top = (up ? box.top - gap - layer.offsetHeight : box.bottom + gap) + 'px'
  layer.style.transformOrigin = `${Math.round(box.left + box.width / 2 - x)}px ${up ? '100%' : '0%'}`
}

// Follow the panel after docking or opening. Leave the focus ring inside the menu's padding.
function reposition() {
  placeFloat()
  if (floating?.layer.id === 'pm-menu' && floating.layer.contains(document.activeElement)) {
    document.activeElement?.scrollIntoView({ block: 'nearest' })
  }
}
addEventListener('resize', () => {
  if (floating) requestAnimationFrame(reposition)
})
document.addEventListener('transitionend', event => {
  if (floating && event.propertyName === 'transform' && (event.target as Element).id === 'pm-panel') reposition()
})

/** Closes the open layer, if any; returns whether there was one. */
export function dismiss(refocus = false) {
  if (!floating) return false
  const { layer, anchor } = floating
  floating = null
  layer.hidePopover()
  anchor.setAttribute('aria-expanded', 'false')
  if (refocus && anchor.isConnected) anchor.focus({ preventScroll: true })
  return true
}

document.addEventListener(
  'pointerdown',
  (event) => {
    const target = event.target as Node
    if (floating && !floating.layer.contains(target) && !floating.anchor.contains(target)) dismiss()
  },
  true,
)
// A click inside the preview never reaches this document; the window losing focus is how it shows.
addEventListener('blur', () => dismiss())

/** A filled field showing the value; its options open in the menu. For choices too long to lay out. */
export function pick<T>(label: string, options: Option<T>[] | (() => Option<T>[]), get: () => T, set: (value: T) => void, className = '') {
  const menu = $('#pm-menu')
  const list = () => (typeof options === 'function' ? options() : options)
  const text = h('span')
  const element = h('button', { type: 'button', className: 'pm-pick ' + className, aria: { haspopup: 'menu', expanded: 'false' } }, text)
  element.insertAdjacentHTML('beforeend', CHEVRON)

  let displayed: Option<T>[] = []
  let selected: T
  function open(instant: boolean, edge?: 'first' | 'last') {
    if (floatingFrom(element)) return void dismiss()
    populate(list(), get(), instant, edge)
  }

  function populate(choices: Option<T>[], current: T, instant: boolean, edge?: 'first' | 'last') {
    const refreshing = floatingFrom(element)
    if (!choices.length || element.hidden) {
      if (refreshing) dismiss()
      return
    }
    // A live edit can add, remove or reorder roles and component exports.
    // Preserve the keyboard cursor by value, independently of the selection.
    const focused = refreshing ? displayed[[...menu.children].findIndex(item => item === document.activeElement)] : undefined
    displayed = choices
    selected = current
    menu.setAttribute('aria-label', label)
    menu.replaceChildren(
      ...choices.map((option) => {
        const item = h('button', { type: 'button', role: 'menuitemradio', tabIndex: -1, textContent: option.label, title: option.label, aria: { checked: String(option.value === current) } })
        item.onclick = (picked) => {
          byHand(picked)
          dismiss(true)
          set(option.value)
        }
        return item
      }),
    )
    if (refreshing) placeFloat()
    else float(menu, element, { instant })
    const items = [...menu.children] as HTMLElement[]
    const retained = focused && items[choices.findIndex(option => option.value === focused.value)]
    const initial = retained ?? (edge === 'last' ? items[items.length - 1] : edge === 'first' ? items[0]
      : menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? items[0])
    initial.focus({ preventScroll: true })
    initial.scrollIntoView({ block: 'nearest' })
    let prefix = ''
    let last = 0
    menu.onkeydown = (event) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Tab') {
        dismiss(true)
        return
      }
      const at = items.indexOf(document.activeElement as HTMLElement)
      const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 } as Record<string, number | undefined>)[event.key]
      if (to !== undefined) {
        event.preventDefault()
        items[(to + items.length) % items.length].focus()
        prefix = ''
      } else if (event.key.length === 1 && event.key !== ' ') {
        // Type ahead inside the menu, including letters normally used for stage shortcuts.
        event.preventDefault()
        event.stopPropagation()
        const letter = event.key.toLowerCase()
        prefix = event.timeStamp - last > 600 || prefix === letter ? letter : prefix + letter
        last = event.timeStamp
        const start = at + (prefix.length === 1 ? 1 : 0)
        for (let i = 0; i < items.length; i++) {
          const item = items[(start + i + items.length) % items.length]
          if (item.textContent?.toLowerCase().startsWith(prefix)) {
            item.focus()
            break
          }
        }
      }
    }
  }
  element.onclick = (event) => open(!byHand(event))
  element.onkeydown = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open(true, event.key === 'ArrowDown' ? 'first' : 'last')
  }

  return {
    element,
    sync() {
      const value = get()
      const choices = list()
      const shown = choices.find((option) => option.value === value)?.label ?? (value == null || value === '' ? '—' : String(value))
      text.textContent = shown
      element.setAttribute('aria-label', `${label}: ${shown}`)
      if (!floatingFrom(element)) return
      if (element.hidden || choices.length !== displayed.length ||
          choices.some(({ value, label }, i) => value !== displayed[i].value || label !== displayed[i].label)) {
        populate(choices, value, true)
      } else if (selected !== value) {
        choices.forEach((choice, i) => {
          if (choice.value === selected || choice.value === value) menu.children[i].setAttribute('aria-checked', String(choice.value === value))
        })
        selected = value
      }
    },
  }
}
