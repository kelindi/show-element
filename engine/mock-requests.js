// Installed only inside frames with --mocks. Never put the selection in
// cookies or server state: other previews on the same origin may use another role.
async function installMockRequests(initial, apiUrl) {
  guardMockThumbnails()
  // The shell knows the effective mode, including pending edits and the tab's
  // remembered selection. Wait only if its first session snapshot is still due.
  const frame = window.frameElement
  const shared = frame?.ownerDocument.documentElement.dataset.elementRoutes
  let routes
  if (shared !== undefined) {
    routes = JSON.parse(shared)
  } else {
    // A direct frame URL has no shell subscription.
    const response = await fetch('/__show_element__/mock-routes', { signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw new Error('Could not load mock routes (' + response.status + ').')
    routes = await response.json()
  }
  // Keep the role selection while editing out the last byAuth route. Plain
  // mocks need neither network interception nor a reload on role switches.
  if (!routes.length) return () => true
  if (frame?.dataset.elementAuth === '') {
    await new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!frame.dataset.elementAuth) return
        observer.disconnect()
        resolve()
      })
      observer.observe(frame, { attributes: true, attributeFilter: ['data-element-auth'] })
    })
  }
  let mode = frame?.dataset.elementAuth
  if (!mode && apiUrl) {
    // The component URL can also be opened directly without the shell.
    const response = await fetch(apiUrl, { signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new Error('Could not read preview auth state (' + response.status + ').')
    mode = (await response.json()).stage.auth ?? 'auto'
  }
  const keys = new Set(routes)
  const selection = encodeURIComponent(mode ?? initial?.stage.auth ?? 'auto')
  document.documentElement.dataset.elementAuth = decodeURIComponent(selection)
  let navigatingTo
  function matches(method, input) {
    const url = new URL(input, document.baseURI)
    method = method.toUpperCase()
    return url.origin === location.origin && keys.has((method === 'HEAD' ? 'GET' : method) + ' ' + url.pathname)
  }

  const original = window.fetch
  window.fetch = async function (input, init) {
    const request = input instanceof Request ? input : null
    if (!matches(init?.method ?? request?.method ?? 'GET', request?.url ?? input)) {
      return original(input, init)
    }
    const headers = new Headers(init?.headers ?? request?.headers)
    headers.set('X-Element-Auth', selection)
    return original(input, { ...init, headers })
  }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    open.call(this, method, url, ...args)
    if (matches(method, url)) this.setRequestHeader('X-Element-Auth', selection)
  }

  function sync(mode = 'auto') {
    const next = encodeURIComponent(mode)
    // The parent updates the attribute synchronously. Queued render messages
    // from an earlier selection must not restart an obsolete navigation.
    if (frame?.dataset.elementAuth && mode !== frame.dataset.elementAuth) return false
    if (navigatingTo === next) return false
    if (navigatingTo !== undefined || selection !== next) {
      // A stalled navigation leaves this document alive. Supersede it even
      // when switching back to the original role, keeping the frame hidden.
      navigatingTo = next
      // A React remount cannot clear module-level caches or in-flight queries.
      // The parent will deliver the latest selection when the frame is ready.
      location.reload()
      return false
    }
    return true
  }

  // A top-level await in a project module can stall before mountPreview
  // starts listening for render messages. Allow a switch to interrupt it.
  if (frame?.hasAttribute('data-element-auth')) {
    const observer = new MutationObserver(() => sync(frame.dataset.elementAuth))
    observer.observe(frame, { attributes: true, attributeFilter: ['data-element-auth'] })
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true })
  }
  return sync
}

// Some thumbnail players seek on canplay, which can fire again after every
// seek, even to the same instant. Break that feedback loop only on confirmed
// fixture media. Do not change currentTime, playback or the player's handlers.
function guardMockThumbnails() {
  const seeks = new WeakMap()
  window.addEventListener('seeked', event => {
    const media = event.target
    if (!event.isTrusted || !(media instanceof HTMLMediaElement)) return
    if (!media.paused || !media.muted) return seeks.delete(media)
    const previous = seeks.get(media)
    const now = performance.now()
    if (previous && previous.src === media.currentSrc && previous.time === media.currentTime && now - previous.start < 250) {
      previous.count++
    } else {
      seeks.set(media, { src: media.currentSrc, time: media.currentTime, start: now, count: 1 })
    }
  }, true)
  window.addEventListener('canplay', event => {
    const media = event.target
    const burst = seeks.get(media)
    if (!event.isTrusted || !burst || burst.count < 12 || !media.paused || !media.muted ||
        media.currentSrc !== burst.src || media.currentTime !== burst.time || performance.now() - burst.start >= 250) return
    seeks.delete(media)
    const load = performance.getEntriesByName(burst.src, 'resource').at(-1)
    if (!load?.serverTiming?.some(metric => metric.name === 'element-mock-media') ||
        new URL(burst.src).origin !== location.origin) return
    event.stopImmediatePropagation()
    console.warn('Element stopped a repeated canplay seek loop on muted mock media at ' + burst.time + 's.')
  }, true)
}
