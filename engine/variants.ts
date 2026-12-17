import { readFile } from 'node:fs/promises'
import ts from 'typescript'

import type { Props } from './session'
import { isAuthMode, type AuthMode } from './stage'

/** One tile in a comparison: an export of the file, rendered with its own props on top of the session's. */
export interface Variant {
  id: string
  export: string | null
  props: Props
  caption: string | null
}

/** One of `--states`: a named set of props. */
export interface NamedState {
  name: string
  props: Props
}

/** What the person had on screen when they answered, so the agent can read "feels cramped" against it. */
export interface Viewing {
  /** Only the mode or fixture name, never the simulated user's data. */
  auth?: AuthMode
  /** Try's width setting. */
  device: 'desktop' | 'tablet' | 'phone'
  /** The resolved theme. */
  theme: 'light' | 'dark'
  /** The state every variant was showing, when each variant renders in each `--states` set; otherwise null. */
  state: string | null
}

/**
 * The person's answer: the variant to go with (or null for another round), anything they wrote, and what
 * they were looking at (null when the answer didn't come from the page).
 */
export interface Choice {
  go: string | null
  comment: string
  viewing: Viewing | null
}

/** What a variant's frame shows when it can't render: the error panel's title and the error message. */
export interface VariantError {
  title: string
  message: string
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** `--states '{"Default":{},"Loading":{"loading":true}}'`: named sets of props, in order. */
export function parseStates(value: string): NamedState[] {
  let states: unknown
  try {
    states = JSON.parse(value)
  } catch {
    throw new Error('--states expects a JSON object of named prop sets, e.g. \'{"Default":{},"Loading":{"loading":true}}\'.')
  }
  if (!isObject(states) || !Object.keys(states).length || Object.values(states).some((props) => !isObject(props))) {
    throw new Error('--states expects a JSON object of named prop sets, e.g. \'{"Default":{},"Loading":{"loading":true}}\'.')
  }
  return Object.entries(states).map(([name, props]) => ({ name, props: props as Props }))
}

/** Component-looking exports, in source order, captioned by the doc comment above each one. */
export async function readVariants(file: string): Promise<Variant[]> {
  return variantsFromSource(file, await readFile(file, 'utf8'))
}

// Some Pages Router files exist only to send a response or redirect.
// Keep conditional renders, effects and non-default UI exports discoverable.
function serverResponseOnly(source: ts.SourceFile) {
  const empty = new Set<string>()
  let serverProps = false
  let target: string | undefined
  let direct = false
  function returnsNull(body?: ts.ConciseBody): boolean {
    if (!body) return false
    if (ts.isBlock(body)) {
      const [stmt] = body.statements
      return body.statements.length === 1 && ts.isReturnStatement(stmt) && stmt.expression?.kind === ts.SyntaxKind.NullKeyword
    }
    return body.kind === ts.SyntaxKind.NullKeyword
  }
  for (const stmt of source.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue
        if (decl.name.text === 'getServerSideProps' && stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) serverProps = true
        const init = decl.initializer
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && returnsNull(init.body)) empty.add(decl.name.text)
      }
    } else if (ts.isFunctionDeclaration(stmt)) {
      if (stmt.name?.text === 'getServerSideProps' && stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) serverProps = true
      if (returnsNull(stmt.body)) {
        if (stmt.name) empty.add(stmt.name.text)
        if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) direct = true
      }
    } else if (ts.isExportAssignment(stmt)) {
      const expr = stmt.expression
      if (ts.isIdentifier(expr)) target = expr.text
      if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) direct = returnsNull(expr.body)
    }
  }
  return serverProps && (direct || (target && empty.has(target)))
}

// The tree lists browser components. Keep comparison and provider discovery
// independent, and keep named UI exports even in mixed server modules.
function excludedTreeExports(source: ts.SourceFile) {
  const excluded = new Set<string>()
  const contexts = new Set<string>()
  const factories = new Set(['createContext'])
  const namespaces = new Set(['React'])
  const file = source.fileName.replaceAll('\\', '/')
  if (/(?:^|\/)pages\//.test(file) && serverResponseOnly(source)) excluded.add('default')
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const pkg = stmt.moduleSpecifier.text
    const names = stmt.importClause?.namedBindings
    if (pkg === 'react') {
      if (stmt.importClause?.name) namespaces.add(stmt.importClause.name.text)
      if (names && ts.isNamespaceImport(names)) namespaces.add(names.name.text)
      if (names && ts.isNamedImports(names)) {
        for (const el of names.elements) if (el.propertyName?.text === 'createContext') factories.add(el.name.text)
      }
    }
    if (pkg === 'next/document' && /(?:^|\/)pages\/_document\.[jt]sx?$/.test(file)) excluded.add('default')
    if (pkg === 'next' && /(?:^|\/)pages\/api\//.test(file) && names && ts.isNamedImports(names) &&
      names.elements.some(el => /^NextApi(?:Request|Response|Handler)$/.test((el.propertyName ?? el.name).text))) {
      excluded.add('default')
    }
  }
  function context(expr: ts.Expression): boolean {
    if (ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr)) return context(expr.expression)
    if (ts.isIdentifier(expr)) return contexts.has(expr.text)
    if (!ts.isCallExpression(expr)) return false
    const callee = expr.expression
    if (ts.isIdentifier(callee)) return factories.has(callee.text)
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'createContext' &&
      ts.isIdentifier(callee.expression) && namespaces.has(callee.expression.text)
  }
  for (const stmt of source.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (decl.initializer && ts.isIdentifier(decl.name) && context(decl.initializer)) {
        contexts.add(decl.name.text)
        if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) excluded.add(decl.name.text)
      }
    }
  }
  for (const stmt of source.statements) {
    if (ts.isExportAssignment(stmt) && context(stmt.expression)) excluded.add('default')
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) if (contexts.has((el.propertyName ?? el.name).text)) excluded.add(el.name.text)
    }
  }
  return excluded
}

// Plain JavaScript projects mix UI, build scripts, utilities and browser
// entry points. Require render evidence on each local export individually.
function javascriptViews(source: ts.SourceFile) {
  const bindings = new Map<string, ts.Node>()
  const aliases = new Map<string, string>()
  const namespaces = new Set(['React'])
  const factories = new Set<string>()
  for (const stmt of source.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === 'react') {
      const clause = stmt.importClause
      if (clause?.name) namespaces.add(clause.name.text)
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) namespaces.add(named.name.text)
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) if ((el.propertyName ?? el.name).text === 'createElement') factories.add(el.name.text)
      }
    } else if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      if (stmt.name) bindings.set(stmt.name.text, stmt)
      if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) bindings.set('default', stmt)
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) bindings.set(decl.name.text, decl.initializer)
      }
    } else if (ts.isExportAssignment(stmt)) bindings.set('default', stmt.expression)
    else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        if (el.propertyName && ts.isIdentifier(el.propertyName)) aliases.set(el.name.text, el.propertyName.text)
      }
    }
  }

  function factory(fn: ts.Expression) {
    if (ts.isIdentifier(fn)) return factories.has(fn.text)
    return ts.isPropertyAccessExpression(fn) && fn.name.text === 'createElement' &&
      ts.isIdentifier(fn.expression) && namespaces.has(fn.expression.text)
  }

  // Only look at returned expressions. A bootstrap function may call
  // root.render(<App/>) but must never run as a component in a preview.
  function returnsView(body: ts.ConciseBody): boolean {
    const locals = new Map<string, ts.Expression>()
    function output(node: ts.Node): boolean {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true
      if (ts.isCallExpression(node) && factory(node.expression)) return true
      if (ts.isIdentifier(node)) {
        const value = locals.get(node.text)
        if (!value) return false
        locals.delete(node.text)
        return output(value)
      }
      return ts.forEachChild(node, child => output(child) || undefined) === true
    }
    function visit(node: ts.Node): boolean {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false
      if (ts.isReturnStatement(node)) return !!node.expression && output(node.expression)
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        locals.set(node.name.text, node.initializer)
      }
      return ts.forEachChild(node, child => visit(child) || undefined) === true
    }
    return ts.isBlock(body) ? visit(body) : output(body)
  }

  function component(node: ts.Node | undefined, seen: Set<ts.Node>): boolean {
    if (!node || seen.has(node)) return false
    seen.add(node)
    if (ts.isIdentifier(node)) return component(bindings.get(node.text), seen)
    if (ts.isParenthesizedExpression(node)) return component(node.expression, seen)
    if (ts.isCallExpression(node)) return !factory(node.expression) && node.arguments.some(arg => component(arg, seen))
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      return node.members.some(m => {
        if (!m.name || !ts.isIdentifier(m.name) || m.name.text !== 'render') return false
        if (ts.isPropertyDeclaration(m)) return component(m.initializer, seen)
        return ts.isMethodDeclaration(m) && !!m.body && returnsView(m.body)
      })
    }
    return (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
      !!node.body && returnsView(node.body)
  }
  return (name: string) => component(bindings.get(aliases.get(name) ?? name), new Set())
}

export function variantsFromSource(file: string, text: string, tree = false): Variant[] {
  if (!text.includes('export')) return []
  const js = tree && file.endsWith('.js')
  if (js && !/<[A-Za-z_$>]|createElement/.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, js ? ts.ScriptKind.JSX : ts.ScriptKind.TSX)
  const isView = js ? javascriptViews(source) : undefined
  const excluded = tree && /createContext|next\/document|NextApi|getServerSideProps/.test(text) ? excludedTreeExports(source) : undefined
  const variants: Variant[] = []
  const seen = new Set<string>()
  const add = (name: string, caption: string | null) => {
    if (seen.has(name) || excluded?.has(name) || (isView && !isView(name))) return
    seen.add(name)
    variants.push({ id: name, export: name, props: {}, caption })
  }
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
    const exported = modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)
    const isDefault = modifiers?.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword)
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && exported) {
      const name = isDefault ? 'default' : statement.name?.text
      if (name && (isDefault || isComponentName(name))) add(name, docComment(text, statement))
    } else if (ts.isVariableStatement(statement) && exported) {
      for (const declaration of statement.declarationList.declarations) {
        const name = ts.isIdentifier(declaration.name) ? declaration.name.text : ''
        // A, B and C are variants; COLORS and API_URL are constants unless they hold a function.
        if (isComponentName(name) && looksLikeComponent(declaration.initializer, !js && isConstantName(name))) {
          add(name, docComment(text, statement))
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      add('default', docComment(text, statement))
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      // `export { Nav as Current } from '../../src/Nav'` and `export { A, B as C }`. A re-export's value
      // can't be seen here, so names that read as constants are left out. `export *` isn't a variant.
      const elements = statement.exportClause.elements.filter((element) => !element.isTypeOnly)
      for (const element of elements) {
        const name = element.name.text
        // A doc comment above `export { A, B }` can't say which one it describes.
        if (name === 'default' || (isComponentName(name) && (js || !isConstantName(name)))) add(name, elements.length === 1 ? docComment(text, statement) : null)
      }
    }
  }
  return variants
}

const isComponentName = (name: string) => /^[A-Z]/.test(name)
/** COLORS and API_URL; a single capital such as A is a variant name. */
const isConstantName = (name: string) => name.length > 1 && name === name.toUpperCase()

/**
 * Functions and calls (memo, forwardRef, styled) can be components; objects, arrays and literals can't.
 * `functionsOnly` is for names that read as constants, where a call or alias is more likely a value.
 */
function looksLikeComponent(node: ts.Expression | undefined, functionsOnly = false): boolean {
  if (!node) return false
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return looksLikeComponent(node.expression, functionsOnly)
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node)) return true
  return !functionsOnly && (ts.isCallExpression(node) || ts.isIdentifier(node))
}

/** The text of the last `/** … *\/` comment directly above `node`, without its decoration or tags. */
function docComment(text: string, node: ts.Node): string | null {
  const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []
  const doc = ranges.filter((range) => text.startsWith('/**', range.pos)).at(-1)
  if (!doc) return null
  const body = text
    .slice(doc.pos + 3, doc.end - 2)
    .split('\n')
    .map((line) => line.replace(/^\s*\*?\s?/, '').trimEnd())
    .filter((line) => !line.startsWith('@'))
    .join('\n')
    .trim()
  return body || null
}

/**
 * Validates a choice sent from the compare view against the variants on screen and, when every variant
 * renders in each of them, the states.
 */
export function parseChoice(input: unknown, variants: Variant[], states: NamedState[] | null = null): Choice {
  if (!isObject(input)) throw new Error('A choice must be an object.')
  const ids = variants.map((variant) => variant.id)
  const { go = null, comment = '', viewing = null } = input
  if (go !== null && !ids.includes(go as string)) throw new Error('go must be one of: ' + ids.join(', ') + '.')
  if (typeof comment !== 'string' || comment.length > 8000) throw new Error('comment must be text.')
  const choice = { go: go as string | null, comment: comment.trim(), viewing: parseViewing(viewing, states) }
  if (!choice.go && !choice.comment) throw new Error('Pick a variant or say what to try next.')
  return choice
}

const devices = ['desktop', 'tablet', 'phone']

/** Validates what the person was looking at; optional, so an answer posted by hand needn't say. */
function parseViewing(input: unknown, states: NamedState[] | null): Viewing | null {
  if (input === null) return null
  if (!isObject(input)) throw new Error('viewing must be {device, theme, state} or null.')
  const { device, theme, state = null, auth } = input
  if (auth !== undefined && !isAuthMode(auth)) throw new Error('viewing.auth must be an auth mode or session name.')
  if (!devices.includes(device as string)) throw new Error('viewing.device must be desktop, tablet or phone.')
  if (theme !== 'light' && theme !== 'dark') throw new Error('viewing.theme must be light or dark.')
  const names = states?.map((candidate) => candidate.name) ?? []
  if (state !== null && !names.includes(state as string)) {
    throw new Error(names.length ? 'viewing.state must be one of: ' + names.join(', ') + '.' : 'viewing.state must be null: this comparison has no states.')
  }
  return { device: device as Viewing['device'], theme, state: state as string | null, ...(auth && auth !== 'auto' ? { auth } : {}) }
}

/** Validates a frame's report that a variant failed (or rendered, with error null). */
export function parseErrorReport(input: unknown, variants: Variant[]): { variant: string; error: VariantError | null } {
  if (!isObject(input)) throw new Error('An error report must be an object.')
  const { variant, error = null } = input
  if (!variants.some((candidate) => candidate.id === variant)) throw new Error('variant must be one of: ' + variants.map((candidate) => candidate.id).join(', ') + '.')
  return { variant: variant as string, error: parseFrameError(error) }
}

export function parseFrameError(error: unknown): VariantError | null {
  if (error === null) return null
  const text = (value: unknown) => typeof value === 'string' && value.length <= 8000
  if (!isObject(error) || !text(error.title) || !text(error.message)) throw new Error('error must be {title, message} or null.')
  return { title: error.title as string, message: error.message as string }
}
