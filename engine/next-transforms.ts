// Source-level transforms Element applies to a Next.js project's own modules.
// They use the TypeScript parser so JSX, TS syntax and odd formatting are handled like the compiler would.
import ts from 'typescript'

/** Data-fetching exports Next.js removes from the client bundle of a Pages Router page. */
export const pagesServerExports = ['getServerSideProps', 'getStaticProps', 'getStaticPaths']
/** Server-only exports of App Router route files. The component itself stays. */
export const appServerExports = [
  'generateMetadata',
  'generateStaticParams',
  'generateViewport',
  'generateImageMetadata',
  'generateSitemaps',
]

function scriptKind(file: string) {
  if (/\.tsx$/.test(file)) return ts.ScriptKind.TSX
  if (/\.[mc]?ts$/.test(file)) return ts.ScriptKind.TS
  if (/\.jsx$/.test(file)) return ts.ScriptKind.JSX
  // Next.js allows JSX in .js files; the JS kind parses it.
  return ts.ScriptKind.JS
}

/** Parses a module. Node parents are only set when asked for; most passes only walk statements. */
function parseModule(code: string, file: string, setParentNodes = false) {
  return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, setParentNodes, scriptKind(file))
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind)
export const isExported = (node: ts.Node) => hasModifier(node, ts.SyntaxKind.ExportKeyword)
export const isDefaultExport = (node: ts.Node) => hasModifier(node, ts.SyntaxKind.DefaultKeyword)

/** The value (non-type) export names a module imports or re-exports from each specifier ('default' for a default import). */
export function importedNames(code: string, file: string) {
  const result = new Map<string, Set<string>>()
  const entry = (specifier: string) => {
    if (!result.has(specifier)) result.set(specifier, new Set())
    return result.get(specifier)!
  }
  const addNames = (names: Set<string>, elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]) => {
    for (const element of elements) if (!element.isTypeOnly) names.add((element.propertyName ?? element.name).text)
  }
  for (const statement of parseModule(code, file).statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause
      const names = entry(statement.moduleSpecifier.text)
      if (!clause || clause.isTypeOnly) continue
      if (clause.name) names.add('default')
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) addNames(names, clause.namedBindings.elements)
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const names = entry(statement.moduleSpecifier.text)
      const clause = statement.exportClause
      if (clause && ts.isNamedExports(clause)) addNames(names, clause.elements)
    }
  }
  return result
}

function bindingNames(name: ts.BindingName, out: string[] = []) {
  if (ts.isIdentifier(name)) out.push(name.text)
  else {
    for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) bindingNames(element.name, out)
    }
  }
  return out
}

/** Identifiers a node reads at runtime. Over-reporting only keeps code alive, so scope is ignored. */
function runtimeReferences(node: ts.Node, out = new Set<string>()) {
  const visit = (child: ts.Node): void => {
    if (ts.isInterfaceDeclaration(child) || ts.isTypeAliasDeclaration(child)) return
    if (ts.isHeritageClause(child) && child.token === ts.SyntaxKind.ImplementsKeyword) return
    if (ts.isTypeNode(child) && !ts.isExpressionWithTypeArguments(child)) return
    if (ts.isIdentifier(child)) {
      const parent = child.parent
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) && parent.name === child) ||
        (ts.isQualifiedName(parent) && parent.right === child) ||
        (ts.isJsxAttribute(parent) && parent.name === child)
      if (!isMemberName) out.add(child.text)
      return
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return out
}

interface Edit {
  start: number
  end: number
  text: string
}

/** Replaces text while keeping every following line and column where it was, so no sourcemap is needed. */
function applyEdits(code: string, edits: Edit[]) {
  let output = ''
  let cursor = 0
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor) continue
    const original = code.slice(edit.start, edit.end)
    const blank = original.replace(/[^\n]/g, ' ')
    const replacement = edit.text
      ? edit.text + '\n'.repeat((original.match(/\n/g) ?? []).length)
      : blank
    output += code.slice(cursor, edit.start) + replacement
    cursor = edit.end
  }
  return output + code.slice(cursor)
}

interface Declaration {
  names: string[]
  node: ts.Node
  statement: ts.Statement
  removed: boolean
}

/**
 * Removes the named exports plus the imports and module-level helpers that only they used,
 * mirroring Next.js's SSG transform. Returns null when nothing changes.
 */
export function stripExports(code: string, file: string, exportNames: Iterable<string>): string | null {
  const strip = new Set(exportNames)
  // runtimeReferences reads node parents.
  const source = parseModule(code, file, true)
  const edits: Edit[] = []
  const removedStatements = new Set<ts.Statement>()
  const tainted = new Set<string>()
  const removedSpecifiers = new Set<ts.Node>()
  const taint = (node: ts.Node) => runtimeReferences(node).forEach((name) => tainted.add(name))

  // 1. The data-fetching exports themselves.
  const exportSpecifierEdits = new Map<ts.ExportDeclaration, ts.ExportSpecifier[]>()
  for (const statement of source.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && isExported(statement)) {
      if (!isDefaultExport(statement) && statement.name && strip.has(statement.name.text)) {
        removedStatements.add(statement)
        taint(statement)
      }
    } else if (ts.isVariableStatement(statement) && isExported(statement)) {
      const names = statement.declarationList.declarations.flatMap((declaration) => bindingNames(declaration.name))
      if (names.length && names.every((name) => strip.has(name))) {
        removedStatements.add(statement)
        taint(statement)
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      const elements = statement.exportClause.elements
      const kept = elements.filter((element) => !strip.has(element.name.text))
      if (kept.length === elements.length) continue
      for (const element of elements) {
        if (kept.includes(element)) continue
        // `export { getStaticProps }` leaves its local binding unused; `... from './x'` imports nothing new.
        if (!statement.moduleSpecifier) tainted.add((element.propertyName ?? element.name).text)
      }
      if (kept.length) exportSpecifierEdits.set(statement, kept)
      else removedStatements.add(statement)
    }
  }
  if (!removedStatements.size && !exportSpecifierEdits.size) return null

  // 2. Module-level bindings that only the removed code referenced.
  const declarations: Declaration[] = []
  for (const statement of source.statements) {
    if (removedStatements.has(statement)) continue
    if (ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly) {
      const clause = statement.importClause
      if (clause.name) declarations.push({ names: [clause.name.text], node: clause.name, statement, removed: false })
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) {
        declarations.push({ names: [bindings.name.text], node: bindings, statement, removed: false })
      } else if (bindings) {
        for (const element of bindings.elements) {
          declarations.push({ names: [element.name.text], node: element, statement, removed: false })
        }
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      !isExported(statement) &&
      statement.name
    ) {
      declarations.push({ names: [statement.name.text], node: statement, statement, removed: false })
    } else if (ts.isVariableStatement(statement) && !isExported(statement)) {
      const names = statement.declarationList.declarations.flatMap((declaration) => bindingNames(declaration.name))
      if (names.length) declarations.push({ names, node: statement, statement, removed: false })
    }
  }

  const referencesByStatement = new Map<ts.Statement, Set<string>>()
  const statementReferences = (statement: ts.Statement) => {
    let refs = referencesByStatement.get(statement)
    if (!refs) referencesByStatement.set(statement, (refs = runtimeReferences(statement)))
    return refs
  }
  const exportClauseRefs = (statement: ts.ExportDeclaration) => {
    const kept = exportSpecifierEdits.get(statement)
    const refs = new Set<string>()
    if (statement.moduleSpecifier) return refs
    for (const element of kept ?? []) refs.add((element.propertyName ?? element.name).text)
    return refs
  }

  let changed = true
  while (changed) {
    changed = false
    for (const declaration of declarations) {
      if (declaration.removed || !declaration.names.some((name) => tainted.has(name))) continue
      const stillUsed = source.statements.some((statement) => {
        if (removedStatements.has(statement) || ts.isImportDeclaration(statement)) return false
        let refs: Set<string>
        if (ts.isExportDeclaration(statement) && exportSpecifierEdits.has(statement)) refs = exportClauseRefs(statement)
        else if (statement === declaration.statement) {
          // A binding's own declaration (e.g. recursion) does not keep it alive; sibling declarators might.
          refs = new Set<string>()
          if (ts.isVariableStatement(statement)) {
            for (const item of statement.declarationList.declarations) {
              if (bindingNames(item.name).some((name) => declaration.names.includes(name))) continue
              if (item.initializer) runtimeReferences(item.initializer, refs)
            }
          }
        } else refs = statementReferences(statement)
        return declaration.names.some((name) => refs.has(name))
      })
      if (stillUsed) continue
      declaration.removed = true
      changed = true
      if (declaration.node === declaration.statement) {
        removedStatements.add(declaration.statement)
        taint(declaration.statement)
      } else {
        removedSpecifiers.add(declaration.node)
      }
    }
  }

  // 3. Rewrite.
  for (const statement of removedStatements) {
    edits.push({ start: statement.getStart(source), end: statement.getEnd(), text: '' })
  }
  for (const [statement, kept] of exportSpecifierEdits) {
    if (removedStatements.has(statement)) continue
    const from = statement.moduleSpecifier ? ' from ' + statement.moduleSpecifier.getText(source) : ''
    edits.push({
      start: statement.getStart(source),
      end: statement.getEnd(),
      text: 'export { ' + kept.map((element) => element.getText(source)).join(', ') + ' }' + from + ';',
    })
  }
  const importStatements = new Set(
    [...removedSpecifiers].map((node) => declarations.find((declaration) => declaration.node === node)!.statement),
  )
  for (const statement of importStatements) {
    if (!ts.isImportDeclaration(statement) || removedStatements.has(statement)) continue
    const clause = statement.importClause!
    const parts: string[] = []
    if (clause.name && !removedSpecifiers.has(clause.name)) parts.push(clause.name.text)
    const bindings = clause.namedBindings
    if (bindings && ts.isNamespaceImport(bindings) && !removedSpecifiers.has(bindings)) {
      parts.push(bindings.getText(source))
    } else if (bindings && ts.isNamedImports(bindings)) {
      const kept = bindings.elements.filter((element) => !removedSpecifiers.has(element))
      if (kept.length) parts.push('{ ' + kept.map((element) => element.getText(source)).join(', ') + ' }')
    }
    const text = parts.length
      ? 'import ' + parts.join(', ') + ' from ' + statement.moduleSpecifier.getText(source) + ';'
      : ''
    edits.push({ start: statement.getStart(source), end: statement.getEnd(), text })
  }
  return applyEdits(code, edits)
}

function hasUseServerDirective(source: ts.SourceFile) {
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false
    if (statement.expression.text === 'use server') return true
  }
  return false
}

/** The exports of a 'use server' module, or null for any other module. Parses the module once. */
export function serverActionExports(code: string, file: string) {
  if (!code.includes('use server')) return null
  const source = parseModule(code, file)
  return hasUseServerDirective(source) ? exportedNamesOf(source) : null
}

/** Names a module exports, for replacing a 'use server' module with client stubs. */
export function exportedNames(code: string, file: string) {
  return exportedNamesOf(parseModule(code, file))
}

function exportedNamesOf(source: ts.SourceFile) {
  const names = new Set<string>()
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) names.add('default')
    else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      isExported(statement)
    ) {
      names.add(isDefaultExport(statement) ? 'default' : statement.name?.text ?? 'default')
    } else if (ts.isVariableStatement(statement) && isExported(statement)) {
      for (const declaration of statement.declarationList.declarations) bindingNames(declaration.name).forEach((name) => names.add(name))
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) if (!element.isTypeOnly) names.add(element.name.text)
    }
  }
  return names
}

type Literal = string | number | boolean | null | undefined | Literal[] | { [key: string]: Literal }

/** Evaluates a literal expression such as a next/font options object. Returns undefined for anything dynamic. */
function literalValue(node: ts.Expression): Literal {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node.kind === ts.SyntaxKind.NullKeyword) return null
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return literalValue(node.expression)
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.map((element) => literalValue(element))
  if (ts.isObjectLiteralExpression(node)) {
    const out: Record<string, Literal> = {}
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) continue
      const key = property.name
      if (ts.isIdentifier(key) || ts.isStringLiteral(key)) out[key.text] = literalValue(property.initializer)
    }
    return out
  }
  return undefined
}

export interface FontDeclaration {
  /** 'local' for next/font/local, otherwise the next/font/google export name. */
  font: string
  options: Literal
  /** Whether the module reads `.variable` / `.className` of the font object. */
  usesVariable: boolean
  usesClassName: boolean
}

/** Finds module-level next/font calls, e.g. the fonts a root layout applies to <html> and <body>. */
export function fontDeclarations(code: string, file: string): FontDeclaration[] {
  if (!code.includes('next/font')) return []
  const source = parseModule(code, file)
  const callees = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const specifier = statement.moduleSpecifier.text
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly) continue
    if (specifier === 'next/font/local' && clause.name) callees.set(clause.name.text, 'local')
    if (specifier === 'next/font/google' && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        callees.set(element.name.text, (element.propertyName ?? element.name).text)
      }
    }
  }
  const fonts: FontDeclaration[] = []
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      const call = declaration.initializer
      if (!ts.isIdentifier(declaration.name) || !call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue
      const font = callees.get(call.expression.text)
      if (!font) continue
      const binding = declaration.name.text
      fonts.push({
        font,
        options: call.arguments[0] ? literalValue(call.arguments[0]) : {},
        usesVariable: new RegExp('\\b' + binding + '\\s*\\.\\s*variable\\b').test(code),
        usesClassName: new RegExp('\\b' + binding + '\\s*\\.\\s*(className|style)\\b').test(code),
      })
    }
  }
  return fonts
}
