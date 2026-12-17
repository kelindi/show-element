import type { Variant } from '../../../engine/variants'
import { byHand, h } from '../dom'
import { createStrip, stripLabel } from './strip'

export const variantName = (id: string) => (id === 'default' ? 'Default export' : id)

export function createVariantTabs(list: HTMLElement, open: (id: string, animate: boolean) => void) {
  const strip = createStrip(list, 'tabs')
  let drag: { pointer: number; current: string; start: number } | undefined
  let edge = 0
  let timer: number | undefined
  function stop() {
    clearTimeout(timer)
    drag = undefined
    edge = 0
  }
  // At the edge of an overflowing row the pointer can no longer reach the
  // adjacent tab. Step one option at a time and let the strip reveal it.
  function advance() {
    if (!drag || !edge || !list.hasPointerCapture(drag.pointer)) return
    const current = strip.buttons.get(drag.current)
    const sibling = edge > 0 ? current?.nextElementSibling : current?.previousElementSibling
    const id = sibling?.getAttribute('data-id')
    if (!id) return
    drag.current = id
    open(id, false)
    timer = window.setTimeout(advance, 150)
  }
  // Mouse/pen scrubbing is direct. Leave touch swipes to native horizontal scrolling.
  list.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return
    const id = (event.target as Element).closest<HTMLElement>('.cmp-tab')?.dataset.id
    stop()
    if (id) drag = { pointer: event.pointerId, current: id, start: event.clientX }
  })
  list.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId || !(event.buttons & 1)) return
    const captured = list.hasPointerCapture(event.pointerId)
    if (!captured && Math.abs(event.clientX - drag.start) < 4) return
    const box = list.getBoundingClientRect()
    const inside = event.clientY >= box.top && event.clientY <= box.bottom
    const x = Math.min(box.right - 4, Math.max(box.left + 4, event.clientX))
    const tab = inside ? document.elementFromPoint(x, event.clientY)?.closest<HTMLElement>('.cmp-tab') : null
    const id = tab?.dataset.id
    const direction = !inside ? 0
      : x >= box.right - 18 && list.scrollLeft + list.clientWidth < list.scrollWidth - 1 ? 1
      : x <= box.left + 18 && list.scrollLeft > 1 ? -1 : 0
    const changed = tab && id && id !== drag.current && list.contains(tab)
    if (!captured && (changed || direction)) list.setPointerCapture(event.pointerId)
    if (changed) {
      drag.current = id
      open(id, false)
    }
    if (direction !== edge) {
      clearTimeout(timer)
      edge = direction
      if (edge) timer = window.setTimeout(advance, 210)
    }
  })
  const end = (event: PointerEvent) => {
    if (drag?.pointer === event.pointerId) stop()
  }
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  list.addEventListener('lostpointercapture', end)
  window.addEventListener('blur', stop)

  function update(variants: Variant[], trying: string | null, picked: string | null) {
    if (trying === null) stop()
    strip.update(variants.map(v => v.id), trying, id => h('button', {
      type: 'button', role: 'tab', className: 'cmp-tab', aria: { label: variantName(id) }, tabIndex: -1, data: { id },
      onclick: event => open(id, byHand(event)),
    }, stripLabel(variantName(id))))
    variants.forEach(({ id, caption }, i) => {
      const button = strip.buttons.get(id)!
      button.title = (caption ? variantName(id) + ' — ' + caption : variantName(id)) + ' (' + (i + 1) + ')'
      button.toggleAttribute('data-picked', picked === id)
    })
  }

  function select(id: string | null, animate: boolean) {
    if (id === null) stop()
    strip.select(id === null ? undefined : strip.buttons.get(id), animate)
  }
  return { select, update }
}
