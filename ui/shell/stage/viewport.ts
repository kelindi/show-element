import { $, isKeyed } from '../dom'

/**
 * A local lens, not saved on the session: the preview's width (0 = full), set from the Width
 * control or by dragging the frame's right edge. `changed` runs after every change.
 */
export function createViewport(changed: () => void) {
  const shell = $('#viewport-shell')
  const frame = $('#viewport-frame')
  const content = $('#viewport-content')
  const handle = $('#viewport-handle')
  const badge = $('#viewport-badge')
  let width = 0
  let available = 0
  let tween = 0
  let resize: { id: number; startX: number; startWidth: number } | null = null

  // Keep the iframe's CSS viewport at the selected breakpoint. Only its presentation
  // shrinks, uniformly, when the pane is narrower. The handle and badge stay full size.
  function fit() {
    const scale = width && available > 0 ? Math.min(1, available / width) : 1
    content.style.width = scale < 1 ? width + 'px' : ''
    content.style.height = scale < 1 ? 100 / scale + '%' : ''
    content.style.transform = scale < 1 ? 'scale(' + scale + ')' : ''
    if (width) badge.textContent = width + 'px' + (scale < 1 ? ' · ' + Math.round(scale * 100) + '%' : '')
  }
  new ResizeObserver(([entry]) => {
    available = entry.contentRect.width
    fit()
  }).observe(frame)

  function apply() {
    const constrained = width > 0
    shell.toggleAttribute('data-constrained', constrained)
    handle.hidden = !constrained
    badge.hidden = !constrained
    if (constrained) {
      frame.style.setProperty('--vp-width', width + 'px')
    } else {
      frame.style.removeProperty('--vp-width')
    }
    fit()
    changed()
  }

  /** With `eased`, the frame resizes in view (a preset was picked); a drag follows the pointer exactly. */
  function setWidth(next: number, eased = false) {
    const target = next > 0 ? Math.max(240, Math.min(Math.round(next), 2400)) : 0
    if (target === width) return
    width = target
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
    clearTimeout(tween)
    frame.removeAttribute('data-tween')
    resize = { id: event.pointerId, startX: event.clientX, startWidth: width }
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
