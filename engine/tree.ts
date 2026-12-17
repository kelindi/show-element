import { startStream } from './stream'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { readdir, readFile, lstat, realpath } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { toPosix } from './project'
import { variantsFromSource } from './variants'
import { aliasIndex, forwards, type Forward } from './tree-aliases'

/** Directories that never hold a project's own components. Dot-directories are skipped as well. */
export const ignored = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'vendor'])
export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

const candidate = /\.[jt]sx?$/
const notComponents = /\.(?:test|spec|stories|config)\.[jt]sx?$|\.(?:min|bundle)\.js$|\.d\.ts$/

/** A component export: the name the file route takes, and the name shown for it. */
interface Export {
  id: string
  label: string
  alsoDefault?: boolean
}
interface File {
  name: string
  /** Relative to the project root, with forward slashes. */
  path: string
  exports: Export[]
  forwards: Forward[]
}
interface Folder {
  name: string
  folders: Folder[]
  files: File[]
}

const names = new Intl.Collator(undefined, { numeric: true })

// What `export default` names, when it names something: `export default function Cart` or `export default Cart`.
const defaultDeclaration = /export\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/
const defaultAlias = /export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m
const isHook = (name: string) => /^use[A-Z0-9]/.test(name)

/**
 * readVariants takes anything that could be a variant; a tree of things to preview is stricter. Contexts are
 * left out, so is a default export that is a hook or repeats a named export, and a default export goes by its
 * own name where it has one.
 */
function previewable(ids: string[], text: string): Export[] {
  const named = defaultDeclaration.exec(text)?.[1] ?? defaultAlias.exec(text)?.[1]
  const skipped = new Set<string>()
  if (named && (isHook(named) || ids.includes(named))) skipped.add('default')
  return ids.filter(id => !skipped.has(id)).map(id => ({
    id, label: id === 'default' ? (named ?? id) : id,
    alsoDefault: id === named && ids.includes('default') || undefined,
  }))
}

/** Runs `task` over `items` a few at a time, so a large project doesn't run out of file handles. */
async function pooled<T, R>(items: T[], task: (item: T) => Promise<R>) {
  const results: R[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(32, items.length) }, worker))
  return results
}

type Reader = (file: string) => Promise<Export[]>
async function describe(root: string, file: string, read?: Reader): Promise<File> {
  const meta = { name: basename(file), path: toPosix(relative(root, file)) }
  if (read) return { ...meta, exports: await read(file), forwards: [] }
  const text = await readFile(file, 'utf8')
  // TypeScript modules can expose names for views, but aren't preview targets.
  const views = file.endsWith('.ts') ? [] : previewable(variantsFromSource(file, text, true).map(v => v.id), text)
  return { ...meta, exports: views, forwards: forwards(file, text) }
}

/** Bound work in flight, not how much of the project can be discovered.
 * Dirents keep symlinks out of both the directory queue and file reads. */
async function scan(dir: string, describeFile: (path: string) => Promise<File>) {
  const top: Folder = { name: '', folders: [], files: [] }
  const queue: Array<[string, Folder]> = [[dir, top]]
  for (let offset = 0; offset < queue.length;) {
    const batch = queue.slice(offset, offset + 128)
    offset += batch.length
    const listings = await pooled(batch, ([path]) => readdir(path, { withFileTypes: true }).catch(() => []))
    const found: typeof queue = []
    for (const [index, entries] of listings.entries()) {
      const [path, folder] = batch[index]
      for (const entry of entries.sort((a, b) => names.compare(a.name, b.name))) {
        if (entry.name.startsWith('.') || ignored.has(entry.name)) continue
        if (entry.isDirectory()) {
          const child: Folder = { name: entry.name, folders: [], files: [] }
          folder.folders.push(child)
          queue.push([join(path, entry.name), child])
        } else if (entry.isFile() && candidate.test(entry.name) && !notComponents.test(entry.name)) {
          found.push([join(path, entry.name), folder])
        }
      }
    }
    const files = await pooled(found, ([path]) => describeFile(path).catch(() => null))
    for (const [index, file] of files.entries()) {
      if (file) found[index][1].files.push(file)
    }
  }
  return top
}

// Retain empty files and folders in the index. An edit can add the first
// component export to one of them without generating an add event.
function tidy(folder: Folder, top = false): Folder {
  const folders = folder.folders.map(child => tidy(child)).filter(child => child.files.length || child.folders.length)
  const files = folder.files.filter(file => file.exports.length)
  const [only] = folders
  return !top && !files.length && folders.length === 1
    ? { ...only, name: folder.name + '/' + only.name }
    : { name: folder.name, folders, files }
}

function link(html: string, path: string, exportName?: string, search?: Set<string>) {
  const extra = search?.size ? ' title="' + escape([...search].join(' · ')) + '"' : ''
  const target = exportName ? '&amp;export=' + encodeURIComponent(exportName) : ''
  return '<a href="?path=' + encodeURIComponent(path) + '&amp;tree=1' + target + '"' + extra + '>' + html + '</a>'
}

/** A file's name with its extension set apart, so the name carries the row: Button<small>.tsx</small>. */
const fileName = (name: string) => {
  const ext = extname(name)
  return escape(name.slice(0, -ext.length || undefined)) + '<small>' + escape(ext) + '</small>'
}

/** Folders, then files; a file with several component exports lists them beneath it. */
function rows(folder: Folder, aliases: ReturnType<typeof aliasIndex>, collapsed: boolean, entries?: Map<string, string>, prefix = ''): string {
  const folders = folder.folders.map(child => {
    const path = prefix + child.name
    const button = '<button type="button" data-folder="' + escape(path) + '" aria-expanded="' + !collapsed + '"><span>' + escape(child.name) + '</span></button>'
    return '<li>' + button + rows(child, aliases, collapsed, entries, path + '/') + '</li>'
  })
  const files = folder.files.map((file) => {
    const exports = file.exports.length > 1 ? '<ul>' + file.exports.map(view => '<li>' + link(escape(view.label), file.path, view.id, aliases.get(view)) + '</li>').join('') + '</ul>' : ''
    // A JavaScript module can also export a default helper. Target the
    // discovered view explicitly so runtime auto-selection cannot pick it.
    const target = file.name.endsWith('.js') && !file.exports.some(e => e.id === 'default') ? file.exports[0].id : undefined
    const single = file.exports.length === 1 ? file.exports[0] : undefined
    let search = single && aliases.get(single)
    if (single && single.label !== 'default' && !file.name.includes(single.label)) {
      search ??= new Set()
      search.add(single.label)
    }
    const row = '<li>' + link(fileName(file.name), file.path, target, search) + exports + '</li>'
    entries?.set(file.path, row)
    return row
  })
  // The first paint should never lay out thousands of rows and then collapse.
  const start = !collapsed ? '<ul>' : prefix ? '<ul hidden>' : '<ul data-compact>'
  return start + folders.join('') + files.join('') + '</ul>'
}

/** The component tree of `dir` as HTML: nested lists of links to the file route. */
export async function componentTree(root: string, dir: string, exportsOf?: Reader) {
  return renderTree(await scan(dir, file => describe(root, file, exportsOf)))
}

function renderTree(folder: Folder, entries?: Map<string, string>) {
  const files = new Map<string, File>()
  let links = 0
  function collect(dir: Folder) {
    for (const file of dir.files) {
      files.set(file.path, file)
      if (file.exports.length) links += file.exports.length === 1 ? 1 : file.exports.length + 1
    }
    for (const child of dir.folders) collect(child)
  }
  collect(folder)
  const top = tidy(folder, true)
  return top.folders.length || top.files.length ? rows(top, aliasIndex(files), links > 100, entries) : '<p class="pm-empty">No components to preview in this directory.</p>'
}

export const treeVersion = (html: string) => createHash('sha256').update(html).digest('base64url')

interface TreeSnapshot {
  html: string
  version: string
  entries: Map<string, string>
}

export interface TreeEdit {
  base: string
  path: string
  html: string
}

// Forwarded exports can also change aliases in distant files. Only send a
// replacement when that one substitution reproduces the entire new tree.
function treeUpdate(previous: TreeSnapshot | undefined, next: TreeSnapshot): string | TreeEdit {
  if (!previous || previous.entries.size !== next.entries.size) return next.html
  for (const [path, html] of next.entries) {
    const before = previous.entries.get(path)
    if (before === html) continue
    if (before && previous.html.replace(before, () => html) === next.html) {
      return { base: previous.version, path, html }
    }
    break
  }
  return next.html
}

/** One index per watched project. A body edit usually leaves the entire sidebar unchanged. */
export function createTreeIndex(root: string, watchEdited?: (file: string) => void) {
  // Hash once per rendered directory, shared across polling tabs, open
  // streams and fresh pages. Keep the markup and validator inseparable.
  const trees = new Map<string, Promise<TreeSnapshot>>()
  const layouts = new Map<string, Promise<Folder>>()
  const changedDirs = new Set<string>()
  const files = new Map<string, Promise<File>>()
  // Never expose filesystem identifiers or follow ambiguous hard links.
  const secret = randomUUID()
  function fileId(info: BigIntStats) {
    if (!info.isFile() || info.nlink !== 1n || info.ino <= 0n || info.birthtimeNs <= 0n) return
    return createHmac('sha256', secret).update([info.dev, info.ino, info.birthtimeNs].join(':')).digest('base64url')
  }

  // Pay for metadata only after an open file disappears. Share one bounded
  // scan across all tabs affected by the same rename, even for folder moves.
  const ids = new WeakMap<File, string>()
  let locations: Promise<Map<string, string>> | undefined
  async function indexLocations() {
    const result = new Map<string, string>()
    await pooled([...files], async ([path, entry]) => {
      const file = await entry.catch(() => null)
      if (!file?.exports.length) return
      let id = ids.get(file)
      if (!id) {
        const info = await lstat(path, { bigint: true }).catch(() => null)
        if (!info) return
        id = fileId(info)
        if (!id) return
        ids.set(file, id)
      }
      result.set(id, path)
    })
    return result
  }
  async function locate(id: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return
    await snapshot(root)
    locations ??= indexLocations()
    const path = (await locations).get(id)
    // The path may have been replaced since the index was built.
    if (!path || await realpath(path).catch(() => null) !== path) return
    const info = await lstat(path, { bigint: true }).catch(() => null)
    if (info && fileId(info) === id) return toPosix(relative(root, path))
  }

  function resetLayout() {
    changedDirs.clear()
    layouts.clear()
    trees.clear()
  }
  const dirty = new Set<string>()
  function describeFile(file: string) {
    let pending = files.get(file)
    if (!pending) {
      pending = describe(root, file)
      files.set(file, pending)
      pending.catch(() => {
        if (files.get(file) === pending) files.delete(file)
      })
    }
    return pending
  }

  const listeners = new Set<(delay: number) => void>()
  function invalidate(event: string, file: string) {
    if (relative(root, file).split(/[\\/]/).some(part => part.startsWith('.') || ignored.has(part))) return
    if (event !== 'addDir' && event !== 'unlinkDir' && (!candidate.test(file) || notComponents.test(file))) return
    locations = undefined
    // Give atomic saves time to replace a removed file. Additions and
    // completed writes can usually reach the list within a display frame.
    const delay = event === 'add' || event === 'change' ? 12 : 40
    for (const schedule of listeners) schedule(delay)
    if (event === 'addDir' || event === 'unlinkDir') {
      resetLayout()
      if (event === 'unlinkDir') {
        files.clear()
        dirty.clear()
      }
      return
    }
    if (event === 'change' && files.has(file)) dirty.add(file)
    else {
      files.delete(file)
      dirty.delete(file)
      if (layouts.size) changedDirs.add(dirname(file))
    }
  }

  async function refresh(file: string) {
    const previous = files.get(file)
    if (!previous) return
    try {
      if (!(await lstat(file)).isFile()) throw new Error('File replaced')
      const next = await describe(root, file)
      const old = await previous
      if (files.get(file) !== previous) return
      ids.delete(old) // Atomic replacements can preserve every export.
      // Every open directory shares this record. A body-only edit
      // preserves the HTML cache as well as the directory listing.
      if (JSON.stringify(old) !== JSON.stringify(next)) {
        old.exports = next.exports
        old.forwards = next.forwards
        trees.clear()
        // A file being edited in the tree may not have an open preview.
        // Share the bounded native watcher for its subsequent saves.
        if (listeners.size && next.exports.length) watchEdited?.(file)
      }
    } catch {
      if (files.get(file) === previous) files.delete(file)
      resetLayout()
    }
  }

  // Additions and removals usually touch just one folder. Re-read that
  // listing once per batch, including after a rapid remove/recreate.
  async function refreshDirectory(path: string) {
    const targets: Folder[] = []
    for (const [dir, layout] of layouts) {
      const rel = relative(dir, path)
      if (rel === '..' || rel.startsWith('..' + sep)) continue
      let current: Folder | undefined = await layout
      if (rel) for (const name of rel.split(sep)) current = current?.folders.find(child => child.name === name)
      if (!current) return resetLayout() // A new parent may arrive before its addDir event.
      targets.push(current)
    }
    if (!targets.length) return
    if (await realpath(path) !== path) return resetLayout()
    const entries = (await readdir(path, { withFileTypes: true }))
      .filter(entry => entry.isFile() && !entry.name.startsWith('.') && candidate.test(entry.name) && !notComponents.test(entry.name))
      .sort((a, b) => names.compare(a.name, b.name))
    const next = await pooled(entries, entry => describeFile(join(path, entry.name)).catch(() => null))
    const listing = next.filter(file => file !== null)
    for (const folder of targets) folder.files = listing
    trees.clear()
  }

  async function flush() {
    const changed = [...dirty]
    const directories = [...changedDirs]
    dirty.clear()
    changedDirs.clear()
    await pooled(changed, refresh)
    for (const dir of directories) {
      if (!layouts.size) break
      await refreshDirectory(dir).catch(resetLayout)
    }
  }

  let refreshing: Promise<unknown> | undefined
  async function snapshot(dir: string) {
    while (dirty.size || changedDirs.size || refreshing) {
      refreshing ??= flush().finally(() => { refreshing = undefined })
      await refreshing
    }
    let pending = trees.get(dir)
    if (!pending) {
      let layout = layouts.get(dir)
      if (!layout) {
        layout = scan(dir, describeFile)
        layouts.set(dir, layout)
        layout.catch(() => {
          if (layouts.get(dir) === layout) layouts.delete(dir)
        })
      }
      pending = layout.then(folder => {
        const entries = new Map<string, string>()
        const html = renderTree(folder, entries)
        return { html, version: treeVersion(html), entries }
      })
      trees.set(dir, pending)
      pending.catch(() => {
        if (trees.get(dir) === pending) trees.delete(dir)
      })
    }
    return pending
  }
  // Use the same index as ordinary requests. While a client is behind,
  // coalesce edits and send only the latest list once the socket drains.
  function stream(res: ServerResponse, dir: string, version: string | null) {
    startStream(res)
    let previous: TreeSnapshot | undefined
    let timer: NodeJS.Timeout | undefined
    let revision = 0
    function schedule(delay = 12) {
      if (res.destroyed || res.writableNeedDrain) return
      clearTimeout(timer)
      const next = ++revision
      timer = setTimeout(() => void update(next), delay)
    }
    async function update(expected: number) {
      const rows = await snapshot(dir).catch(() => null)
      if (res.destroyed || expected !== revision) return
      if (rows === null) return res.end()
      const { version: id } = rows
      // A new sidebar needs the rows themselves before its connection
      // is ready. A matching client needs only an acknowledgement.
      if (!previous && id === version) res.write('event: ready\ndata: {}\n\n')
      const base = previous
      previous = rows
      if (id === version) return
      version = id
      if (!res.write('id: ' + id + '\ndata: ' + JSON.stringify(treeUpdate(base, rows)) + '\n\n')) res.once('drain', schedule)
    }
    listeners.add(schedule)
    res.once('close', () => {
      revision++
      listeners.delete(schedule)
      clearTimeout(timer)
    })
    void update(revision)
  }
  return { snapshot, invalidate, stream, fileId, locate }
}
