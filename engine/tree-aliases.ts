import { posix } from 'node:path'
import ts from 'typescript'

export interface Forward {
  from: string
  name: string
  alias: string
}

// Only relative links between files already in the scan are eligible. The
// index never loads an entry module or follows a path through the filesystem.
export function forwards(file: string, text: string): Forward[] {
  if (!/\.[jt]s$/.test(file) || !/\bfrom\s*['"]\./.test(text) || !/\bexport\s*(?:[\{*]|default\s+[\w$]+\s*(?:;|$))/m.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const imports = new Map<string, { from: string; name: string }>()
  const result: Forward[] = []
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const from = stmt.moduleSpecifier.text
    const clause = stmt.importClause
    if (!from.startsWith('.') || !clause || clause.isTypeOnly) continue
    if (clause.name) imports.set(clause.name.text, { from, name: 'default' })
    const bindings = clause.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (!el.isTypeOnly) imports.set(el.name.text, { from, name: (el.propertyName ?? el.name).text })
      }
    }
  }
  for (const stmt of source.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && ts.isIdentifier(stmt.expression)) {
      const ref = imports.get(stmt.expression.text)
      if (ref) result.push({ ...ref, alias: 'default' })
    }
    if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) continue
    const from = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : undefined
    if (from && !from.startsWith('.')) continue
    if (!stmt.exportClause && from) result.push({ from, name: '*', alias: '*' })
    if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue
    for (const el of stmt.exportClause.elements) {
      if (el.isTypeOnly) continue
      const name = (el.propertyName ?? el.name).text
      const ref = from ? { from, name } : imports.get(name)
      if (ref) result.push({ ...ref, alias: el.name.text })
    }
  }
  return result
}

type View = { id: string; alsoDefault?: boolean }
type Module = { path: string; exports: View[]; forwards: Forward[] }

export function aliasIndex(files: Map<string, Module>) {
  const result = new Map<View, Set<string>>()
  const extensions = ['.js', '.ts', '.jsx', '.tsx']
  function target(file: Module, from: string) {
    const path = posix.join(posix.dirname(file.path), from)
    if (files.has(path)) return files.get(path)
    // Leave ambiguous extensionless imports to the project's own resolver.
    const stems = path.endsWith('.js') ? [path.slice(0, -3)] : [path, posix.join(path, 'index')]
    for (const stem of stems) {
      const found = extensions.map(ext => files.get(stem + ext)).filter(Boolean)
      if (found.length) return found.length === 1 ? found[0] : undefined
    }
  }

  // Index each intermediate module once. Looking for every name with a
  // linear search through a shared entry point would be quadratic.
  const tables = new Map<Module, Map<string, Forward | View>>()
  function lookup(file: Module, name: string) {
    let table = tables.get(file)
    if (!table) {
      table = new Map()
      for (const ref of file.forwards) if (ref.alias !== '*') table.set(ref.alias, ref)
      for (const view of file.exports) {
        table.set(view.id, view)
        if (view.alsoDefault) table.set('default', view)
      }
      tables.set(file, table)
    }
    return table.get(name)
  }

  function resolve(file: Module, ref: Forward) {
    const queue = [{ file, ref }]
    const visited = new Set<string>()
    let match: View | undefined
    for (const step of queue) {
      const next = target(step.file, step.ref.from)
      if (!next) continue
      const name = step.ref.name
      const key = next.path + '\0' + name
      if (visited.has(key)) continue
      visited.add(key)
      const entry = lookup(next, name)
      if (entry && 'id' in entry) {
        if (match && match !== entry) return // Conflicting star exports.
        match = entry
      } else if (entry) queue.push({ file: next, ref: entry })
      else if (name !== 'default') {
        for (const star of next.forwards) {
          if (star.alias === '*') queue.push({ file: next, ref: { ...star, name } })
        }
      }
    }
    return match
  }
  for (const file of files.values()) {
    for (const ref of file.forwards) {
      if (ref.alias === '*') continue
      const view = resolve(file, ref)
      if (!view) continue
      const names = result.get(view) ?? new Set<string>()
      if (ref.alias !== 'default' && ref.alias !== view.id) names.add(ref.alias)
      names.add(file.path)
      result.set(view, names)
    }
  }
  return result
}
