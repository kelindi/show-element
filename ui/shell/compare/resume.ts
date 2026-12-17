import { readStored, writeStored } from '../storage'
import type { ShellState } from '../state'
import type { Device } from './canvas'

interface ComparisonView {
  trying: string | null
  device: Device
  state: string | null
  draft?: { go: string | null; comment: string }
}

// Save on departure, off the path of typing and switching. Only this tab and
// server session can resume the draft. A new round must never inherit a pick.
export function comparisonResume(apiUrl: string | undefined, snapshot: () => ComparisonView) {
  const key = apiUrl && 'element:compare:' + apiUrl.split('/').pop()
  const tab = () => sessionStorage
  let round: number | undefined
  function save() {
    if (key && round !== undefined) writeStored(key, JSON.stringify({ round, ...snapshot() }), tab)
  }
  window.addEventListener('pagehide', save)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) save()
  })

  return (state: ShellState): ComparisonView | undefined => {
    if (!key || state.revision < 0) return
    const first = round === undefined
    if (round === state.round && !state.choice) return
    round = state.round
    const saved = first && readStored(key, tab)
    writeStored(key, null, tab)
    if (!saved) return
    try {
      const view = JSON.parse(saved)
      if (view?.round !== round) return
      const valid = (id: unknown) => typeof id === 'string' && state.variants?.some(v => v.id === id)
      const draft = view.draft
      return {
        trying: valid(view.trying) ? view.trying : null,
        device: view.device === 'phone' || view.device === 'tablet' ? view.device : 'desktop',
        state: typeof view.state === 'string' ? view.state : null,
        draft: !state.choice && typeof draft?.comment === 'string'
          ? { go: valid(draft.go) ? draft.go : null, comment: draft.comment }
          : undefined,
      }
    } catch {
      return
    }
  }
}
