import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import ts from 'typescript'

type Binding = { name: string; local: string }
type Request = { specifier: string; bindings: Binding[] }
export type ImportedSource = { path: string; source: string; bindings: Binding[] }

/** Loading every UI and runtime import would make a small control panel
 * traverse the app. Only look for symbols actually used in type positions. */
export function propImports(sf: ts.SourceFile): Request[] {
  const used = new Set<string>()
  const components = new Set<string>()
  function visit(node: ts.Node) {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) used.add(node.typeName.text)
    if (ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName)) {
      used.add(node.exprName.text)
      const parent = node.parent
      if (parent && ts.isTypeReferenceNode(parent)) {
        const type = parent.typeName
        const name = ts.isIdentifier(type) ? type.text : type.right.text
        if (/^ComponentProps(?:WithRef|WithoutRef)?$/.test(name)) components.add(node.exprName.text)
      }
    }
    if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  const requests: Request[] = []
  // Only follow direct, literal component loaders. Never run the loader or
  // interpret arbitrary import() calls inside event handlers.
  function loader(expr: ts.Expression, local: string) {
    if (!ts.isCallExpression(expr)) return
    const callee = expr.expression
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
    if (name !== 'lazy' && name !== 'dynamic') return
    const fn = expr.arguments[0]
    if (!fn || !ts.isArrowFunction(fn) || fn.parameters.length) return
    const body = fn.body
    if (!ts.isCallExpression(body) || body.expression.kind !== ts.SyntaxKind.ImportKeyword) return
    const specifier = body.arguments[0]
    if (specifier && ts.isStringLiteral(specifier)) {
      requests.push({ specifier: specifier.text, bindings: [{name:'default', local}] })
    }
  }
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) loader(stmt.expression, 'default')
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && /^[A-Z]/.test(decl.name.text)) loader(decl.initializer, decl.name.text)
      }
    }
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const names = stmt.importClause?.namedBindings
    const primary = stmt.importClause?.name
    const bindings = names && ts.isNamedImports(names) ? names.elements.filter(el => used.has(el.name.text))
      .map(el => ({ name: (el.propertyName ?? el.name).text, local: el.name.text })) : []
    if (primary && components.has(primary.text)) bindings.push({name:'default', local:primary.text})
    if (bindings.length) requests.push({ specifier: stmt.moduleSpecifier.text, bindings })
  }
  return requests
}

function optionsFor(file: string, watched: Set<string>): ts.CompilerOptions {
  const defaults = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true }
  const dir = dirname(file)
  const config = ts.findConfigFile(dir, ts.sys.fileExists) ?? ts.findConfigFile(dir, ts.sys.fileExists, 'jsconfig.json')
  if (!config) return defaults
  const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...ts.sys,
    readDirectory: () => [], // Resolve extends and paths without enumerating the project.
    onUnRecoverableConfigFileDiagnostic() {},
    readFile(path) {
      watched.add(path)
      return ts.sys.readFile(path)
    },
  })
  return { ...defaults, ...parsed?.options }
}

// A shared index can be reached from hundreds of components. Cache the
// export edges, never the AST or a caller's particular choice of bindings.
type Edges = {
  stars: string[]
  explicit: Map<string, { specifier: string; name: string } | null>
}
const recentEdges = new Map<string, { source: string; edges: Edges }>()
function exportEdges({ path, source }: ImportedSource): Edges {
  const cached = recentEdges.get(path)
  if (cached?.source === source) return cached.edges
  const stars: string[] = []
  const explicit: Edges['explicit'] = new Map()
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
      if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) explicit.set(stmt.name.text, null)
    }
    if (!ts.isExportDeclaration(stmt)) continue
    const specifier = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : ''
    if (!stmt.exportClause && specifier.startsWith('.')) stars.push(specifier)
    else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        explicit.set(el.name.text, specifier.startsWith('.') ? { specifier, name: (el.propertyName ?? el.name).text } : null)
      }
    }
  }
  const edges = { stars, explicit }
  if (source.length <= 64_000) {
    if (recentEdges.size >= 96) recentEdges.delete(recentEdges.keys().next().value!)
    recentEdges.set(path, { source, edges })
  }
  return edges
}

function reexports(item: ImportedSource): Request[] {
  if (!/\bexport\s+(?:type\s+)?(?:\*|\{)/.test(item.source)) return []
  const { stars, explicit } = exportEdges(item)
  const named = new Map<string, Binding[]>()
  for (const binding of item.bindings) {
    const edge = explicit.get(binding.name)
    if (!edge) continue
    const bindings = named.get(edge.specifier) ?? []
    bindings.push({ name: edge.name, local: binding.local })
    named.set(edge.specifier, bindings)
  }
  const result = Array.from(named, ([specifier, bindings]) => ({specifier, bindings}))
  const remaining = item.bindings.filter(b => b.name !== 'default' && !explicit.has(b.name))
  if (remaining.length) for (const specifier of stars) result.push({ specifier, bindings: remaining })
  return result
}

/** Follow local re-exports breadth first, including nested barrels and aliases. No project module is executed. */
export async function importedSources(file: string, requests: Request[], observe?: (paths: string[]) => void) {
  const watched = new Set([file])
  const imports: ImportedSource[] = []
  if (requests.length) {
    const options = optionsFor(file, watched)
    const host: ts.ModuleResolutionHost = {
      ...ts.sys,
      fileExists(path) {
        // Watch higher priority candidates too, e.g. types.ts before types/index.ts.
        if (!path.includes('/node_modules/') && /\.[cm]?[jt]sx?$/.test(path)) watched.add(path)
        return ts.sys.fileExists(path)
      },
    }
    const visited = new Set<string>()
    async function load(from: string, { specifier, bindings }: Request) {
      const mod = ts.resolveModuleName(specifier, from, options, host).resolvedModule
      if (!mod) return
      const path = ts.sys.realpath?.(mod.resolvedFileName) ?? mod.resolvedFileName
      if (path.includes('/node_modules/') || !/\.[cm]?[jt]sx?$/.test(path)) return
      bindings = bindings.filter(({ name, local }) => {
        const key = JSON.stringify([path, name, local])
        if (visited.has(key)) return false
        visited.add(key)
        return true
      })
      if (!bindings.length) return
      watched.add(path)
      const source = await readFile(path, 'utf8').catch(() => null)
      if (source !== null) return { path, source, bindings }
    }
    const queue = requests.map(request => ({ from: file, request, depth: 0 }))
    // Bound both the total fan-out of a workspace index and simultaneous reads.
    for (let i = 0; i < queue.length && i < 192;) {
      const batch = queue.slice(i, Math.min(192, i + 8))
      i += batch.length
      const items = await Promise.all(batch.map(({ from, request }) => load(from, request)))
      for (const [index, item] of items.entries()) {
        if (!item) continue
        const { depth } = batch[index]
        if (depth < 6 && queue.length < 192) {
          for (const request of reexports(item)) {
            queue.push({ from: item.path, request, depth: depth + 1 })
            if (queue.length === 192) break
          }
        }
        if (!depth || item.bindings.some(b => item.source.includes(b.name))) imports.push(item)
      }
    }
  }
  observe?.([...watched])
  return imports
}
