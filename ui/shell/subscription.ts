import { heartbeatInterval } from '../../engine/stream'

// An open socket can silently stop delivering events after sleep or a proxy
// restart. Give it two missed heartbeats before replacing it.
export const idleTimeout = heartbeatInterval * 3

// Chromium allows six concurrent HTTP/1 connections to the dev server. Share
// three stream slots across tabs, leaving room for navigation and module loads.
// Overflow panels use short requests until a slot becomes available.
export function subscribe(
  open: () => EventSource,
  snapshot: (signal: AbortSignal) => Promise<void>,
  options: { separateOrigin?: boolean; needsInitialData?: () => boolean } = {},
) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let retryAt = 0
  let backoff = 1000

  // Some proxies accept the connection but buffer the body. Wait for a real
  // event, not just headers. Release the lock before fetching a snapshot.
  function connect() {
    return new Promise<void>(resolve => {
      if (signal.aborted) return resolve()
      const source = open()
      let deadline = window.setTimeout(stop, 1500)
      // After headers arrive, a buffered stream can leave a new sidebar
      // blank. Fall back early only while it has no content to display.
      let firstData: number | undefined
      function opened() {
        if (options.needsInitialData?.()) firstData = window.setTimeout(stop, 200)
      }
      function clearInitialWait() {
        source.removeEventListener('open', opened)
        clearTimeout(firstData)
      }
      source.addEventListener('open', opened, { once: true })
      function ready() {
        clearInitialWait()
        clearTimeout(deadline)
        deadline = window.setTimeout(stop, idleTimeout)
        backoff = 1000
      }
      function stop() {
        clearInitialWait()
        clearTimeout(deadline)
        signal.removeEventListener('abort', stop)
        source.removeEventListener('message', ready)
        source.removeEventListener('ready', ready)
        source.removeEventListener('heartbeat', ready)
        source.onmessage = null
        source.onerror = null
        source.close()
        resolve()
      }
      source.addEventListener('message', ready)
      source.addEventListener('ready', ready)
      source.addEventListener('heartbeat', ready)
      source.onerror = stop
      signal.addEventListener('abort', stop, { once: true })
    })
  }

  async function acquire() {
    if (options.separateOrigin) {
      await connect()
      return true
    }
    if (!navigator.locks) return false
    for (let i = 0; i < 3 && !signal.aborted; i++) {
      const acquired = await navigator.locks.request('element:stream:' + i, { ifAvailable: true }, async lock => {
        if (!lock) return false
        await connect()
        return true
      })
      if (acquired) return true
    }
    return false
  }

  async function attempt() {
    if (performance.now() >= retryAt && await acquire().catch(() => true)) {
      retryAt = performance.now() + backoff
      backoff = Math.min(backoff * 2, 15000)
    }
    if (signal.aborted) return
    await snapshot(AbortSignal.any([signal, AbortSignal.timeout(10000)])).catch(() => {}) // Retry after an interrupted save.
    if (!signal.aborted) timer = window.setTimeout(attempt, 1000)
  }
  void attempt()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
