import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import type { ProjectProvider } from './providers'

const provider = /^[A-Z][\w$]*Provider$/
const sensitive = /auth|session|permission|credential|token|account|identity|password|secret|login|clerk/i

// Only accept components that forward children to a context provider.
// A required Promise<T | undefined> can represent an empty initial load.
// Leave arbitrary required inputs to explicit --providers registrations.
function inputs(fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression) {
  if (!fn.body || fn.parameters.length !== 1 || fn.asteriskToken ||
      fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return
  const {name, type} = fn.parameters[0]
  if (!ts.isObjectBindingPattern(name)) return
  const promises: string[] = []
  if (type && ts.isTypeLiteralNode(type)) {
    for (const member of type.members) {
      if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name)) return
      const key = member.name.text
      if (key === 'children' || member.questionToken) continue
      const value = member.type
      if (!value || !ts.isTypeReferenceNode(value) || value.typeName.getText() !== 'Promise' ||
          sensitive.test(key) || !/^[a-z][\w$]*Promise$/.test(key)) return
      const result = value.typeArguments?.[0]
      if (!result || sensitive.test(result.getText()) || !ts.isUnionTypeNode(result) || !result.types.some(t => t.kind === ts.SyntaxKind.UndefinedKeyword)) return
      promises.push(key)
    }
  }
  if (!name.elements.some(e => e.name.getText() === 'children' && !e.propertyName)) return
  for (const element of name.elements) {
    if (element.dotDotDotToken || element.initializer || element.name.getText() === 'children') continue
    const key = element.name.getText()
    if (!promises.includes(key) && !(type && ts.isTypeLiteralNode(type) &&
        type.members.some(member => member.name?.getText() === key && ts.isPropertySignature(member) && member.questionToken))) return
  }
  function forwardsChildren(node: ts.Node): boolean {
    if (ts.isJsxElement(node) && /(?:^|\.)Provider$/.test(node.openingElement.tagName.getText()) &&
        node.children.some(child => ts.isJsxExpression(child) && child.expression?.getText() === 'children')) return true
    if (ts.isFunctionLike(node)) return false
    return !!ts.forEachChild(node, child => forwardsChildren(child) || undefined)
  }
  if (forwardsChildren(fn.body)) return promises
}

function inspect(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: ProjectProvider[] = []
  for (const stmt of source.statements) {
    if (!ts.isFunctionDeclaration(stmt) && !ts.isVariableStatement(stmt)) continue
    if (!stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    const binding = stmt.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : undefined
    for (const decl of ts.isFunctionDeclaration(stmt) ? [stmt] : stmt.declarationList.declarations) {
      if (!decl.name || !ts.isIdentifier(decl.name)) continue
      const name = decl.name.text
      if (!provider.test(name) || sensitive.test(name)) continue
      const fn = ts.isFunctionDeclaration(decl) ? decl : decl.initializer
      if (!fn || !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) continue
      const promises = inputs(fn)
      if (promises) found.push({name, binding:binding ?? name, file, ...(promises.length ? {promises} : {})})
    }
  }
  return found
}

// No project-wide walk or evaluation. On ambiguous names and oversized
// searches leave the choice to the caller.
export async function discoverProviders(root: string) {
  const dirs = ['', 'src'].flatMap(base =>
    ['', 'app', 'lib', 'context', 'contexts', 'providers', 'components'].map(dir => join(root, base, dir)))
  const files: string[] = []
  async function scan(dir: string, nested = false) {
    if (await realpath(dir).catch(() => null) !== dir) return
    const entries = await readdir(dir, {withFileTypes:true})
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isFile() && /(?:context|provider)\.[jt]sx$/i.test(entry.name)) files.push(join(dir, entry.name))
    }
    if (nested) {
      const folders = entries.filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      if (folders.length > 48) return
      await Promise.all(folders.map(e => scan(join(dir, e.name))))
    }
  }
  await Promise.all(dirs.map(dir => scan(dir, dir.endsWith('/components'))))
  if (files.length > 32) return []
  const groups = await Promise.all(files.sort().map(async file => {
    if ((await stat(file)).size > 128 * 1024 || await realpath(file) !== file) return []
    return inspect(file, await readFile(file, 'utf8'))
  }))
  const all = groups.flat()
  return all.filter(entry => !all.some(other => other !== entry && other.name === entry.name))
}
