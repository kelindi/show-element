import { instantly, typingIn } from './dom'
import { dismiss } from './kit'
import type { Panel } from './panel'
import type { StageControls } from './stage'
import type { Store } from './state'

/** Escape closes what is open, innermost first: a menu or the colour field, then the panel. */
export function escape(panel: Panel) {
  if (dismiss(true)) return true
  if (!panel.isOpen()) return false
  panel.close(true)
  return true
}

/** Escape closes; D cycles the theme, G toggles the grid and R remounts, outside text fields. All land at once. */
export function setupShortcuts(store: Store, panel: Panel, stage: StageControls) {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      instantly()
      if (escape(panel)) event.preventDefault()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || typingIn(event.target)) return
    const keys: Record<string, (() => unknown) | undefined> = { d: stage.cycleTheme, g: stage.toggleGrid, r: store.remount }
    const run = keys[event.key.toLowerCase()]
    if (!run) return
    event.preventDefault()
    instantly()
    run()
  })
}
