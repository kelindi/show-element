import type { ShellConfig } from '../../engine/shell'
import { $ } from './dom'

/** A removed file can leave its last successful render mounted. */
export function trackMovedFile(nav: HTMLElement, open: (path: string) => void) {
  const notice = $('.files-missing', nav)
  const label = $('span', notice)
  const button = $<HTMLButtonElement>('button', notice)
  let timer: number | undefined
  let check: AbortController | undefined

  function reset() {
    clearTimeout(timer)
    check?.abort()
    check = undefined
    notice.hidden = button.hidden = true
    button.onclick = null
  }

  async function locate(config: ShellConfig, signal: AbortSignal) {
    const url = new URL(config.tree!.url, location.href)
    url.searchParams.set('path', config.path)
    url.searchParams.set('show-element-file', config.tree!.fileId ?? '')
    const response = await fetch(url, { signal })
    if (response.status !== 200) return
    const { moved } = await response.json()
    if (signal.aborted) return
    notice.hidden = false
    label.textContent = config.file + ' was moved or removed.'
    if (moved && config.tree?.fileId) {
      label.textContent = 'Moved to ' + moved
      button.hidden = false
      button.onclick = () => open(moved)
    }
  }

  return {
    reset,
    update(config: ShellConfig, wasPresent: boolean, present: boolean) {
      const missing = !present && (wasPresent || !!check)
      reset()
      if (!missing) return
      // Ignore transient gaps from an editor's replace-on-save sequence.
      check = new AbortController()
      const signal = check.signal
      timer = window.setTimeout(() => {
        void locate(config, AbortSignal.any([signal, AbortSignal.timeout(5000)])).catch(() => {})
      }, 200)
    },
  }
}
