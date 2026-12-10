import { $, isKeyed } from '../dom'

/**
 * A local lens, not saved on the session: the preview's width (0 = full), set from the Width
 * control or by dragging the frame's right edge. `changed` runs after every change.
 */
export function createViewport(changed: () => void) {
  const shell = $('#viewport-shell')
  const frame = $('#viewport-frame')
  const handle = $('#viewport-handle')
  const badge = $('#viewport-badge')
  let width = 0
  let tween = 0
  let resize: { id: number; startX: number; startWidth: number } | null = null

  function apply() {
    const constrained = width > 0
    shell.toggleAttribute('data-constrained', constrained)
    handle.hidden = !constrained
    badge.hidden = !constrained
    if (constrained) {
      frame.style.setProperty('--vp-width', width + 'px')
      badge.textContent = width + 'px'
    } else {
      frame.style.removeProperty('--vp-width')
    }
    changed()
  }

  /** With `eased`, the frame resizes in view (a preset was picked); a drag follows the pointer exactly. */
  function setWidth(next: number, eased = false) {
    width = next > 0 ? Math.max(240, Math.min(Math.round(next), 2400)) : 0
    if (eased && !isKeyed()) {
      frame.setAttribute('data-tween', '')
      clearTimeout(tween)
      tween = window.setTimeout(() => frame.removeAttribute('data-tween'), 320)
    }
    apply()
  }

  handle.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    resize = { id: event.pointerId, startX: event.clientX, startWidth: frame.getBoundingClientRect().width }
    document.body.setAttribute('data-resizing', '')
    handle.setPointerCapture(event.pointerId)
  }
  handle.onpointermove = (event) => {
    if (resize?.id !== event.pointerId) return
    // The frame is centered, so dragging the right edge by dx changes its width by 2 * dx.
    setWidth(resize.startWidth + (event.clientX - resize.startX) * 2)
  }
  handle.onlostpointercapture = () => {
    resize = null
    document.body.removeAttribute('data-resizing')
  }

  return {
    get width() {
      return width
    },
    setWidth,
    apply,
  }
}
