import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { isDefaultExport, isExported } from './next-transforms'
import { tanstackRouteParams } from './tanstack'

export type PropKind =
  | 'string'
  | 'text'
  | 'number'
  | 'range'
  | 'boolean'
  | 'enum'
  | 'color'
  | 'array'
  | 'json'

export interface PropField {
  name: string
  kind: PropKind
  optional: boolean
  description?: string
  options?: Array<string | number>
  defaultValue?: unknown
  min?: number
  max?: number
  step?: number
  itemKind?: 'string' | 'number'
  nullable?: boolean
}

export type PropSchemas = Record<string, PropField[]>

type TypeTable = {
  interfaces: Map<string, ts.InterfaceDeclaration>
  aliases: Map<string, ts.TypeAliasDeclaration>
  enums: Map<string, ts.EnumDeclaration>
  constValues: Map<string, unknown>
}

const ignoredProps = new Set(['key', 'ref'])
const reactTextTypes = new Set(['ReactNode', 'ReactElement', 'ReactChild', 'ReactText', 'JSX.Element'])
const longTextName = /^(?:children|subtitle|description|summary|body|content|message|bio|notes?|text|caption|helperText)$/i
const colorName = /^(?:color|fill|stroke|tint|accent|bg|background)$|(?:Color|Bg|Background|Tint)$/
const hexColorPattern = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

function propNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text
  return null
}

function entityNameText(name: ts.EntityName): string {
  if (ts.isIdentifier(name)) return name.text
  return entityNameText(name.left) + '.' + name.right.text
}

function readLiteralExpression(expr: ts.Expression | undefined): { known: boolean; value?: unknown } {
  if (!expr) return { known: false }
  if (ts.isParenthesizedExpression(expr)) return readLiteralExpression(expr.expression)
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) return readLiteralExpression(expr.expression)
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return { known: true, value: expr.text }
  if (ts.isNumericLiteral(expr)) return { known: true, value: Number(expr.text) }
  if (
    ts.isPrefixUnaryExpression(expr) &&
    expr.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expr.operand)
  ) {
    return { known: true, value: -Number(expr.operand.text) }
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return { known: true, value: true }
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return { known: true, value: false }
  if (expr.kind === ts.SyntaxKind.NullKeyword) return { known: true, value: null }
  if (ts.isArrayLiteralExpression(expr)) {
    const items: unknown[] = []
    for (const el of expr.elements) {
      if (ts.isSpreadElement(el)) return { known: false }
      const item = readLiteralExpression(el)
      if (!item.known) return { known: false }
      items.push(item.value)
    }
    return { known: true, value: items }
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const obj: Record<string, unknown> = {}
    for (const prop of expr.properties) {
      if (!ts.isPropertyAssignment(prop)) return { known: false }
      const key = propNameText(prop.name)
      if (!key) return { known: false }
      const val = readLiteralExpression(prop.initializer)
      if (!val.known) return { known: false }
      obj[key] = val.value
    }
    return { known: true, value: obj }
  }
  return { known: false }
}

function readJsDoc(node: ts.Node): Pick<PropField, 'description' | 'min' | 'max' | 'step' | 'defaultValue'> {
  const docs = ts.getJSDocCommentsAndTags(node)
  let description: string | undefined
  let min: number | undefined
  let max: number | undefined
  let step: number | undefined
  let defaultValue: unknown

  for (const doc of docs) {
    if (ts.isJSDoc(doc)) {
      if (!description && typeof doc.comment === 'string') {
        const clean = doc.comment.trim()
        if (clean) description = clean
      }
      for (const tag of doc.tags ?? []) {
        const tagName = tag.tagName.text.toLowerCase()
        const raw = typeof tag.comment === 'string' ? tag.comment.trim() : ''
        if (!raw) continue
        if (tagName === 'min' && Number.isFinite(Number(raw))) min = Number(raw)
        else if (tagName === 'max' && Number.isFinite(Number(raw))) max = Number(raw)
        else if (tagName === 'step' && Number.isFinite(Number(raw))) step = Number(raw)
        else if (tagName === 'default' && defaultValue === undefined) {
          try {
            defaultValue = JSON.parse(raw)
          } catch {
            defaultValue = raw.replace(/^['"`]|['"`]$/g, '')
          }
        }
      }
    }
  }

  return { description, min, max, step, defaultValue }
}

const literalOf = (part: ts.TypeNode) => (ts.isLiteralTypeNode(part) ? part.literal : null)
const isNull = (part: ts.TypeNode) => literalOf(part)?.kind === ts.SyntaxKind.NullKeyword
const isNullish = (part: ts.TypeNode) => part.kind === ts.SyntaxKind.UndefinedKeyword || isNull(part)
const isBooleanType = (part: ts.TypeNode) =>
  part.kind === ts.SyntaxKind.BooleanKeyword ||
  literalOf(part)?.kind === ts.SyntaxKind.TrueKeyword ||
  literalOf(part)?.kind === ts.SyntaxKind.FalseKeyword

function isFunctionType(node: ts.TypeNode, table: TypeTable, seen: Set<string>): boolean {
  if (ts.isParenthesizedTypeNode(node)) return isFunctionType(node.type, table, seen)
  if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) return true
  if (ts.isUnionTypeNode(node)) {
    const nonNullish = node.types.filter((part) => !isNullish(part))
    return nonNullish.length > 0 && nonNullish.every((part) => isFunctionType(part, table, seen))
  }
  if (ts.isTypeReferenceNode(node)) {
    const name = entityNameText(node.typeName)
    const short = name.split('.').at(-1) ?? name
    if (short === 'Function' || short.endsWith('EventHandler') || short === 'Dispatch') return true
    if (!seen.has(name)) {
      const alias = table.aliases.get(name)
      if (alias) {
        seen.add(name)
        return isFunctionType(alias.type, table, seen)
      }
    }
  }
  return false
}

function enumOptions(decl: ts.EnumDeclaration): Array<string | number> {
  const options: Array<string | number> = []
  let nextNum = 0
  for (const member of decl.members) {
    if (member.initializer) {
      const lit = readLiteralExpression(member.initializer)
      if (typeof lit.value === 'string') {
        options.push(lit.value)
        continue
      }
      if (typeof lit.value === 'number') {
        options.push(lit.value)
        nextNum = lit.value + 1
        continue
      }
    }
    options.push(nextNum++)
  }
  return options
}

interface ClassifiedType {
  kind: PropKind
  options?: Array<string | number>
  itemKind?: 'string' | 'number'
  nullable?: boolean
  isReactNode?: boolean
}

function classifyType(
  node: ts.TypeNode | undefined,
  table: TypeTable,
  seen = new Set<string>(),
): ClassifiedType | null {
  if (!node) return null
  if (ts.isParenthesizedTypeNode(node)) return classifyType(node.type, table, seen)
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return classifyType(node.type, table, seen)
  }
  if (isFunctionType(node, table, new Set(seen))) return null

  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return { kind: 'string' }
    case ts.SyntaxKind.NumberKeyword:
      return { kind: 'number' }
    case ts.SyntaxKind.BooleanKeyword:
      return { kind: 'boolean' }
  }

  if (ts.isArrayTypeNode(node)) return arrayOf(classifyType(node.elementType, table, seen))

  // Handle `(typeof CONST_ARRAY)[number]` pattern.
  if (ts.isIndexedAccessTypeNode(node) && node.indexType.kind === ts.SyntaxKind.NumberKeyword) {
    let obj: ts.TypeNode = node.objectType
    while (ts.isParenthesizedTypeNode(obj)) obj = obj.type
    if (ts.isTypeQueryNode(obj) && ts.isIdentifier(obj.exprName)) {
      const val = table.constValues.get(obj.exprName.text)
      if (Array.isArray(val) && val.length > 0 && val.every((v) => typeof v === 'string' || typeof v === 'number')) {
        return { kind: 'enum', options: [...new Set(val as Array<string | number>)] }
      }
    }
  }

  if (ts.isLiteralTypeNode(node)) {
    if (ts.isStringLiteral(node.literal)) return { kind: 'enum', options: [node.literal.text] }
    if (ts.isNumericLiteral(node.literal)) return { kind: 'enum', options: [Number(node.literal.text)] }
    if (
      ts.isPrefixUnaryExpression(node.literal) &&
      node.literal.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.literal.operand)
    ) {
      return { kind: 'enum', options: [-Number(node.literal.operand.text)] }
    }
    if (isBooleanType(node)) return { kind: 'boolean' }
  }

  if (ts.isUnionTypeNode(node)) {
    const nullable = node.types.some(isNull)
    const parts = node.types.filter((part) => !isNullish(part))
    if (!parts.length) return { kind: 'json', nullable }
    if (parts.length === 1) {
      const inner = classifyType(parts[0], table, seen)
      return inner ? { ...inner, ...(nullable ? { nullable: true } : {}) } : null
    }

    const extra = nullable ? { nullable: true } : {}
    const literals = parts.map(literalOf)
    if (literals.every((literal) => literal && ts.isStringLiteral(literal))) {
      return { kind: 'enum', options: [...new Set(literals.map((literal) => (literal as ts.StringLiteral).text))], ...extra }
    }
    if (literals.every((literal) => literal && ts.isNumericLiteral(literal))) {
      return { kind: 'enum', options: [...new Set(literals.map((literal) => Number((literal as ts.NumericLiteral).text)))], ...extra }
    }
    if (parts.every(isBooleanType)) return { kind: 'boolean', ...extra }
    const isNumber = (part: ts.TypeNode, index: number) =>
      part.kind === ts.SyntaxKind.NumberKeyword || Boolean(literals[index] && ts.isNumericLiteral(literals[index]))
    if (parts.every(isNumber)) return { kind: 'number', ...extra }
    if (parts.every((part) => classifyType(part, table, seen)?.kind === 'string')) {
      return { kind: 'string', ...extra }
    }
    return { kind: 'json', ...extra }
  }

  if (ts.isTypeReferenceNode(node)) {
    const full = entityNameText(node.typeName)
    const short = full.split('.').at(-1) ?? full
    if (reactTextTypes.has(full) || reactTextTypes.has(short)) {
      return { kind: 'text', isReactNode: true }
    }
    if ((short === 'Array' || short === 'ReadonlyArray') && node.typeArguments?.[0]) {
      return arrayOf(classifyType(node.typeArguments[0], table, seen))
    }
    const enumDecl = table.enums.get(full) ?? table.enums.get(short)
    if (enumDecl) {
      const options = enumOptions(enumDecl)
      if (options.length) return { kind: 'enum', options }
    }
    if (!seen.has(full)) {
      const alias = table.aliases.get(full)
      if (alias) {
        seen.add(full)
        return classifyType(alias.type, table, seen)
      }
    }
  }

  return { kind: 'json' }
}

/** string[] and number[] get a list of chips; any other array is edited as JSON. */
function arrayOf(element: ClassifiedType | null): ClassifiedType {
  if (element?.kind === 'string' || element?.kind === 'number') return { kind: 'array', itemKind: element.kind }
  return { kind: 'json' }
}

function refineField(field: PropField, isReactNode = false): PropField {
  const next: PropField = { ...field }

  if (next.kind === 'string' || next.kind === 'text') {
    const def = next.defaultValue
    if (
      !isReactNode &&
      ((typeof def === 'string' && hexColorPattern.test(def)) ||
        (colorName.test(next.name) && next.name !== 'colorScheme'))
    ) {
      next.kind = 'color'
    } else if (
      isReactNode ||
      longTextName.test(next.name) ||
      (typeof def === 'string' && (def.length > 36 || def.includes('\n')))
    ) {
      next.kind = 'text'
    } else {
      next.kind = 'string'
    }
  } else if (next.kind === 'number' || next.kind === 'range') {
    if (next.min !== undefined && next.max !== undefined) {
      next.kind = 'range'
      if (next.step === undefined) next.step = next.max - next.min <= 2 ? 0.05 : 1
    } else if (/^(?:opacity|alpha)$/i.test(next.name)) {
      next.kind = 'range'
      next.min = 0
      next.max = 1
      next.step = next.step ?? 0.05
    } else if (/^(?:progress|percent|percentage|completion|volume)$/i.test(next.name)) {
      next.kind = 'range'
      next.min = 0
      next.max = 100
      next.step = next.step ?? 1
    }
  }

  return next
}

function addPropertyMember(
  member: ts.PropertySignature,
  table: TypeTable,
  out: Map<string, PropField>,
  forceOptional: boolean,
) {
  if (!member.name) return
  const name = propNameText(member.name)
  if (!name || ignoredProps.has(name)) return
  const classified = classifyType(member.type, table)
  if (!classified) return
  const doc = readJsDoc(member)
  const raw: PropField = {
    name,
    kind: classified.kind,
    optional: forceOptional || Boolean(member.questionToken),
    ...(doc.description ? { description: doc.description } : {}),
    ...(classified.options ? { options: classified.options } : {}),
    ...(classified.itemKind ? { itemKind: classified.itemKind } : {}),
    ...(classified.nullable ? { nullable: true } : {}),
    ...(doc.min !== undefined ? { min: doc.min } : {}),
    ...(doc.max !== undefined ? { max: doc.max } : {}),
    ...(doc.step !== undefined ? { step: doc.step } : {}),
    ...(doc.defaultValue !== undefined ? { defaultValue: doc.defaultValue } : {}),
  }
  out.set(name, refineField(raw, classified.isReactNode))
}

function collectMembersFromType(
  node: ts.TypeNode | undefined,
  table: TypeTable,
  out: Map<string, PropField>,
  forceOptional = false,
  seen = new Set<string>(),
) {
  if (!node) return
  if (ts.isParenthesizedTypeNode(node)) {
    return collectMembersFromType(node.type, table, out, forceOptional, seen)
  }
  if (ts.isTypeLiteralNode(node)) {
    for (const member of node.members) {
      if (ts.isPropertySignature(member)) addPropertyMember(member, table, out, forceOptional)
    }
    return
  }
  if (ts.isIntersectionTypeNode(node)) {
    for (const part of node.types) collectMembersFromType(part, table, out, forceOptional, seen)
    return
  }
  if (ts.isTypeReferenceNode(node)) {
    const name = entityNameText(node.typeName)
    const short = name.split('.').at(-1) ?? name
    const args = node.typeArguments ?? []
    if (short === 'PropsWithChildren') {
      if (args[0]) collectMembersFromType(args[0], table, out, forceOptional, seen)
      if (!out.has('children')) {
        out.set('children', { name: 'children', kind: 'text', optional: true })
      }
      return
    }
    if (short === 'Partial' && args[0]) {
      return collectMembersFromType(args[0], table, out, true, seen)
    }
    if ((short === 'Required' || short === 'Readonly') && args[0]) {
      return collectMembersFromType(args[0], table, out, short === 'Required' ? false : forceOptional, seen)
    }
    if ((short === 'Pick' || short === 'Omit') && args[0] && args[1]) {
      const sub = new Map<string, PropField>()
      collectMembersFromType(args[0], table, sub, forceOptional, seen)
      const keys = extractStringKeys(args[1])
      for (const [key, field] of sub) {
        if (short === 'Pick' ? keys.has(key) : !keys.has(key)) out.set(key, field)
      }
      return
    }
    if (seen.has(name)) return
    seen.add(name)
    const iface = table.interfaces.get(name)
    if (iface) {
      for (const clause of iface.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
        for (const heritage of clause.types) {
          if (ts.isIdentifier(heritage.expression)) {
            const parent = table.interfaces.get(heritage.expression.text)
            if (parent) {
              collectMembersFromInterface(parent, table, out, forceOptional)
            }
          }
        }
      }
      collectMembersFromInterface(iface, table, out, forceOptional)
      return
    }
    const alias = table.aliases.get(name)
    if (alias) collectMembersFromType(alias.type, table, out, forceOptional, seen)
  }
}

function collectMembersFromInterface(
  iface: ts.InterfaceDeclaration,
  table: TypeTable,
  out: Map<string, PropField>,
  forceOptional: boolean,
) {
  for (const member of iface.members) {
    if (ts.isPropertySignature(member)) addPropertyMember(member, table, out, forceOptional)
  }
}

function extractStringKeys(node: ts.TypeNode): Set<string> {
  const keys = new Set<string>()
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) keys.add(node.literal.text)
  else if (ts.isUnionTypeNode(node)) {
    for (const part of node.types) {
      for (const key of extractStringKeys(part)) keys.add(key)
    }
  }
  return keys
}

function fieldFromDefault(name: string, value: unknown, optional: boolean): PropField {
  if (typeof value === 'boolean') return { name, kind: 'boolean', optional, defaultValue: value }
  if (typeof value === 'number') return refineField({ name, kind: 'number', optional, defaultValue: value })
  if (typeof value === 'string') return refineField({ name, kind: 'string', optional, defaultValue: value })
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((v) => typeof v === 'string')) {
      return { name, kind: 'array', itemKind: 'string', optional, defaultValue: value }
    }
    if (value.length > 0 && value.every((v) => typeof v === 'number')) {
      return { name, kind: 'array', itemKind: 'number', optional, defaultValue: value }
    }
  }
  return { name, kind: 'json', optional, defaultValue: value }
}

function extractFromFunction(
  fn: ts.FunctionLikeDeclaration,
  explicitPropsType: ts.TypeNode | undefined,
  table: TypeTable,
): PropField[] {
  const fields = new Map<string, PropField>()
  const param = fn.parameters[0]
  const propsType = param?.type ?? explicitPropsType
  if (propsType) collectMembersFromType(propsType, table, fields)

  if (param && ts.isObjectBindingPattern(param.name)) {
    for (const element of param.name.elements) {
      if (element.dotDotDotToken) continue
      const keyNode = element.propertyName ?? element.name
      const name = ts.isIdentifier(keyNode)
        ? keyNode.text
        : ts.isStringLiteral(keyNode)
          ? keyNode.text
          : null
      if (!name || ignoredProps.has(name)) continue
      const lit = readLiteralExpression(element.initializer)
      const existing = fields.get(name)
      if (existing) {
        if (lit.known) {
          existing.defaultValue = lit.value
          existing.optional = true
          fields.set(name, refineField(existing))
        }
      } else if (!/^on[A-Z]/.test(name)) {
        if (lit.known) {
          fields.set(name, fieldFromDefault(name, lit.value, true))
        } else {
          fields.set(name, refineField({ name, kind: 'string', optional: Boolean(element.initializer) }))
        }
      }
    }
  }

  return [...fields.values()]
}

function unwrapComponentInitializer(
  expr: ts.Expression,
  varType?: ts.TypeNode,
): { fn: ts.FunctionLikeDeclaration; propsType?: ts.TypeNode } | null {
  if (ts.isParenthesizedExpression(expr)) return unwrapComponentInitializer(expr.expression, varType)
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return unwrapComponentInitializer(expr.expression, varType)
  }
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    let propsType: ts.TypeNode | undefined
    if (varType && ts.isTypeReferenceNode(varType)) {
      const name = entityNameText(varType.typeName).split('.').at(-1)
      if (name === 'FC' || name === 'FunctionComponent') propsType = varType.typeArguments?.[0]
    }
    return { fn: expr, propsType }
  }
  if (ts.isCallExpression(expr)) {
    const callee = ts.isIdentifier(expr.expression)
      ? expr.expression.text
      : ts.isPropertyAccessExpression(expr.expression)
        ? expr.expression.name.text
        : ''
    if (callee === 'memo' && expr.arguments[0]) {
      return unwrapComponentInitializer(expr.arguments[0], varType)
    }
    if (callee === 'forwardRef' && expr.arguments[0]) {
      const propsType = expr.typeArguments?.[1]
      const inner = unwrapComponentInitializer(expr.arguments[0], propsType ? undefined : varType)
      return inner ? { fn: inner.fn, propsType: propsType ?? inner.propsType } : null
    }
  }
  return null
}

function isComponentExportName(name: string) {
  return name === 'default' || /^[A-Z]/.test(name)
}

function collectDeclarations(sf: ts.SourceFile, table: TypeTable) {
  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt)) table.interfaces.set(stmt.name.text, stmt)
    else if (ts.isTypeAliasDeclaration(stmt)) table.aliases.set(stmt.name.text, stmt)
    else if (ts.isEnumDeclaration(stmt)) table.enums.set(stmt.name.text, stmt)
    else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        const lit = readLiteralExpression(decl.initializer)
        if (lit.known) table.constValues.set(decl.name.text, lit.value)
      }
    }
  }
}

function extractFromSourceFile(sf: ts.SourceFile, table: TypeTable): PropSchemas {
  collectDeclarations(sf, table)
  const locals = new Map<string, PropField[]>()
  const schemas: PropSchemas = {}

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt)) {
      const fields = extractFromFunction(stmt, undefined, table)
      if (stmt.name) locals.set(stmt.name.text, fields)
      if (isExported(stmt)) {
        const exportName = isDefaultExport(stmt) ? 'default' : stmt.name?.text
        if (exportName && isComponentExportName(exportName)) schemas[exportName] = fields
      }
    } else if (ts.isVariableStatement(stmt)) {
      const exported = isExported(stmt)
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        // A TanStack route previews as its page; the props are the URL's path params.
        const params = tanstackRouteParams(decl.initializer)
        if (params) {
          if (exported) schemas[decl.name.text] = params.map(({ name, required }) => ({ name, kind: 'string', optional: !required }))
          continue
        }
        const unwrapped = unwrapComponentInitializer(decl.initializer, decl.type)
        if (!unwrapped) continue
        const fields = extractFromFunction(unwrapped.fn, unwrapped.propsType, table)
        locals.set(decl.name.text, fields)
        if (exported && isComponentExportName(decl.name.text)) {
          schemas[decl.name.text] = fields
        }
      }
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      if (ts.isIdentifier(stmt.expression) && locals.has(stmt.expression.text)) {
        schemas.default = locals.get(stmt.expression.text)!
      } else {
        const unwrapped = unwrapComponentInitializer(stmt.expression)
        if (unwrapped) schemas.default = extractFromFunction(unwrapped.fn, unwrapped.propsType, table)
      }
    } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const spec of stmt.exportClause.elements) {
        const localName = (spec.propertyName ?? spec.name).text
        const exportName = spec.name.text
        if (locals.has(localName) && isComponentExportName(exportName)) {
          schemas[exportName] = locals.get(localName)!
        }
      }
    }
  }

  return schemas
}

function resolveRelativeTsFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [base, base + '.ts', base + '.tsx', resolve(base, 'index.ts'), resolve(base, 'index.tsx')]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

const emptyTable = (): TypeTable => ({ interfaces: new Map(), aliases: new Map(), enums: new Map(), constValues: new Map() })

export function extractPropsFromSource(source: string, fileName = 'component.tsx'): PropSchemas {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  return extractFromSourceFile(sf, emptyTable())
}

export async function extractPropsFromFile(filePath: string): Promise<PropSchemas> {
  try {
    const source = await readFile(filePath, 'utf8')
    const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const table = emptyTable()

    // Load 1-level relative type/const imports so components importing shared prop types still work.
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
      const target = resolveRelativeTsFile(filePath, stmt.moduleSpecifier.text)
      if (!target) continue
      try {
        const kind = target.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
        collectDeclarations(ts.createSourceFile(target, await readFile(target, 'utf8'), ts.ScriptTarget.Latest, true, kind), table)
      } catch {
        /* Skip unreadable imported files. */
      }
    }

    return extractFromSourceFile(sf, table)
  } catch {
    return {}
  }
}
