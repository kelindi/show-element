import { h, still } from '../dom'

// Related variants often differ only at the end of a long export name.
// Constrain the text inside the button so the moving thumb stays unclipped.
export function stripLabel(name: string) {
  const label = h('span', { className: 'cmp-strip-label' })
  if (/^[a-zA-Z0-9_$]{20,}$/.test(name)) {
    const words = name.match(/[A-Z][a-z0-9]+[A-Z][a-z0-9]+$/)?.[0]
    const tail = words && words.length <= 14 ? words : name.slice(-12)
    label.append(h('span', { textContent: name.slice(0, -tail.length) }), h('span', { textContent: tail }))
  } else label.textContent = name
  return label
}

/** Keep the highlight attached to its button, including through font and pane resizes.
 * The reply has a high-contrast selected face of its own, so only scroll it into view. */
export function createStrip(list: HTMLElement, kind: 'tabs' | 'states' | 'device' | 'reply') {
  const attr = kind === 'tabs' ? 'aria-selected' : 'aria-checked'
  const thumb = kind === 'reply' ? null : h('span', { className: 'cmp-thumb', aria: { hidden: 'true' } })
  let selected: HTMLButtonElement | undefined
  let slide: Animation | undefined
  let overflowing = false
  const reveal = () => selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  function edges() {
    const end = list.scrollWidth - list.clientWidth
    overflowing = end > 1
    list.toggleAttribute('data-before', list.scrollLeft > 1)
    list.toggleAttribute('data-after', list.scrollLeft < end - 1)
  }
  const resize = new ResizeObserver(() => {
    edges()
    // Pointer-down focuses a tab before the click selects it. Scrolling
    // back to the old selection here would move the target out of reach.
    const focused = document.activeElement
    if (overflowing && focused?.parentElement === list && focused !== selected) return
    if (overflowing) reveal()
  })
  list.addEventListener('scroll', edges, { passive: true })
  // A mouse wheel has no horizontal axis. Leave trackpad swipes and zoom
  // gestures native, and let the page scroll when the strip reaches its end.
  list.addEventListener('wheel', event => {
    if (!overflowing || event.deltaX || !event.deltaY || event.shiftKey || event.ctrlKey || event.metaKey) return
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1
    const before = list.scrollLeft
    list.scrollLeft += event.deltaY * unit
    if (list.scrollLeft !== before) event.preventDefault()
  }, { passive: false })
  still.addEventListener('change', () => slide?.cancel())

  function observe() {
    resize.disconnect()
    resize.observe(list)
    for (const child of list.children) resize.observe(child)
  }
  observe()

  function select(next?: HTMLButtonElement, animate = false) {
    if (next === selected) return
    // Sample before cancelling, so reversing a click starts at the current position.
    const from = animate && selected && next && !still.matches ? thumb?.getBoundingClientRect() : null
    const to = from && next?.getBoundingClientRect()
    slide?.cancel()
    if (selected) {
      selected.setAttribute(attr, 'false')
      if (kind === 'tabs') selected.tabIndex = -1
    }
    selected = next
    if (!next) return thumb?.remove()
    next.setAttribute(attr, 'true')
    if (kind === 'tabs') next.tabIndex = 0
    if (thumb) next.append(thumb)
    if (thumb && from?.width && to?.width) {
      const dx = from.left + from.width / 2 - to.left - to.width / 2
      slide = thumb.animate([
        { transform: `translateX(${dx}px) scaleX(${from.width / to.width})` },
        { transform: 'none' },
      ], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
    }
    if (document.activeElement !== next && list.contains(document.activeElement)) next.focus({ preventScroll: true })
    if (overflowing) reveal()
  }

  // Keep focus, pointer capture and scroll position through ordinary session updates.
  const buttons = new Map<string, HTMLButtonElement>()
  function update(ids: string[], current: string | null, create: (id: string) => HTMLButtonElement, animate = false) {
    const previous = [...buttons.keys()]
    const changed = previous.length !== ids.length || ids.some((id, i) => id !== previous[i])
    const focused = changed && list.contains(document.activeElement) ? document.activeElement : null
    if (changed) {
      const ordered = ids.map(id => {
        const retained = buttons.get(id)
        if (retained) {
          buttons.delete(id)
          return retained
        }
        const button = create(id)
        button.setAttribute(attr, 'false')
        return button
      })
      for (const removed of buttons.values()) removed.remove()
      buttons.clear()
      // Moving a focused button with insertBefore blurs it and can lose a
      // click in progress. Leave that button in place and move its siblings.
      let cursor = list.firstElementChild
      for (const [i, button] of ordered.entries()) {
        buttons.set(ids[i], button)
        if (button === cursor) cursor = cursor.nextElementSibling
        else if (button === focused) cursor = button.nextElementSibling
        else list.insertBefore(button, cursor)
      }
      observe()
    }
    select(current === null ? undefined : buttons.get(current), animate)
    if (focused && !focused.isConnected) selected?.focus({ preventScroll: true })
  }
  return { buttons, select, update }
}
