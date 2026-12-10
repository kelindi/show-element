import { $, still } from './dom'
import { pick } from './kit'
import type { Store } from './state'

/**
 * The panel header: the file name, or a switcher when the file has several component exports, a link to
 * the component tree where the server has one, and Remount.
 */
export function createHeader(store: Store) {
  const fileLabel = $('.pm-file')
  const remount = $('.pm-q-remount')
  const all = $<HTMLAnchorElement>('.pm-all')
  const { file, tree } = store.config
  if (tree) all.href = tree
  all.hidden = !tree
  const exports = pick(
    'Component export',
    () => store.exports.names.map((name) => ({ value: name, label: name })),
    // Until an export is chosen, the switcher shows the file.
    () => store.exports.active ?? file,
    (name) => store.patch({ export: name }),
    'pm-pick-head',
  )

  fileLabel.textContent = fileLabel.title = exports.element.title = file
  fileLabel.after(exports.element)

  remount.onclick = (event) => {
    store.remount()
    if (event.detail > 0 && !still.matches) {
      $('svg', remount).animate([{ transform: 'rotate(-160deg)' }, { transform: 'none' }], {
        duration: 220,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      })
    }
  }

  return {
    /** Shows the switcher when there are several exports, on the active one. */
    sync() {
      const multiple = store.exports.names.length > 1
      fileLabel.hidden = multiple
      exports.element.hidden = !multiple
      exports.sync()
    },
  }
}
