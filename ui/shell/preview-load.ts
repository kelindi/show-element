import { h } from './dom'

/** A document may fail before its renderer can post a diagnostic. */
export function createLoadNotice(parent: HTMLElement, retry: () => void, id = '') {
  const message = h('span', { role: 'status' })
  const button = h('button', { type: 'button', onclick: retry }, 'Retry preview')
  const notice = h('div', { id, className: 'preview-load', hidden: true }, message, button)
  notice.onpointerdown = event => event.stopPropagation()
  parent.append(notice)
  let target: HTMLIFrameElement | undefined
  let slow: number | undefined

  function clear() {
    if (!target) return
    clearTimeout(slow)
    target.onload = null
    target = undefined
    notice.hidden = true
  }

  function show(text: string) {
    clearTimeout(slow)
    message.textContent = text
    notice.hidden = false
  }

  function watch(frame: HTMLIFrameElement) {
    clear()
    target = frame
    slow = window.setTimeout(() => show('Preview is still loading.'), 8000)
    frame.onload = () => {
      const doc = frame.contentDocument
      if (doc?.URL === 'about:blank') return
      if (!doc?.documentElement.hasAttribute('data-element-preview')) show('Could not load the preview.')
    }
  }

  return { watch, clear, get visible() { return !notice.hidden } }
}
