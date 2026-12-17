import { readFile } from 'node:fs/promises'
import { inferUsage } from './prop-usage'
import { sampleValue } from './prop-samples'
import { propImports, importedSources, type ImportedSource } from './prop-imports'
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
  usageSample?: unknown
  itemSample?: unknown
  sample?: unknown
  inferred?: boolean
  defaultValue?: unknown
  min?: number
  max?: number
  step?: number
  itemKind?: 'string' | 'number'
  nullable?: boolean
}

export type PropSchemas = Record<string, PropField[]>

type ComponentSource = { fn: ts.FunctionLikeDeclaration; propsType?: ts.TypeNode; table: TypeTable }

type TypeTable = {
  functions: Map<string, ComponentSource>
  interfaces: Map<string, ts.InterfaceDeclaration>
  aliases: Map<string, ts.TypeAliasDeclaration>
  enums: Map<string, ts.EnumDeclaration>
  constValues: Map<string, unknown>
  components: Map<string, TypeSource>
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
        return isFunctionType(alias.type, scopes.get(alias) ?? table, seen)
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

type TypeSource = { node: ts.TypeNode; table: TypeTable }

function arrayElement(node: ts.TypeNode) {
  if (ts.isArrayTypeNode(node)) return node.elementType
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) &&
    (node.typeName.text === 'Array' || node.typeName.text === 'ReadonlyArray')) return node.typeArguments?.[0]
}

// Resolve literal property and array lookups such as Library['books'][number]
// without constructing a TypeScript project. Keep private names in the scope
// where the member was declared. Never guess between competing union arms.
function resolveSource(node: ts.TypeNode, table: TypeTable, depth = 0): TypeSource | undefined {
  if (depth >= 32) return
  if (ts.isParenthesizedTypeNode(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)) {
    return resolveSource(node.type, table, depth + 1)
  }
  if (ts.isTypeReferenceNode(node)) {
    const name = entityNameText(node.typeName)
    const alias = table.aliases.get(name)
    if (alias && !alias.typeParameters) return resolveSource(alias.type, scopes.get(alias) ?? table, depth + 1)
    if (name === 'NonNullable' && node.typeArguments?.[0]) {
      const inner = resolveSource(node.typeArguments[0], table, depth + 1)
      if (!inner || !ts.isUnionTypeNode(inner.node)) return inner
      const parts = inner.node.types.filter(part => !isNullish(part))
      return parts.length === 1 ? resolveSource(parts[0], inner.table, depth + 1) : undefined
    }
  }
  if (!ts.isIndexedAccessTypeNode(node)) return { node, table }
  const base = resolveSource(node.objectType, table, depth + 1)
  if (!base) return
  const key = literalOf(node.indexType)
  if (node.indexType.kind === ts.SyntaxKind.NumberKeyword || (key && ts.isNumericLiteral(key))) {
    const item = arrayElement(base.node)
    if (item) return resolveSource(item, base.table, depth + 1)
  }
  if (!key || !(ts.isStringLiteral(key) || ts.isNumericLiteral(key))) return
  const iface = ts.isTypeReferenceNode(base.node) && base.table.interfaces.get(entityNameText(base.node.typeName))
  const members = iface ? iface.members : ts.isTypeLiteralNode(base.node) ? base.node.members : undefined
  if (!members) return
  for (const member of members) {
    if (ts.isPropertySignature(member) && member.type && propNameText(member.name) === key.text) {
      return resolveSource(member.type, iface ? scopes.get(iface) ?? base.table : base.table, depth + 1)
    }
  }
}

interface ClassifiedType {
  sample?: unknown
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
    if (isBooleanType(node)) return { kind: 'boolean', sample: node.literal.kind === ts.SyntaxKind.TrueKeyword }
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
        return classifyType(alias.type, scopes.get(alias) ?? table, seen)
      }
    }
  }

  return { kind: 'json' }
}

/** string[] and number[] get a list of chips; any other array is edited as JSON. */
function arrayOf(element: ClassifiedType | null): ClassifiedType {
  if (element?.kind === 'string' || element?.kind === 'number') return { kind: 'array', itemKind: element.kind }
  return { kind: 'json', sample: [] }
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

// Keep AST nodes out of the serialized schema. Expand only required object
// fields, after defaults and utility types have been applied.
const objectSources = new WeakMap<PropField, TypeSource>()

// A callback cannot be supplied by JSON. Remember omitted required members
// while building a list item so a partial record is never offered as complete.
const runtimeMembers = new WeakMap<Map<string, PropField>, Set<string>>()
function requireRuntimeValue(fields: Map<string, PropField>, name: string) {
  let names = runtimeMembers.get(fields)
  if (!names) runtimeMembers.set(fields, names = new Set())
  names.add(name)
}

function objectSample(source: TypeSource | undefined, budget: { left: number }, depth = 0, listItem = false): unknown {
  if (!source || depth >= 3 || budget.left <= 0) return
  const fields = new Map<string, PropField>()
  // A nullable record or a discriminated union needs one coherent example.
  // Select a single branch for samples only. Never merge incompatible shapes.
  let { node, table } = source
  const seen = new Set<ts.TypeNode>()
  while (!seen.has(node)) {
    seen.add(node)
    if (ts.isParenthesizedTypeNode(node)) node = node.type
    else if (ts.isUnionTypeNode(node)) {
      // Preserve the absent path where the type allows omission. Expanding
      // every nullable child can also activate unrelated conditional UI.
      if (node.types.some(part => part.kind === ts.SyntaxKind.UndefinedKeyword)) return
      if (depth && node.types.some(isNull)) return
      // Imported unions can reference a sibling type we didn't load.
      // Prefer the first branch we can inspect over an opaque reference.
      const branch = node.types.find(part => !isNullish(part) && (
        !ts.isTypeReferenceNode(part) || table.aliases.has(entityNameText(part.typeName)) ||
        table.interfaces.has(entityNameText(part.typeName))
      )) ?? node.types.find(part => !isNullish(part))
      if (!branch) return
      node = branch
    } else if (ts.isTypeReferenceNode(node)) {
      const alias = table.aliases.get(entityNameText(node.typeName))
      if (!alias) break
      table = scopes.get(alias) ?? table
      node = alias.type
    } else break
  }
  collectMembersFromType(node, table, fields)
  if (listItem && runtimeMembers.has(fields)) return
  const entries: [string, unknown][] = []
  for (const child of fields.values()) {
    if (runtimeMembers.get(fields)?.has(child.name) || child.optional || child.defaultValue !== undefined || ['__proto__', 'prototype', 'constructor'].includes(child.name)) continue
    if (--budget.left < 0) {
      if (listItem) return
      break
    }
    const value = child.kind === 'json' && child.sample === undefined
      ? objectSample(objectSources.get(child), budget, depth + 1, listItem) : sampleValue(child)
    if (value !== undefined) entries.push([child.name, value])
    else if (listItem) {
      if (!child.nullable) return
      entries.push([child.name, null])
    }
  }
  if (entries.length) return Object.fromEntries(entries)
}

function importsNamed(node: ts.TypeNode, name: string, packages: string[]) {
  return node.getSourceFile().statements.some(stmt => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) ||
      !packages.includes(stmt.moduleSpecifier.text)) return false
    const bindings = stmt.importClause?.namedBindings
    return bindings && ts.isNamedImports(bindings) &&
      bindings.elements.some(el => el.name.text === name && (!el.propertyName || el.propertyName.text === name))
  })
}

// Only top-level, declared inputs can request a runtime stand-in. Never
// synthesize events, mutations or arbitrary code from a function signature.
function runtimeSample(name: string, node: ts.TypeNode) {
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) &&
      node.typeName.text === 'MotionValue' && node.typeArguments?.[0]?.kind === ts.SyntaxKind.NumberKeyword) {
    if (importsNamed(node, 'MotionValue', ['framer-motion', 'motion/react'])) return 'motion'
  }
  if (name === 'as' && (ts.isUnionTypeNode(node) ? node.types : [node]).some(part =>
    ts.isTypeQueryNode(part) && ts.isIdentifier(part.exprName) && part.exprName.text === 'DropdownMenu'
  ) && importsNamed(node, 'DropdownMenu', ['radix-ui'])) return 'dropdown'
  if (ts.isFunctionTypeNode(node)) {
    if (/^on[A-Z]/.test(name)) return
    if (node.type.kind === ts.SyntaxKind.BooleanKeyword) return 'predicate'
    if (node.type.kind === ts.SyntaxKind.StringKeyword && /^get[A-Z]/.test(name)) return 'label'
    if (!ts.isTypeReferenceNode(node.type) || !reactTextTypes.has(entityNameText(node.type.typeName).replace(/^React\./, ''))) return
    if (name === 'children' || /^render[A-Z]/.test(name)) return 'render'
    if (/icon/i.test(name) || /^[A-Z]/.test(name)) return 'component'
  }
  if (!ts.isTypeReferenceNode(node)) return
  switch (entityNameText(node.typeName).replace(/^React\./, '')) {
    case 'RefObject': case 'MutableRefObject': return 'ref'
    case 'Map': case 'ReadonlyMap': return 'map'
    case 'Set': case 'ReadonlySet': return 'set'
    case 'ComponentType': case 'FC': case 'FunctionComponent': return 'component'
    case 'ReactElement': case 'JSX.Element': return 'element'
  }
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
  const source = member.type && resolveSource(member.type, table)
  const runtime = source && !forceOptional && !member.questionToken && runtimeSample(name, source.node)
  const classified: ClassifiedType | null = runtime ? { kind: 'json', sample: { $showElement: 'sample:' + runtime } }
    : source ? classifyType(source.node, source.table) : classifyType(member.type, table)
  if (!classified) {
    if (!forceOptional && !member.questionToken) requireRuntimeValue(out, name)
    return
  }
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
  if (runtime) {
    requireRuntimeValue(out, name)
    raw.description ??= 'Preview sample · ' + runtime
  }
  const field = refineField(raw, classified.isReactNode)
  if (!field.optional && classified.sample !== undefined) field.sample = classified.sample
  if (field.kind === 'json' && member.type && !field.optional) {
    objectSources.set(field, source ?? { node: member.type, table })
  }
  out.set(name, field)
}

function collectMembersFromType(
  node: ts.TypeNode | undefined,
  table: TypeTable,
  out: Map<string, PropField>,
  forceOptional = false,
  seen = new Set<string>(),
) {
  if (!node) return
  if (ts.isIndexedAccessTypeNode(node) || (ts.isTypeReferenceNode(node) && entityNameText(node.typeName) === 'NonNullable')) {
    const source = resolveSource(node, table)
    if (source && source.node !== node) collectMembersFromType(source.node, source.table, out, forceOptional, seen)
    return
  }
  if (ts.isParenthesizedTypeNode(node)) {
    return collectMembersFromType(node.type, table, out, forceOptional, seen)
  }
  if (ts.isTypeLiteralNode(node)) {
    for (const member of node.members) {
      if (ts.isPropertySignature(member)) addPropertyMember(member, table, out, forceOptional)
      else if (ts.isMethodSignature(member) && !member.questionToken && !forceOptional) requireRuntimeValue(out, propNameText(member.name) ?? '')
    }
    return
  }
  if (ts.isUnionTypeNode(node)) {
    // A single sample must select one variant. Do not mix required props
    // from incompatible branches or turn a literal discriminator into text.
    const branch = node.types.find(part => !isNullish(part))
    if (branch) collectMembersFromType(branch, table, out, forceOptional, seen)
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
    if (/^ComponentProps(?:WithRef|WithoutRef)?$/.test(short) && args[0] &&
      ts.isTypeQueryNode(args[0]) && ts.isIdentifier(args[0].exprName)) {
      const source = table.components.get(args[0].exprName.text)
      if (!source) return
      // Private aliases such as Props can share a name across modules.
      const key = 'component:' + source.node.getSourceFile().fileName + ':' + source.node.pos
      if (seen.has(key)) return
      const next = source.table === table ? new Set(seen) : new Set([...seen].filter(k => k.startsWith('component:')))
      next.add(key)
      return collectMembersFromType(source.node, source.table, out, forceOptional, next)
    }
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
      const include = (key: string) => short === 'Pick' ? keys.has(key) : !keys.has(key)
      for (const [key, field] of sub) if (include(key)) out.set(key, field)
      for (const key of runtimeMembers.get(sub) ?? []) if (include(key)) requireRuntimeValue(out, key)
      return
    }
    if (seen.has(name)) return
    seen.add(name)
    const iface = table.interfaces.get(name)
    if (iface) {
      table = scopes.get(iface) ?? table
      for (const clause of iface.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
        for (const heritage of clause.types) {
          if (ts.isIdentifier(heritage.expression)) {
            const parent = table.interfaces.get(heritage.expression.text)
            if (parent) {
              collectMembersFromInterface(parent, scopes.get(parent) ?? table, out, forceOptional)
            }
          }
        }
      }
      collectMembersFromInterface(iface, table, out, forceOptional)
      return
    }
    const alias = table.aliases.get(name)
    if (alias) collectMembersFromType(alias.type, scopes.get(alias) ?? table, out, forceOptional, seen)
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
    else if (ts.isMethodSignature(member) && !member.questionToken && !forceOptional) requireRuntimeValue(out, propNameText(member.name) ?? '')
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
        if (element.initializer) {
          existing.optional = true
          delete existing.sample
        }
        if (lit.known) {
          existing.defaultValue = lit.value
          fields.set(name, refineField(existing))
        }
      } else if (!/^on[A-Z]/.test(name)) {
        if (lit.known) {
          fields.set(name, fieldFromDefault(name, lit.value, true))
        } else {
          fields.set(name, refineField({ name, kind: 'string', optional: Boolean(element.initializer), inferred: true }))
        }
      }
    }
  }

  const budget = { left: 64 }
  for (const field of fields.values()) {
    if (field.kind !== 'json' || field.optional || field.sample !== undefined) continue
    const value = objectSample(objectSources.get(field), budget)
    if (value !== undefined) field.sample = value
  }
  // Keep the empty-list default. A separate action can populate a list
  // without overwriting its current items or consuming other props' budget.
  for (const field of fields.values()) {
    if (!Array.isArray(field.sample) || field.optional || field.defaultValue !== undefined) continue
    const source = objectSources.get(field)
    if (!source) continue
    const item = arrayElement(source.node)
    if (!item) continue
    const remaining = { left: budget.left }
    const value = objectSample(resolveSource(item, source.table), remaining, 0, true)
    if (value !== undefined) {
      budget.left = remaining.left
      field.itemSample = value
    }
  }
  inferUsage(fn, fields, budget.left)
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

function componentReference(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return componentReference(expr.expression)
  }
  if (!ts.isCallExpression(expr) || !expr.arguments[0]) return
  const callee = expr.expression
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
  if (name === 'memo' || name === 'forwardRef') return componentReference(expr.arguments[0])
}

// A project may declare its own callable wrapper, e.g. type View<P> =
// { (props: P): ReactNode; title?: string }. Follow only a direct parameter
// binding. A generic argument alone need not describe the component props.
function callableProps(type: ts.TypeNode, table: TypeTable) {
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return
  const name = type.typeName.text
  const declaration = table.aliases.get(name) ?? table.interfaces.get(name)
  if (!declaration) return
  const body = ts.isTypeAliasDeclaration(declaration) ? declaration.type : declaration
  const signatures = ts.isFunctionTypeNode(body) ? [body] :
    ts.isTypeLiteralNode(body) || ts.isInterfaceDeclaration(body) ? body.members.filter(ts.isCallSignatureDeclaration) : []
  if (signatures.length !== 1 || signatures[0].typeParameters) return
  const props = signatures[0].parameters[0]?.type
  if (!props || !ts.isTypeReferenceNode(props) || !ts.isIdentifier(props.typeName) || props.typeArguments) return
  const parameter = props.typeName.text
  const index = declaration.typeParameters?.findIndex(p => p.name.text === parameter)
  if (index !== undefined && index >= 0) return type.typeArguments?.[index]
}

function collectDeclarations(sf: ts.SourceFile, table: TypeTable) {
  const aliases = new Map<string, string>()
  const annotations = new Map<string, ts.TypeNode>()
  function initializer(name: string, expr: ts.Expression, type?: ts.TypeNode) {
    const value = unwrapComponentInitializer(expr, type)
    if (value) {
      table.functions.set(name, { ...value, table })
      if (type && !value.propsType && !value.fn.parameters[0]?.type) annotations.set(name, type)
    } else {
      const target = componentReference(expr)
      if (target) aliases.set(name, target)
    }
  }
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt)) {
      const source = { fn: stmt, table }
      if (stmt.name) table.functions.set(stmt.name.text, source)
      if (isDefaultExport(stmt)) table.functions.set('default', source)
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      initializer('default', stmt.expression)
    } else if (ts.isInterfaceDeclaration(stmt)) table.interfaces.set(stmt.name.text, stmt)
    else if (ts.isTypeAliasDeclaration(stmt)) table.aliases.set(stmt.name.text, stmt)
    else if (ts.isEnumDeclaration(stmt)) table.enums.set(stmt.name.text, stmt)
    else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        initializer(decl.name.text, decl.initializer, decl.type)
        const lit = readLiteralExpression(decl.initializer)
        if (lit.known) table.constValues.set(decl.name.text, lit.value)
      }
    }
  }
  for (const [name, type] of annotations) table.functions.get(name)!.propsType = callableProps(type, table)
  // Resolve after collecting declarations so hoisted functions and chained
  // wrappers work. Removing each edge before following it bounds cycles.
  for (const name of aliases.keys()) {
    const chain: string[] = []
    let target = name
    while (aliases.has(target)) {
      chain.push(target)
      const next = aliases.get(target)!
      aliases.delete(target)
      target = next
    }
    const value = table.functions.get(target)
    if (value) for (const key of chain) table.functions.set(key, value)
  }
  for (const [name, source] of table.functions) {
    const node = source.fn.parameters[0]?.type ?? source.propsType
    if (node) table.components.set(name, { node, table: source.table })
  }
}

function extractFromSourceFile(sf: ts.SourceFile, table: TypeTable): PropSchemas {
  collectDeclarations(sf, table)
  const schemas: PropSchemas = {}
  const cache = new Map<ComponentSource, PropField[]>()
  function expose(name: string, local = name) {
    if (!isComponentExportName(name)) return
    const source = table.functions.get(local)
    if (!source) return
    let fields = cache.get(source)
    if (!fields) {
      fields = extractFromFunction(source.fn, source.propsType, source.table)
      cache.set(source, fields)
    }
    schemas[name] = fields
  }
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && isExported(stmt)) {
      if (isDefaultExport(stmt)) expose('default')
      else if (stmt.name) expose(stmt.name.text)
    } else if (ts.isVariableStatement(stmt) && isExported(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        const params = tanstackRouteParams(decl.initializer)
        if (params) schemas[decl.name.text] = params.map(({ name, required }) => ({ name, kind: 'string', optional: !required }))
        else expose(decl.name.text)
      }
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      expose('default')
    } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const spec of stmt.exportClause.elements) expose(spec.name.text, (spec.propertyName ?? spec.name).text)
    }
  }
  return schemas
}

const emptyTable = (): TypeTable => ({ functions: new Map(), interfaces: new Map(), aliases: new Map(), enums: new Map(), constValues: new Map(), components: new Map() })

export function extractPropsFromSource(source: string, fileName = 'component.tsx'): PropSchemas {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  return extractFromSourceFile(sf, emptyTable())
}

type Snapshot = { source: string; specifiers: ReturnType<typeof propImports>; imports: ImportedSource[]; schemas: PropSchemas }

// Resolve a declaration's helper types in its own file. Two different files
// may both call their private literal union Tone, for example.
const scopes = new WeakMap<ts.Node, TypeTable>()
function importDeclarations(item: ImportedSource, table: TypeTable) {
  const local = emptyTable()
  const kind = item.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(item.path, item.source, ts.ScriptTarget.Latest, true, kind)
  collectDeclarations(sf, local)
  const exported = new Map<string, string>()
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) exported.set(el.name.text, (el.propertyName ?? el.name).text)
    }
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      exported.set('default', ts.isIdentifier(stmt.expression) ? stmt.expression.text : 'default')
    }
    if (!isExported(stmt)) continue
    if (ts.isFunctionDeclaration(stmt)) {
      if (isDefaultExport(stmt)) exported.set('default', 'default')
      else if (stmt.name) exported.set(stmt.name.text, stmt.name.text)
    }
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) exported.set(stmt.name.text, stmt.name.text)
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) if (ts.isIdentifier(decl.name)) exported.set(decl.name.text, decl.name.text)
    }
  }
  for (const { name: external, local: binding } of item.bindings) {
    const name = exported.get(external)
    if (!name) continue
    const component = local.functions.get(name)
    if (component) table.functions.set(binding, component)
    const iface = local.interfaces.get(name)
    const alias = local.aliases.get(name)
    const enumeration = local.enums.get(name)
    if (iface) {
      scopes.set(iface, local)
      table.interfaces.set(binding, iface)
    }
    if (alias) {
      scopes.set(alias, local)
      table.aliases.set(binding, alias)
    }
    if (enumeration) table.enums.set(binding, enumeration)
    if (local.constValues.has(name)) table.constValues.set(binding, local.constValues.get(name))
  }
}

/**
 * Keep the last few schemas per server, never the much larger TypeScript syntax trees.
 * Compare actual source on each request so edits take effect before any watcher notification.
 */
export function createPropReader() {
  const recent = new Map<string, Snapshot>()
  return async (filePath: string, source: string, observe?: (paths: string[]) => void): Promise<PropSchemas> => {
    try {
      const previous = recent.get(filePath)
      const unchanged = previous?.source === source
      let sf: ts.SourceFile | undefined
      const parsed = () => sf ??= ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      const specifiers = unchanged ? previous.specifiers : propImports(parsed())
      const imports = await importedSources(filePath, specifiers, observe)
      if (unchanged && previous.imports.length === imports.length &&
        imports.every(({ path, source, bindings }, i) => path === previous.imports[i].path && source === previous.imports[i].source &&
          JSON.stringify(bindings) === JSON.stringify(previous.imports[i].bindings))) {
        return previous.schemas
      }
      const table = emptyTable()
      for (const item of imports) {
        try {
          importDeclarations(item, table)
        } catch {
          /* A broken import shouldn't hide the component's own props. */
        }
      }
      const schemas = extractFromSourceFile(parsed(), table)
      if (source.length + imports.reduce((sum, item) => sum + item.source.length, 0) <= 512_000) {
        recent.delete(filePath)
        if (recent.size >= 8) recent.delete(recent.keys().next().value!)
        recent.set(filePath, { source, specifiers, imports, schemas })
      }
      return schemas
    } catch {
      return {}
    }
  }
}

export async function extractPropsFromFile(filePath: string): Promise<PropSchemas> {
  const source = await readFile(filePath, 'utf8').catch(() => null)
  return source === null ? {} : createPropReader()(filePath, source)
}
