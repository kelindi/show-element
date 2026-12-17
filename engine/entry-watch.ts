import { existsSync, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { ViteDevServer, WebSocketClient } from 'vite'
import { toPosix } from './project'

// macOS batches the project-wide FSEvents stream. Watch recent preview files
// directly, returning older ones to Vite so browsing can't exhaust file handles.
export function createEntryWatcher({ watcher, httpServer }: ViteDevServer) {
  if (!httpServer || process.platform !== 'darwin' || process.env.CHOKIDAR_USEPOLLING) return () => {}
  const active = new Map<string, () => void>()
  httpServer.once('close', () => {
    for (const close of active.values()) close()
    active.clear()
  })

  return (file: string) => {
    // Chokidar interprets unwatch paths as globs, e.g. for Next's [slug] routes.
    if (/[?*\[\]{}()]/.test(file)) return
    const existing = active.get(file)
    if (existing) {
      active.delete(file)
      active.set(file, existing)
      return
    }

    let native: FSWatcher | undefined
    let timer: NodeJS.Timeout | undefined
    function close() {
      clearTimeout(timer)
      native?.close()
      native = undefined
    }

    function notify(event: 'change' | 'unlink') {
      watcher.emit(event, file)
      watcher.emit('all', event, file)
    }

    function fallback() {
      close()
      active.delete(file)
      watcher.add(file)
      notify(existsSync(file) ? 'change' : 'unlink')
    }

    function listen(): boolean {
      let replaced = false
      try {
        const handle = watch(file, { persistent: false }, event => {
          if (native !== handle) return
          replaced ||= event === 'rename'
          clearTimeout(timer)
          // Coalesce truncate/write pairs. Atomic saves move the path to a new inode.
          timer = setTimeout(() => {
            timer = undefined
            if (replaced) {
              close()
              if (!listen()) return fallback()
            }
            notify('change')
          }, 4)
        })
        native = handle
        handle.on('error', () => { if (native === handle) fallback() })
        return true
      } catch {
        return false
      }
    }

    if (!listen()) return
    watcher.unwatch(file)
    if (active.size >= 16) {
      const [oldest, release] = active.entries().next().value!
      active.delete(oldest)
      release()
      watcher.add(oldest)
    }
    active.set(file, () => {
      const pending = timer !== undefined
      close()
      if (pending && httpServer.listening) notify(existsSync(file) ? 'change' : 'unlink')
    })
  }
}

/** A replace-on-save can change the entry's identity without changing any
 * exports. Only live frames need updates. Use the watcher's path for I/O. */
export function trackEntryIds({ watcher, ws }: ViteDevServer, root: string, fileId: (info: BigIntStats) => string | undefined) {
  const entries = new WeakMap<WebSocketClient, { path: string; id?: string; revision: number }>()
  ws.on('show-element:watch-file', (data, client) => {
    if (typeof data?.path === 'string') entries.set(client, { path: data.path, id: data.id, revision: 0 })
  })
  function saved(file: string) {
    if (!/\.(?:jsx?|tsx)$/.test(file)) return
    const absolute = resolve(file)
    const path = toPosix(relative(root, absolute))
    if (isAbsolute(path) || path.startsWith('.')) return
    let reading: Promise<BigIntStats | null> | undefined
    for (const client of ws.clients) {
      const entry = entries.get(client)
      if (!entry || entry.path !== path) continue
      const revision = ++entry.revision
      reading ??= lstat(absolute, { bigint: true }).catch(() => null)
      void reading.then(info => {
        if (!info || revision !== entry.revision || entries.get(client) !== entry) return
        const id = fileId(info)
        if (entry.id === id || client.socket.readyState !== 1) return
        entry.id = id
        client.send('show-element:file-id', { path, id })
      })
    }
  }
  watcher.on('change', saved)
  watcher.on('add', saved)
}
