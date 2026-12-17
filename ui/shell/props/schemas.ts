import type { Store } from '../state'
import { subscribe } from '../subscription'

/** A file's declared props drive both the editor and automatic samples.
 * Share one stream per shell, even when many variants use the same file. */
export function watchSchemas(store: Store, enabled: () => boolean, changed: () => void) {
  let unsubscribe: (() => void) | undefined
  function stop() {
    unsubscribe?.()
    unsubscribe = undefined
  }
  function sync() {
    const config = store.config
    const url = config.propStream
    if (!url || document.hidden || !enabled()) return stop()
    if (unsubscribe) return
    const endpoint = new URL(url, location.href)
    // Read the latest version on every retry. A poll can deliver a newer
    // schema while the stream is disconnected.
    function request(snapshot = false) {
      const target = new URL(endpoint)
      if (snapshot) target.searchParams.set('show-element-props', 'snapshot')
      if (config.propVersion) target.searchParams.set('version', config.propVersion)
      return target
    }
    function update(data: string, version: string | null) {
      if (store.config !== config || (version && version === config.propVersion)) return
      store.propSchemas = JSON.parse(data)
      config.propSchemas = store.propSchemas
      config.propVersion = version || undefined
      changed()
    }
    unsubscribe = subscribe(() => {
      const events = new EventSource(request())
      events.onmessage = event => update(event.data, event.lastEventId)
      return events
    }, async signal => {
      const response = await fetch(request(true), { signal })
      if (!response.ok || response.status === 204) return
      const data = await response.text()
      if (!signal.aborted) update(data, response.headers.get('X-Element-Props'))
    }, { separateOrigin: endpoint.origin !== location.origin })
  }
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('pagehide', stop)
  window.addEventListener('pageshow', sync)
  sync()
  return {
    sync,
    restart() {
      stop()
      sync()
    },
  }
}
