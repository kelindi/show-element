import { watch, watchFile, unwatchFile, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'

/** These files can live outside Vite's root. Listen directly for fast edits,
 * but retain polling for missed events, unavailable watchers and deleted files. */
export function watchFixture(path: string, refresh: () => void) {
  let native: FSWatcher | undefined
  let timer: NodeJS.Timeout | undefined
  let previous: string | undefined
  let inode = ''
  let generation = 0
  let stopped = false

  function listen() {
    native?.close()
    native = undefined
    try {
      const handle = watch(path, { persistent: false }, event => {
        if (native !== handle) return
        if (event === 'rename') {
          handle.close()
          native = undefined
        }
        schedule()
      })
      handle.on('error', () => {
        if (native !== handle) return
        handle.close()
        native = undefined
        schedule()
      })
      native = handle
    } catch { /* Poll until the file can be watched again. */ }
  }

  async function check(polled: boolean) {
    const id = ++generation
    const info = await stat(path, { bigint: true }).catch(() => undefined)
    if (stopped || generation !== id) return
    const identity = info ? info.dev + ':' + info.ino : ''
    if (info && (!native || identity !== inode)) listen()
    inode = identity
    // Skip the poll echo of a native save. Always trust native events,
    // even on volumes with coarse timestamps and no change in size.
    const stamp = info ? [identity, info.mtimeNs, info.ctimeNs, info.size].join(':') : ''
    if (polled && stamp === previous) return
    previous = stamp
    refresh()
  }
  function schedule() {
    // Coalesce the truncate/write pair without adding a frame of latency.
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void check(false)
    }, 4)
    timer.unref()
  }
  const poll = () => { if (!timer) void check(true) }
  watchFile(path, { persistent: false, interval: 250 }, poll)
  void check(false)
  return () => {
    stopped = true
    clearTimeout(timer)
    native?.close()
    native = undefined
    unwatchFile(path, poll)
  }
}
