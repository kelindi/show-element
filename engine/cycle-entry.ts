import ts from 'typescript'
import type { EnvironmentModuleNode as Module } from 'vite'
import { sep } from 'node:path'

// Keep only URLs and flags associated with the current Vite transforms.
// Recheck the entire path on each use, including after a dependency edit.
const staticEdges = new WeakMap<object, Set<string>>()
const indirect = new WeakSet<object>()
const registries = new WeakSet<object>()

// A preview can enter a circular graph from the opposite end to the app.
// Retry from a module that imports the preview, but only if the preview
// also reaches it through static imports. Never activate a lazy route.
export function cycleEntry(root: string, target: Module | undefined, retry = false): string | undefined {
  if (!target) return
  const local = (node: Module) => node.file?.startsWith(root + sep) &&
    !node.file.includes(sep + 'node_modules' + sep) && node.url.startsWith('/') &&
    !node.url.startsWith('//') && !/[?#\\]/.test(node.url) && node.type === 'js' && node.transformResult
  let remaining = 64
  function imports(parent: Module, child: Module) {
    const result = local(parent)
    if (!result) return false
    let urls = staticEdges.get(result)
    if (!urls) {
      urls = new Set()
      const source = ts.createSourceFile('preview.js', result.code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
      for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue
        const spec = stmt.moduleSpecifier
        if (spec && ts.isStringLiteral(spec)) urls.add(spec.text.replace(/\?t=\d+$/, ''))
      }
      staticEdges.set(result, urls)
    }
    return urls.has(child.url)
  }
  function closesLoop(start: Module, end: Module) {
    const seen = new Set([start])
    for (const node of seen) {
      // Check the selected file before spending the budget on siblings.
      if (node.importers.has(end) && imports(end, node)) return true
      for (const parent of node.importers) {
        if (--remaining < 0) return false
        if (parent !== end && !seen.has(parent) && imports(parent, node)) seen.add(parent)
      }
    }
    return false
  }

  const starts = [...target.importers].filter(node => node !== target && local(node) && (retry || registries.has(node.transformResult!)))
    .sort((a, b) => b.importedModules.size - a.importedModules.size)
  for (const start of starts.slice(0, 8)) {
    if (imports(start, target) && closesLoop(start, target)) {
      registries.add(start.transformResult!)
      return start.url
    }
  }

  // An unregistered view can still import the same cyclic base as a
  // registered sibling. Verify target → base → … → registry → sibling → base.
  const result = local(target)
  if (!result || (!retry && !indirect.has(result))) return
  for (const base of [...target.importedModules].slice(0, 32)) {
    if (!local(base) || !imports(target, base)) continue
    const candidates = new Map<Module, Module>()
    for (const sibling of [...base.importers].slice(0, 32)) {
      if (!local(sibling) || sibling === target) continue
      for (const registry of [...sibling.importers].slice(0, 16)) {
        if (local(registry) && registry !== target && registry !== base) candidates.set(registry, sibling)
      }
    }
    const sorted = [...candidates].sort(([a], [b]) => b.importedModules.size - a.importedModules.size)
    for (const [registry, sibling] of sorted.slice(0, 3)) {
      if (remaining < 0) return
      if (imports(registry, sibling) && imports(sibling, base) && closesLoop(registry, base)) {
        indirect.add(result)
        return registry.url
      }
    }
  }
}
