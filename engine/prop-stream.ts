import { startStream } from './stream'
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { basename, dirname } from 'node:path'
import { createPropReader, type PropSchemas } from './props'

// The reader returns the same schema object for unchanged dependencies.
// Reuse its wire representation across tabs, reconnects and fallback polls.
const snapshots = new WeakMap<PropSchemas, { data: string; version: string }>()
export function propSnapshot(schemas: PropSchemas) {
  let cached = snapshots.get(schemas)
  if (!cached) {
    const data = JSON.stringify(schemas)
    cached = { data, version: createHash('sha256').update(data).digest('base64url') }
    snapshots.set(schemas, cached)
  }
  return cached
}

export async function serveProps(res: ServerResponse, file: string, params: URLSearchParams, read: ReturnType<typeof createPropReader>) {
  const version = params.get('version')
  if (params.get('show-element-props') !== 'snapshot') return streamProps(res, file, read, version)
  res.setHeader('Cache-Control', 'no-store')
  const source = await readFile(file, 'utf8').catch(() => null)
  if (source === null) {
    res.writeHead(404)
    return res.end()
  }
  const snapshot = propSnapshot(await read(file, source))
  if (version === snapshot.version) {
    res.writeHead(204)
    return res.end()
  }
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'X-Element-Props': snapshot.version,
    'Access-Control-Expose-Headers': 'X-Element-Props',
  })
  res.end(snapshot.data)
}

/** Open Props panels and auto-filled previews subscribe. Watch directories so atomic replacements
 * and newly created type declarations work even when Vite erases the import. */
function streamProps(res: ServerResponse, file: string, read: ReturnType<typeof createPropReader>, version: string | null) {
  startStream(res)
  const watchers = new Map<string, { handle: FSWatcher; names: Set<string> }>()
  let timer: NodeJS.Timeout | undefined
  let revision = 0
  let sent = version
  let first = true

  function schedule() {
    if (res.destroyed || res.writableNeedDrain) return
    clearTimeout(timer)
    const next = ++revision
    // Coalesce the rename/write pair without waiting several display frames.
    timer = setTimeout(() => void refresh(next), 12)
  }

  function observe(paths: string[]) {
    for (const entry of watchers.values()) entry.names.clear()
    for (let path of paths) {
      // A missing directory may itself be added on the next save.
      while (dirname(path) !== path) {
        const dir = dirname(path)
        let entry = watchers.get(dir)
        if (!entry) {
          const names = new Set<string>()
          try {
            const handle = watch(dir, { persistent: false }, (_, name) => {
              if (!name || names.has(name)) schedule()
            })
            handle.on('error', () => {
              handle.close()
              watchers.delete(dir)
              if (!res.destroyed) schedule()
            })
            watchers.set(dir, entry = { handle, names })
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break
            path = dir
            continue
          }
        }
        entry.names.add(basename(path))
        break
      }
    }
    for (const [dir, entry] of watchers) {
      if (entry.names.size) continue
      entry.handle.close()
      watchers.delete(dir)
    }
  }

  async function refresh(expected: number) {
    const source = await readFile(file, 'utf8').catch(() => null)
    if (source === null || expected !== revision) return
    const schemas = await read(file, source, paths => {
      if (expected === revision) observe(paths)
    })
    if (expected !== revision || res.destroyed) return
    const next = propSnapshot(schemas)
    const initial = first
    first = false
    if (sent === next.version) {
      if (initial) res.write('event: ready\ndata: {}\n\n')
      return
    }
    sent = next.version
    if (!res.write('id: ' + sent + '\ndata: ' + next.data + '\n\n')) res.once('drain', schedule)
  }

  res.once('close', () => {
    revision++
    clearTimeout(timer)
    for (const { handle } of watchers.values()) handle.close()
    watchers.clear()
  })
  observe([file])
  void refresh(revision)
}
