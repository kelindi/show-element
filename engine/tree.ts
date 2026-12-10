import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import { toPosix } from './project'
import { readVariants } from './variants'

/** Directories that never hold a project's own components. Dot-directories are skipped as well. */
export const ignored = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'vendor'])
export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

/** One scan reads at most this many files and directories, nearest the top first. */
const MAX_FILES = 2000
const MAX_DIRECTORIES = 10000
const candidate = /\.[jt]sx$/
const notComponents = /\.(?:test|spec|stories|config)\.[jt]sx$/

/** A component export: the name the file route takes, and the name shown for it. */
interface Export {
  id: string
  label: string
}
interface File {
  name: string
  /** Relative to the project root, with forward slashes. */
  path: string
  exports: Export[]
}
interface Folder {
  name: string
  folders: Folder[]
  files: File[]
}

/** Component exports by file, kept until the file's size or modification time changes. */
const parsed = new Map<string, { stamp: string; exports: Export[] }>()

// What `export default` names, when it names something: `export default function Cart` or `export default Cart`.
const defaultDeclaration = /export\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/
const defaultAlias = /export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m
const contexts = /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)[^=\n]*=\s*(?:React\.)?createContext\b/g
const isHook = (name: string) => /^use[A-Z0-9]/.test(name)

/**
 * readVariants takes anything that could be a variant; a tree of things to preview is stricter. Contexts are
 * left out, so is a default export that is a hook or repeats a named export, and a default export goes by its
 * own name where it has one.
 */
function previewable(ids: string[], text: string): Export[] {
  const named = defaultDeclaration.exec(text)?.[1] ?? defaultAlias.exec(text)?.[1]
  const skipped = new Set(Array.from(text.matchAll(contexts), (match) => match[1]))
  if (named && (isHook(named) || ids.includes(named))) skipped.add('default')
  return ids.filter((id) => !skipped.has(id)).map((id) => ({ id, label: id === 'default' ? (named ?? id) : id }))
}

async function componentExports(file: string) {
  const info = await stat(file)
  const stamp = info.mtimeMs + ':' + info.size
  const known = parsed.get(file)
  if (known?.stamp === stamp) return known.exports
  const [variants, text] = await Promise.all([readVariants(file), readFile(file, 'utf8')])
  const exports = previewable(variants.map((variant) => variant.id), text)
  parsed.set(file, { stamp, exports })
  return exports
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
  await Promise.all(Array.from({ length: 32 }, worker))
  return results
}

/**
 * Every .tsx and .jsx file under `dir` with a component export, as a tree. Walks one level at a time, so
 * when a limit is reached it is the deepest files that are left out. Symlinks are not followed.
 */
async function scan(root: string, dir: string) {
  const top: Folder = { name: '', folders: [], files: [] }
  let level: Array<[string, Folder]> = [[dir, top]]
  let files = MAX_FILES
  let directories = MAX_DIRECTORIES
  let cut = false
  while (level.length && !cut) {
    const open = level.splice(0, directories)
    const found: typeof level = []
    const listings = await pooled(open, ([path]) => readdir(path, { withFileTypes: true }).catch(() => []))
    for (const [index, entries] of listings.entries()) {
      const [path, folder] = open[index]
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (entry.name.startsWith('.') || ignored.has(entry.name)) continue
        if (entry.isDirectory()) {
          const child: Folder = { name: entry.name, folders: [], files: [] }
          folder.folders.push(child)
          level.push([join(path, entry.name), child])
        } else if (entry.isFile() && candidate.test(entry.name) && !notComponents.test(entry.name)) {
          found.push([join(path, entry.name), folder])
        }
      }
    }
    const read = found.splice(0, files)
    const exports = await pooled(read, ([file]) => componentExports(file).catch(() => []))
    for (const [index, [file, folder]] of read.entries()) {
      if (exports[index].length) folder.files.push({ name: basename(file), path: toPosix(relative(root, file)), exports: exports[index] })
    }
    files -= read.length
    directories -= open.length
    cut = found.length > 0 || (level.length > 0 && (files === 0 || directories === 0))
  }
  return { top: tidy(top, true), cut }
}

/** Drops folders with nothing to preview and joins a folder to its only child: src/components/ui. */
function tidy(folder: Folder, top = false): Folder {
  folder.folders = folder.folders.map((child) => tidy(child)).filter((child) => child.files.length || child.folders.length)
  const [only] = folder.folders
  return !top && !folder.files.length && folder.folders.length === 1 ? { ...only, name: folder.name + '/' + only.name } : folder
}

const link = (html: string, path: string, exportName?: string) =>
  '<a href="?path=' + encodeURIComponent(path) + (exportName ? '&amp;export=' + encodeURIComponent(exportName) : '') + '">' + html + '</a>'

/** A file's name with its extension set apart, so the name carries the row: Button<small>.tsx</small>. */
const fileName = (name: string) => {
  const ext = extname(name)
  return escape(name.slice(0, -ext.length || undefined)) + '<small>' + escape(ext) + '</small>'
}

/** Folders, then files; a file with several component exports lists them beneath it. */
function rows(folder: Folder): string {
  const folders = folder.folders.map((child) => '<li><span>' + escape(child.name) + '</span>' + rows(child) + '</li>')
  const files = folder.files.map((file) => {
    const exports = file.exports.length > 1 ? '<ul>' + file.exports.map(({ id, label }) => '<li>' + link(escape(label), file.path, id) + '</li>').join('') + '</ul>' : ''
    return '<li>' + link(fileName(file.name), file.path) + exports + '</li>'
  })
  return '<ul>' + folders.join('') + files.join('') + '</ul>'
}

/** The component tree of `dir` as HTML: nested lists of links to the file route. */
export async function componentTree(root: string, dir: string) {
  const { top, cut } = await scan(root, dir)
  if (!top.folders.length && !top.files.length) return '<p class="pm-empty">No components to preview in this directory.</p>'
  const note = cut ? '<p class="pm-empty">Only part of this project is listed. Run show-element on a subdirectory to see the rest.</p>' : ''
  return rows(top) + note
}
