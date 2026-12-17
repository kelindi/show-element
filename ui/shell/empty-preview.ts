import { h } from './dom'

// Remove the common template-literal margin while preserving CSS nesting.
function dedent(css: string) {
  const lines = css.split('\n')
  let margin = Infinity
  for (const line of lines) {
    const start = line.search(/\S/)
    if (start >= 0) margin = Math.min(margin, start)
  }
  return lines.map(line => line.slice(margin).trimEnd()).join('\n').trim()
}

// Only explain unambiguous cases. Don't measure layout or guess whether a
// custom element, a portal, or something painted by CSS is visible.
function describe(doc: Document) {
  const root = doc.getElementById('root')
  if (!root || !doc.body) return
  for (const parent of [root, doc.body]) {
    for (const child of parent.childNodes) {
      if (child === root || child.nodeType === Node.COMMENT_NODE) continue
      if (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) continue
      if (!['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'META', 'TITLE'].includes(child.nodeName)) return
    }
  }
  if (root.querySelector('template[data-element-script]')) {
    return { title: 'Script only', note: 'Element skips external scripts in previews.' }
  }
  const styles = root.querySelectorAll('style')
  if (styles.length) return {
    title: 'Styles only', note: 'This component adds CSS to the page.',
    css: Array.from(styles, style => dedent(style.textContent ?? '')).join('\n\n'),
  }
  if (doc.head.querySelectorAll('title').length > 1) {
    return { title: 'Page title', note: doc.title }
  }
  return { title: 'No visible content', note: 'This component may need different props or a different sign-in state.' }
}

/** Keep shell guidance outside the preview so it can't count as component output. */
export function createEmptyPreview(parent: HTMLElement, editProps?: () => void) {
  let pending: number | undefined
  let observer: MutationObserver | undefined
  let card: HTMLElement | undefined
  function clear() {
    clearTimeout(pending)
    observer?.disconnect()
    observer = undefined
    card?.remove()
    card = undefined
  }
  function check(frame: HTMLIFrameElement, revision: number) {
    clear()
    // Give effects, lazy children and portals a chance to mount.
    pending = window.setTimeout(() => {
      const doc = frame.contentDocument
      if (!doc || frame.inert || doc.documentElement.dataset.showElementRendered !== String(revision)) return
      let info = describe(doc)
      if (!info) return
      const title = h('strong', {}, info.title)
      const note = h('span', {}, info.note)
      card = h('div', { className: 'preview-empty' }, h('div', { role: 'status' }, title, note))
      card.style.colorScheme = frame.style.colorScheme
      if (editProps) {
        if (info.css) card.append(h('details', {}, h('summary', {}, 'View CSS'), h('pre', {}, info.css)))
        card.append(h('button', { type: 'button', onclick: editProps }, 'Edit props'),
          h('button', { type: 'button', onclick: clear }, 'Dismiss'))
      }
      parent.append(card)
      // A state update can produce output without a new shell revision.
      observer = new MutationObserver(() => {
        const next = frame.contentDocument === doc && describe(doc)
        if (!next) return clear()
        if (info?.title !== next.title || !!info.css !== !!next.css) return check(frame, revision)
        if (info.note !== next.note) note.textContent = next.note
        if (editProps && info.css !== next.css && next.css) card!.querySelector('pre')!.textContent = next.css
        info = next
      })
      const options = { childList: true, subtree: true, characterData: true }
      observer.observe(doc.body, options)
      observer.observe(doc.head, options)
    }, 600)
  }
  return { check, clear }
}
