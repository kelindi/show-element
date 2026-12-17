import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import ts from 'typescript'
import type { Plugin, ViteDevServer } from 'vite'
import { readPackageJson } from './project'

export const rendererId = 'virtual:show-element-renderer'
const query = '?element-names='

// Rollup supplies these offsets on ESTree nodes, though ESTree's typings omit them.
const range = (node: object) => node as { start: number; end: number }

// A name appearing in code often means it's consumed, not exported. Only skip a
// file when all its runtime exports can be accounted for.
function exportsOf(path: string, text: string) {
  const names = new Set<string>()
  const stars: string[] = []
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
  const pure = source.statements.every(s => ts.isExportDeclaration(s) && !!s.moduleSpecifier)
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node)) {
      if (!node.exportClause) {
        if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return { pure, names: null }
        if (!node.isTypeOnly) stars.push(node.moduleSpecifier.text)
        continue
      }
      if (ts.isNamedExports(node.exportClause)) {
        for (const part of node.exportClause.elements) names.add(part.name.text)
      } else names.add(node.exportClause.name.text)
    } else if (ts.isExportAssignment(node)) return { pure, names: null }
    else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) return { pure, names: null }
          names.add(decl.name.text)
        }
      } else if ('name' in node && node.name && ts.isIdentifier(node.name)) names.add(node.name.text)
      else return { pure, names: null }
    }
  }
  return { pure, names, stars }
}

/**
 * Linked workspaces aren't optimized by Vite. A named import from a package's index
 * can end up requesting hundreds of files before the component can evaluate.
 * Narrow only pure re-export modules of packages that explicitly permit tree shaking.
 */
export function workspaceBarrels(root: string, rendererImports: Map<string, Set<string>> = new Map()): Plugin | null {
  const pkg = readPackageJson(root)
  const linked = new Set(Object.entries({ ...pkg?.devDependencies, ...pkg?.dependencies })
    .filter(([, version]) => typeof version === 'string' && version.startsWith('workspace:')).map(([id]) => id))
  if (!linked.size) return null
  const packages = [...linked]
  const eligible = new Set<string>()
  // A package can have dozens of different named selections. Resolve each
  // relative star once per barrel, including concurrent transforms. Keep the
  // exported names separate so editing a leaf only reparses that file.
  const targets = new Map<string, Map<string, Promise<string | null>>>()
  // addWatchFile also makes Vite resolve every omitted export as a module
  // dependency of every selection. Share the watch, then check the selections
  // only when that file changes. Actual imports still use Vite's normal graph.
  let watcher: ViteDevServer['watcher'] | undefined
  const omitted = new Map<string, Set<string>>()
  const candidates = new Map<string, Promise<ReturnType<typeof exportsOf> | null>>()
  const read = (file: string, load?: () => string | Promise<string>) => {
    if (!candidates.has(file)) {
      const source = load ? Promise.resolve().then(load) : readFile(file, 'utf8')
      candidates.set(file, source.then(text => exportsOf(file, text)).catch(() => null))
    }
    return candidates.get(file)!
  }
  async function selectionFor(source: string, entry: string | undefined, names: string[]) {
    if (!entry || !/\/index\.[jt]s$/.test(entry)) return
    const manifest = readPackageJson(dirname(entry))
    if (manifest?.name !== source || manifest.sideEffects !== false || !(await read(entry))?.pure) return
    eligible.add(entry)
    return query + names.sort().join(',')
  }
  return {
    name: 'show-element:workspace-exports',
    // Element also loads explicitly named providers lazily. Only narrow the
    // generated renderer's imports, never a dynamic import in project code.
    resolveId: {
      order: 'pre',
      async handler(source, importer) {
        if (importer !== '\0' + rendererId || !linked.has(source)) return
        const names = rendererImports.get(source)
        if (!names?.size) return
        const entry = await this.resolve(source, importer, { skipSelf: true })
        if (!entry || entry.external) return
        const selection = await selectionFor(source, entry.id, [...names])
        if (selection) return { ...entry, id: entry.id + selection }
      },
    },
    configureServer(server) {
      watcher = server.watcher
    },
    async hotUpdate({ file, modules, type, read: readUpdate }) {
      const barrels = omitted.get(file)
      if (!barrels || this.environment.name !== 'client') return
      // Vite retries a momentarily empty file during truncate-and-write saves.
      const updated = type === 'delete' ? null : await read(file, readUpdate)
      // A changed star can expose arbitrary new bindings further down.
      const names = updated?.stars?.length ? null : updated?.names
      const affected = new Set(modules)
      for (const barrel of barrels) {
        for (const mod of this.environment.moduleGraph.getModulesByFile(barrel) ?? []) {
          const selection = mod.id?.split(query)[1]
          if (!selection || [...mod.importedModules].some(dep => dep.file === file)) continue
          if (!names || selection.split('&')[0].split(',').some(name => names.has(name))) affected.add(mod)
        }
      }
      if (affected.size !== modules.length) return [...affected]
    },
    watchChange(id, { event }) {
      candidates.delete(id)
      if (event !== 'update' || /\/(?:package|[jt]sconfig)\.json$/.test(id)) targets.clear()
      else targets.delete(id)
    },
    async transform(code, id) {
      if (id.includes('/node_modules/') || id.startsWith('\0')) return
      const [file, selection] = id.split(query)
      if (!/\.[jt]sx?$/.test(file)) return
      if (selection) {
        if (!eligible.has(file) || !(await read(file))?.pure) return
        const names = selection.split('&')[0].split(',')
        const body = this.parse(code).body
        if (!body.length || !body.every(node => node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration' && node.source)) return
        // A nested star is common in workspace packages. Prove that
        // the whole branch can be skipped, or keep Vite's original import.
        const needed = async (from: string, path: string, visited: Set<string>): Promise<boolean> => {
          if (!path.startsWith('./')) return true
          let paths = targets.get(from)
          if (!paths) targets.set(from, paths = new Map())
          let pending = paths.get(path)
          if (!pending) {
            pending = this.resolve(path, from).then(target => {
              if (!target || target.external || !target.id.startsWith(dirname(file) + '/') || !/\.[jt]sx?$/.test(target.id)) return null
              return target.id
            })
            paths.set(path, pending)
            // Never turn a transient resolution failure into a permanent miss.
            pending.catch(() => paths.delete(path))
          }
          const target = await pending
          if (!target) {
            if (paths.get(path) === pending) paths.delete(path)
            return true
          }
          if (visited.has(target) || visited.size >= 128) return true
          visited.add(target)
          const exported = await read(target)
          if (!exported?.names || names.some(name => exported.names!.has(name))) return true
          for (const star of exported.stars) {
            if (await needed(target, star, visited)) return true
          }
          return false
        }
        const kept = await Promise.all(body.map(async node => {
          if (node.type === 'ExportNamedDeclaration') {
            if (!String(node.source?.value).startsWith('./')) return true
            return node.specifiers.some(({ exported }) => exported.type !== 'Identifier' || names.includes(exported.name))
          }
          if (node.type !== 'ExportAllDeclaration' || node.exported) return true
          const visited = new Set<string>()
          if (await needed(file, String(node.source.value), visited)) return true
          for (const target of visited) {
            if (!watcher) this.addWatchFile(target)
            else {
              let barrels = omitted.get(target)
              if (!barrels) {
                watcher.add(target)
                omitted.set(target, barrels = new Set())
              }
              barrels.add(file)
            }
          }
          return false
        }))
        return { code: body.map((node, i) => kept[i] ? code.slice(range(node).start, range(node).end) : '').join('\n').trim() || 'export {}', map: null }
      }
      if (!code.includes('import') || !packages.some(name => code.includes(name))) return
      let output = code
      for (const node of this.parse(code).body.reverse()) {
        if (node.type !== 'ImportDeclaration' || !node.specifiers.length) continue
        const source = String(node.source.value)
        if (!linked.has(source)) continue
        const names = node.specifiers.flatMap(s => s.type === 'ImportSpecifier' && s.imported.type === 'Identifier' ? [s.imported.name] : [])
        if (names.length !== node.specifiers.length || names.some(name => !/^[\w$]+$/.test(name))) continue
        const entry = await this.resolve(source, id)
        const selection = await selectionFor(source, entry?.id, names)
        if (!selection) continue
        output = output.slice(0, range(node.source).start) + JSON.stringify(source + selection) + output.slice(range(node.source).end)
      }
      if (output !== code) return { code: output, map: null }
    },
  }
}
