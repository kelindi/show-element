import { $, arrowKeys, clamp } from './dom'
import { dismiss } from './kit'
import { createMark } from './mark'
import { readStored, writeStored } from './storage'

const GAP = 8
/** How far the panel keeps from the window's edge. */
const EDGE = 16
/** The height the panel wants before it docks somewhere else. */
const ROOM = 400
const SEEN = 'show-element.seen'
const POSITION = 'show-element.position'

const withinViewport = (value: number, extent: number, size: number) => Math.max(GAP, Math.min(value, extent - size - GAP))
const viewWidth = () => document.documentElement.clientWidth

/** The floating mark (draggable trigger), its hint, and the popover panel it opens. */
export function createPanel() {
  const trigger = $<HTMLButtonElement>('#trigger')
  const panel = $('#pm-panel')
  const hint = $('.pm-hint')

  const mark = createMark($<SVGSVGElement>('#mark', trigger), trigger)

  let drag: { id: number; x: number; y: number; left: number; top: number } | null = null
  let swallowClick = false

  const isOpen = () => panel.matches(':popover-open')

  function placeHint() {
    const anchor = trigger.getBoundingClientRect()
    const onLeft = anchor.left + anchor.width / 2 > viewWidth() / 2
    hint.style.left = (onLeft ? anchor.left - 8 - hint.offsetWidth : anchor.right + 8) + 'px'
    hint.style.top = anchor.top + (anchor.height - hint.offsetHeight) / 2 + 'px'
    hint.dataset.side = onLeft ? 'left' : 'right'
  }

  function showHint(show: boolean) {
    const shown = show && !drag && !isOpen()
    if (shown) placeHint()
    hint.toggleAttribute('data-show', shown)
  }

  /**
   * The panel hangs from its top edge, so whatever it gains or loses happens below the pointer. It docks in the
   * top corner on the mark's side; below the mark when the mark sits high; beside it when there is room for neither.
   */
  function place() {
    placeHint()
    if (!isOpen()) return
    const anchor = trigger.getBoundingClientRect()
    const width = panel.offsetWidth
    const onRight = anchor.left + anchor.width / 2 > viewWidth() / 2
    const above = anchor.top - GAP - EDGE
    const below = innerHeight - anchor.bottom - GAP - EDGE
    let top = EDGE
    let room = above
    let left = onRight ? anchor.right - width : anchor.left
    if (above < ROOM && below >= ROOM) {
      top = anchor.bottom + GAP
      room = below
    } else if (above < ROOM) {
      room = innerHeight - EDGE * 2
      left = onRight ? anchor.left - GAP - width : anchor.right + GAP
    }
    left = withinViewport(left, viewWidth(), width)
    panel.style.left = left + 'px'
    panel.style.top = top + 'px'
    panel.style.maxHeight = room + 'px'
    const originX = clamp(anchor.left + anchor.width / 2 - left, 0, width)
    const originY = clamp(anchor.top + anchor.height / 2 - top, 0, panel.offsetHeight)
    panel.style.transformOrigin = `${Math.round(originX)}px ${Math.round(originY)}px`
  }

  function placeTrigger(x: number, y: number) {
    trigger.style.left = withinViewport(x, viewWidth(), trigger.offsetWidth) + 'px'
    trigger.style.top = withinViewport(y, innerHeight, trigger.offsetHeight) + 'px'
    trigger.style.right = trigger.style.bottom = 'auto'
    place()
  }

  const savePosition = () => writeStored(POSITION, JSON.stringify([trigger.offsetLeft, trigger.offsetTop]))

  function restorePosition() {
    let saved: unknown
    try {
      saved = JSON.parse(readStored(POSITION) ?? 'null')
    } catch {
      return // a corrupt saved position is ignored
    }
    if (Array.isArray(saved) && saved.length === 2 && saved.every(Number.isFinite)) placeTrigger(saved[0], saved[1])
  }

  function close(instant = true) {
    if (!isOpen()) return
    if (instant) panel.setAttribute('data-instant', '')
    panel.hidePopover()
  }

  trigger.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') showHint(true)
  })
  trigger.addEventListener('pointerleave', () => showHint(false))
  trigger.addEventListener('focus', () => {
    if (trigger.matches(':focus-visible')) showHint(true)
  })
  trigger.addEventListener('blur', () => showHint(false))

  trigger.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    swallowClick = false
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: trigger.offsetLeft, top: trigger.offsetTop }
    trigger.setPointerCapture(event.pointerId)
    showHint(false)
  }
  trigger.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y
    if (!swallowClick && Math.hypot(dx, dy) < 4) return
    swallowClick = true
    trigger.setAttribute('data-dragging', '')
    placeTrigger(drag.left + dx, drag.top + dy)
  }
  trigger.onlostpointercapture = () => {
    if (swallowClick) savePosition()
    drag = null
    trigger.removeAttribute('data-dragging')
  }
  trigger.onclick = (event) => {
    if (swallowClick && event.detail > 0) event.preventDefault()
    swallowClick = false
    panel.toggleAttribute('data-instant', event.detail === 0)
  }
  trigger.onkeydown = (event) => {
    const delta = arrowKeys[event.key]
    if (!delta) return
    event.preventDefault()
    placeTrigger(trigger.offsetLeft + delta[0] * 16, trigger.offsetTop + delta[1] * 16)
    savePosition()
  }

  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') {
      showHint(false)
      writeStored(SEEN, '1')
      requestAnimationFrame(() => {
        if (!isOpen()) return
        place()
        panel.setAttribute('data-placed', '')
        mark.setOpen(true, panel.getBoundingClientRect())
      })
      return
    }
    dismiss()
    panel.removeAttribute('data-placed')
    mark.setOpen(false)
  })

  new ResizeObserver(() => {
    if (isOpen()) place()
  }).observe(panel)

  window.addEventListener('resize', () => {
    if (trigger.style.left) placeTrigger(trigger.offsetLeft, trigger.offsetTop)
    else place()
  })

  restorePosition()
  placeHint()

  return {
    isOpen,
    open: () => isOpen() || panel.showPopover(),
    close,
    /** Until the menu has been opened once in this browser, introduce the mark when the page loads. */
    introduce() {
      if (readStored(SEEN) !== null) return
      setTimeout(() => showHint(true), 700)
      setTimeout(() => {
        if (!trigger.matches(':hover, :focus-visible')) showHint(false)
      }, 3600)
    },
  }
}

export type Panel = ReturnType<typeof createPanel>
