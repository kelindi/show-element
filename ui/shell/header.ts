import { $, still } from './dom'
import { pick } from './kit'
import type { Store } from './state'

/**
 * The panel header: the file name, or a switcher when the file has several component exports, and Remount.
 * (Its Components button belongs to ui/shell/files.ts.)
 */
export function createHeader(store: Store, selectExport: (name: string) => void) {
  const fileLabel = $('.pm-file')
  const remount = $('.pm-q-remount')
  const exports = pick(
    'Component export',
    () => store.exports.names.map((name) => ({ value: name, label: name })),
    // Until an export is chosen, the switcher shows the file.
    () => store.exports.active ?? store.config.file,
    selectExport,
    'pm-pick-head',
  )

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
      const { file } = store.config
      if (fileLabel.title !== file) fileLabel.textContent = fileLabel.title = exports.element.title = file
      const multiple = store.exports.names.length > 1
      fileLabel.hidden = multiple
      exports.element.hidden = !multiple
      exports.sync()
    },
  }
}
