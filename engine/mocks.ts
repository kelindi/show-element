import { startStream } from './stream'
import { isAuthMode } from './stage'
import { openAsBlob } from 'node:fs'
import { watchFixture } from './fixture-watch'
import { readFile, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const media: Record<string, string> = {
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
}

type Reply = { json: Buffer; status: number } | { open: () => Promise<{ blob: Blob; type: string }> }
export type Mocks = {
  (req: IncomingMessage, res: ServerResponse): boolean
  watch(): () => void
}

// Media elements seek with inclusive byte ranges, including open-ended and suffix ranges.
function sendMedia(req: IncomingMessage, res: ServerResponse, blob: Blob, type: string) {
  res.setHeader('Accept-Ranges', 'bytes')
  // Identify completed fixture loads through Resource Timing without a second request.
  res.setHeader('Server-Timing', 'element-mock-media')
  const range = req.method === 'GET' && req.headers.range?.match(/^bytes=(\d*)-(\d*)$/i)
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, blob.size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(blob.size - 1, Number(range[2])) : blob.size - 1
    if (start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + blob.size })
      return res.end()
    }
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${blob.size}`)
    blob = blob.slice(start, end + 1)
  }
  res.setHeader('Content-Type', type)
  res.setHeader('Content-Length', blob.size)
  if (req.method === 'HEAD') return res.end()
  // A seek cancels the previous response. Stop reading that slice immediately.
  void pipeline(Readable.from(blob.stream()), res).catch(() => res.destroy())
}

// Only the manifest supplies file paths. Pin its location across editor saves.
export async function loadMocks(file: string): Promise<Mocks> {
  const path = await realpath(file)
  let current = await snapshot(path)
  const subscribers = new Set<ServerResponse>()
  let revision = 0
  async function refresh() {
    const id = ++revision
    try {
      const next = await snapshot(path)
      if (id !== revision) return
      const changed = next.keys !== current.keys
      current = next
      if (changed) for (const client of subscribers) client.write('data: ' + current.keys + '\n\n')
    } catch (error) {
      if (id === revision) console.warn('--mocks keeping previous responses:', (error as Error).message)
    }
  }
  function watch() {
    const stop = watchFixture(path, refresh)
    return () => {
      stop()
      revision++
      for (const client of subscribers) client.end()
      subscribers.clear()
    }
  }
  function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.method === 'GET' && req.url === '/__show_element__/mock-routes') {
      if (!localRequest(req, res)) return true
      res.setHeader('Cache-Control', 'no-store')
      if (req.headers.accept === 'text/event-stream') {
        startStream(res)
        subscribers.add(res)
        res.once('close', () => subscribers.delete(res))
        res.write('data: ' + current.keys + '\n\n')
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(current.keys)
      }
      return true
    }
    if (current.serve(req, res)) return true
    // A frame can still have the previous route list while a save propagates.
    // Never forward its private mock header to the underlying application.
    delete req.headers['x-element-auth']
    return false
  }
  return Object.assign(handle, { watch })
}

function localRequest(req: IncomingMessage, res: ServerResponse) {
  req.resume()
  if (/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '') &&
      req.headers['sec-fetch-site'] !== 'cross-site') return true
  res.writeHead(403)
  res.end()
  return false
}

async function snapshot(file: string) {
  if (await realpath(file) !== file) throw new Error('The manifest path changed.')
  const root = dirname(file)
  const input = JSON.parse(await readFile(file, 'utf8'))
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object of mock routes.')
  async function response(key: string, reply: unknown): Promise<Reply> {
    if (!reply || typeof reply !== 'object') throw new Error(key + ' needs a json or file response.')
    if ('json' in reply && Object.keys(reply).every(k => k === 'json' || k === 'status')) {
      const status = 'status' in reply ? reply.status : 200
      if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599 || [204, 205, 304].includes(status)) {
        throw new Error('Invalid JSON response status for ' + key)
      }
      return { json: Buffer.from(JSON.stringify(reply.json)), status }
    } else if ('file' in reply && typeof reply.file === 'string' && Object.keys(reply).length === 1 && key.startsWith('GET ')) {
      const source = resolve(root, reply.file)
      // A file-backed Blob becomes unreadable after edits. Revalidate on each new seek.
      async function open() {
        const path = await realpath(source)
        const rel = relative(root, path)
        const type = media[extname(path).toLowerCase()]
        if (!type || isAbsolute(rel) || rel.startsWith('..' + sep) || !(await stat(path)).isFile()) {
          throw new Error(key + ' needs a media file inside the mocks directory.')
        }
        return { blob: await openAsBlob(path), type }
      }
      await open()
      return { open }
    } else throw new Error(key + ' needs { "json": ... } or a GET with { "file": "clip.webm" }.')
  }

  const routes = new Map<string, { fallback: Reply; variants?: Map<string, Reply> }>()
  const authRoutes: string[] = []
  for (const [key, reply] of Object.entries(input)) {
    if (!/^(GET|POST|PUT|PATCH|DELETE) \/(?!\/)[^?#\s]+$/.test(key)) throw new Error('Expected a route like "GET /api/user", got ' + key)
    if (reply && typeof reply === 'object' && 'byAuth' in reply) {
      const modes = reply.byAuth
      if (Object.keys(reply).length !== 1 || !modes || typeof modes !== 'object' || !Object.hasOwn(modes, 'default')) {
        throw new Error(key + ' needs a default response inside byAuth.')
      }
      const variants = new Map<string, Reply>()
      for (const [mode, value] of Object.entries(modes)) {
        if (mode !== 'default' && !isAuthMode(mode)) throw new Error(key + ' has an invalid auth mode: ' + mode)
        variants.set(encodeURIComponent(mode), await response(key, value))
      }
      routes.set(key, { fallback: variants.get('default')!, variants })
      authRoutes.push(key)
    } else {
      routes.set(key, { fallback: await response(key, reply) })
    }
  }
  function serve(req: IncomingMessage, res: ServerResponse) {
    const method = req.method === 'HEAD' ? 'GET' : req.method
    const route = routes.get(method + ' ' + req.url?.split('?')[0])
    if (!route) return false
    const mode = req.headers['x-element-auth']
    const reply = (typeof mode === 'string' && route.variants?.get(mode)) || route.fallback
    if (!localRequest(req, res)) return true
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Element-Mock', '1')
    if ('json' in reply) {
      res.writeHead(reply.status, { 'Content-Type': 'application/json', 'Content-Length': reply.json.length })
      res.end(req.method === 'HEAD' ? undefined : reply.json)
    } else {
      void reply.open().then(({ blob, type }) => {
        if (!res.destroyed) sendMedia(req, res, blob, type)
      }).catch(() => {
        if (res.headersSent) return res.destroy()
        res.writeHead(503)
        res.end()
      })
    }
    return true
  }
  return { serve, keys: JSON.stringify(authRoutes.sort()) }
}
