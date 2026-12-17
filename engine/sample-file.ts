import type { ImportSamples } from './import-samples'
import { createHash } from 'node:crypto'
import { watchFixture } from './fixture-watch'
import { readFile, realpath } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { startStream } from './stream'
import { parseStage, type AuthMode, type Layout } from './stage'

type Samples = Record<string, unknown>
type Snapshot = ((path: string) => Samples) & {
  autoFill: Set<string>
  imports: ImportSamples
  embeds: Map<string, { file: string; name: string }>
  auth: Map<string, AuthMode>
  layouts: Map<string, Layout>
  presets: Map<string, Record<string, Samples>>
}

function record(value: unknown, where: string): Samples {
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(where + ' must be a JSON object')
  }
  return value as Samples
}

export type ProjectSamples = Snapshot & {
  watch(): () => void
  view(path: string): { samples: Samples; presets?: Record<string, Samples>; sampleVersion: string; fileAuth?: boolean; sampleAuth?: AuthMode }
  serve(path: string, res: ServerResponse, params: URLSearchParams): void
}

/** One validated snapshot per server. Only send the current file's samples
 * to each open shell. Single-file sessions own their stage independently. */
export async function loadSamples(file: string, directory?: { auth?: AuthMode }): Promise<ProjectSamples> {
  const path = await realpath(file)
  const initial = parse(await readFile(path, 'utf8'), !!directory)
  let current = initial
  let revision = 0
  const clients = new Set<() => void>()
  async function refresh() {
    const id = ++revision
    try {
      if (await realpath(path) !== path) throw new Error('The sample file path changed.')
      const next = parse(await readFile(path, 'utf8'), !!directory)
      if (id !== revision) return
      if (next.setup !== initial.setup) {
        console.warn('--samples restart to apply changes to imports, embeds, ' + (directory ? '' : 'auth, ') + 'layouts or autoFill.')
      }
      current = next
      for (const update of clients) update()
    } catch (error) {
      if (id === revision) console.warn('--samples keeping previous samples:', (error as Error).message)
    }
  }
  function watch() {
    const stop = watchFixture(path, refresh)
    return () => {
      stop()
      revision++
    }
  }
  // Each parsed file override and preset has its own object. Files without
  // either share one version. No cache entries for arbitrary request paths.
  const versions = new WeakMap<object, string>()
  function view(file: string) {
    const samples = current.values(file)
    const presets = current.values.presets.get(file)
    const key = presets ?? samples
    let sampleVersion = versions.get(key)
    if (!sampleVersion) {
      sampleVersion = createHash('sha256').update(JSON.stringify({ samples, presets })).digest('base64url')
      versions.set(key, sampleVersion)
    }
    if (!directory) return { samples, presets, sampleVersion }
    // Different files can share the same props object and have different roles.
    const role = current.values.auth.get(file)
    if (role) sampleVersion = createHash('sha256').update(sampleVersion).update(role).digest('base64url')
    return { samples, presets, sampleVersion, fileAuth: !!role, sampleAuth: role ?? directory.auth }
  }
  function serve(file: string, res: ServerResponse, params: URLSearchParams) {
    let sent = params.get('version')
    if (params.get('show-element-samples') === 'snapshot') {
      const data = view(file)
      res.setHeader('Cache-Control', 'no-store')
      if (sent === data.sampleVersion) {
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
      return
    }
    startStream(res)
    if (sent === view(file).sampleVersion) res.write('event: ready\ndata: {}\n\n')
    function update() {
      if (res.destroyed || res.writableNeedDrain) return
      const data = view(file)
      if (data.sampleVersion === sent) return
      sent = data.sampleVersion
      if (!res.write('data: ' + JSON.stringify(data) + '\n\n')) res.once('drain', update)
    }
    clients.add(update)
    res.once('close', () => clients.delete(update))
    update()
  }
  const lookup = Object.assign((file: string) => current.values(file), initial.values, { watch, view, serve })
  Object.defineProperty(lookup, 'presets', { get: () => current.values.presets })
  if (directory) Object.defineProperty(lookup, 'auth', { get: () => current.values.auth })
  return lookup
}

function parse(text: string, liveAuth: boolean): { values: Snapshot; setup: string } {
  const data = record(JSON.parse(text), 'Sample file')
  for (const key of Object.keys(data)) {
    if (!['props', 'files', 'presets', 'autoFill', 'layouts', 'auth', 'embeds', 'imports'].includes(key)) throw new Error('Expected "props", "files", "presets", "autoFill", "layouts", "auth", "embeds" or "imports", found ' + key)
  }
  const shared = data.props === undefined ? {} : record(data.props, 'props')
  const files = new Map<string, Samples>()
  if (data.files !== undefined) {
    for (const [path, values] of Object.entries(record(data.files, 'files'))) {
      files.set(path, { ...shared, ...record(values, 'files.' + path) })
    }
  }
  const presets = new Map<string, Record<string, Samples>>()
  if (data.presets !== undefined) {
    for (const [path, exports] of Object.entries(record(data.presets, 'presets'))) {
      const byExport: Record<string, Samples> = Object.create(null)
      for (const [name, values] of Object.entries(record(exports, 'presets.' + path))) {
        const props = record(values, 'presets.' + path + '.' + name)
        for (const key of Object.keys(props)) {
          if (['__proto__', 'prototype', 'constructor', 'key', 'ref', 'dangerouslySetInnerHTML'].includes(key)) {
            throw new Error('Reserved prop ' + key + ' in preset for ' + path + ' · ' + name)
          }
        }
        byExport[name] = props
      }
      presets.set(path, byExport)
    }
  }
  const auth = new Map<string, AuthMode>()
  if (data.auth !== undefined) {
    for (const [path, mode] of Object.entries(record(data.auth, 'auth'))) {
      auth.set(path, parseStage({ auth: mode }).auth!)
    }
  }
  const layouts = new Map<string, Layout>()
  if (data.layouts !== undefined) {
    for (const [path, layout] of Object.entries(record(data.layouts, 'layouts'))) {
      layouts.set(path, parseStage({ layout }).layout!)
    }
  }
  const imports: ImportSamples = new Map()
  if (data.imports !== undefined) {
    for (const [file, modules] of Object.entries(record(data.imports, 'imports'))) {
      if (!file || file.startsWith('/') || file.split(/[\\/]/).includes('..')) throw new Error('Invalid importer ' + file)
      const bindings = new Map<string, Samples>()
      for (const [id, values] of Object.entries(record(modules, 'imports.' + file))) {
        bindings.set(id, record(values, 'imports.' + file + '.' + id))
      }
      imports.set(file, bindings)
    }
  }
  const embeds = new Map<string, { file: string; name: string }>()
  if (data.embeds !== undefined) {
    for (const [route, value] of Object.entries(record(data.embeds, 'embeds'))) {
      const spec = record(value, 'embeds.' + route)
      const name = spec.export ?? 'default'
      if (!/^\/(?!\/)[^?#\\\s]+$/.test(route) || typeof spec.file !== 'string' ||
          !/\.[jt]sx?$/.test(spec.file) || spec.file.startsWith('/') || spec.file.split(/[\\/]/).includes('..') ||
          typeof name !== 'string' || !name) throw new Error('Invalid iframe route or component in embeds.' + route)
      embeds.set(route, { file: spec.file, name })
    }
  }
  const paths = data.autoFill === undefined ? [] : data.autoFill
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !path)) {
    throw new Error('autoFill must be an array of project-relative file names')
  }
  const values = Object.assign((path: string) => files.get(path) ?? shared, { autoFill: new Set<string>(paths), presets, layouts, auth, embeds, imports })
  return { values, setup: JSON.stringify([data.imports, data.embeds, liveAuth ? undefined : data.auth, data.layouts, data.autoFill]) }
}
