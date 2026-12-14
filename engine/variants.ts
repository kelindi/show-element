import { readFile } from 'node:fs/promises'
import ts from 'typescript'

import type { Props } from './session'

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
  const text = await readFile(file, 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const variants: Variant[] = []
  const add = (name: string, caption: string | null) => {
    if (variants.some((variant) => variant.id === name)) return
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
        if (isComponentName(name) && looksLikeComponent(declaration.initializer, isConstantName(name))) {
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
        if (name === 'default' || (isComponentName(name) && !isConstantName(name))) add(name, elements.length === 1 ? docComment(text, statement) : null)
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
  const { device, theme, state = null } = input
  if (!devices.includes(device as string)) throw new Error('viewing.device must be desktop, tablet or phone.')
  if (theme !== 'light' && theme !== 'dark') throw new Error('viewing.theme must be light or dark.')
  const names = states?.map((candidate) => candidate.name) ?? []
  if (state !== null && !names.includes(state as string)) {
    throw new Error(names.length ? 'viewing.state must be one of: ' + names.join(', ') + '.' : 'viewing.state must be null: this comparison has no states.')
  }
  return { device: device as Viewing['device'], theme, state: state as string | null }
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
