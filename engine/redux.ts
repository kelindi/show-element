import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import { hasDep, readPackageJson, resolveFromProject } from './project'

/** Identify conventional Toolkit exports without executing any project code.
 * Prefer the singleton when the template exports both it and its factory. */
function storeBinding(file: string, code: string) {
  const { statements } = ts.createSourceFile(file, code, ts.ScriptTarget.Latest)
  const toolkit = statements.some(node => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
        node.moduleSpecifier.text !== '@reduxjs/toolkit' || node.importClause?.isTypeOnly) return false
    const imports = node.importClause?.namedBindings
    return imports && ts.isNamedImports(imports) && imports.elements.some(el =>
      !el.isTypeOnly && !el.propertyName && el.name.text === 'configureStore')
  })
  if (!toolkit) return

  const calls = (expr: ts.Expression | undefined, name: string) =>
    expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === name
  let factory = false
  let singleton: ts.Expression | undefined
  for (const node of statements) {
    if (!ts.isVariableStatement(node) && !ts.isFunctionDeclaration(node)) continue
    if (!node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    const declarations = ts.isVariableStatement(node) ? node.declarationList.declarations : [node]
    for (const decl of declarations) {
      if (!decl.name || !ts.isIdentifier(decl.name)) continue
      const value = ts.isVariableDeclaration(decl) ? decl.initializer : decl
      if (!value) continue
      if (decl.name.text === 'store' && ts.isExpression(value)) singleton = value
      if (decl.name.text !== 'makeStore' || !(ts.isArrowFunction(value) || ts.isFunctionDeclaration(value)) ||
          value.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword || m.kind === ts.SyntaxKind.DefaultKeyword) ||
          value.asteriskToken || value.parameters.some(p => !p.questionToken && !p.initializer)) continue
      const body = value.body
      if (!body) continue
      if (!ts.isBlock(body)) factory = !!calls(body, 'configureStore')
      else {
        const last = body.statements.at(-1)
        if (!last || !ts.isReturnStatement(last)) continue
        factory = !!calls(last.expression, 'configureStore') ||
          (!!last.expression && ts.isIdentifier(last.expression) && last.expression.text === 'store' &&
            body.statements.some(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d =>
              ts.isIdentifier(d.name) && d.name.text === 'store' && calls(d.initializer, 'configureStore'))))
      }
    }
  }
  if (calls(singleton, 'configureStore') || (factory && calls(singleton, 'makeStore'))) return 'store'
  if (factory && !singleton) return 'makeStore'
}

/** A bounded search only in projects declaring both dependencies. A second
 * candidate, a symlink or an unreadable file leaves selection to --providers. */
export async function discoverRedux(root: string) {
  try {
    const pkg = readPackageJson(root)
    for (const id of ['react-redux', '@reduxjs/toolkit']) {
      if (!hasDep(pkg, id)) return
      resolveFromProject(root, id)
    }
    const paths = ['', 'src', 'app', 'src/app', 'lib', 'src/lib', 'store', 'src/store', 'redux', 'src/redux']
      .flatMap(dir => ['ts', 'js', 'tsx', 'jsx'].map(ext =>
        join(root, dir, (dir.endsWith('store') ? 'index.' : 'store.') + ext)))
    const candidates = await Promise.all(paths.map(async file => {
      try { return (await stat(file)).isFile() ? file : undefined }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }))
    const [file, other] = candidates.filter(Boolean)
    if (!file || other || await realpath(file) !== file) return
    const binding = storeBinding(file, await readFile(file, 'utf8'))
    if (binding) return { name: 'redux', file, binding }
  } catch { /* Optional discovery must never prevent previewing another file. */ }
}
