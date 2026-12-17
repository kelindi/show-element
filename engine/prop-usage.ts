import ts from 'typescript'
import type { PropField } from './props'
import { sampleValue } from './prop-samples'

// This is an explicit fallback for opaque types, separate from Fill samples.
// Do not manufacture destinations, credentials, callbacks or prototype keys.
const skip = /^(?:__proto__|prototype|constructor|ref|key|src|srcset|href|action|style|className|authorization|cookie|headers|host|origin|path|endpoint|to)$|(?:url|uri|href|src|path|endpoint)$|password|token|secret|apiKey|accessKey|credential|cookie|sessionId|authHeader/i
const listMethod = /^(?:map|some|every|find|findIndex|filter|flat|flatMap|forEach|reduce|join|sort|at)$/
const stringMethod = /^(?:trim|toLowerCase|toUpperCase|replace|split|startsWith|endsWith|substring)$/

function leaf(name: string) {
  if (/^(?:is|has|can|should)[A-Z]|^(?:disabled|enabled|active|checked|loading)$/.test(name)) return false
  if (/^(?:count|index|order|duration|width|height|rank|size|total)$|(?:Count|Index|Duration|Seconds|Timestamp)$/.test(name)) {
    return sampleValue({ name, kind: 'number', optional: false })
  }
  if (/^(?:items|rows|columns|steps|groups|tags|users|options|entries|members|children|people|records|results|files|events|comments|messages|participants|permissions|roles|values|ids)$|(?:Items|Rows|Columns|Steps|Groups|Tags|Users|Options|Entries|Members|People|Records|Results|Files|Events|Comments|Messages|Participants|Permissions|Roles|Values|Ids)$/.test(name)) return []
  if (name === 'firstName') return 'Sam'
  if (name === 'lastName') return 'Rivera'
  if (name === 'domain') return 'example.com'
  if (/Date$/.test(name)) return '2026-01-15'
  if (/^(?:id|name|title|description|label|text|body|content|email|date|timestamp|author|summary|message|status|type|value|displayName|fullName)$|(?:Id|Name|Title|Label|At)$/.test(name)) {
    return sampleValue({ name, kind: 'string', optional: false })
  }
}

type Shape = { children: Map<string, Shape>; value?: unknown }
function example(shape: Shape): unknown {
  if (!shape.children.size) return shape.value
  const entries = []
  for (const [key, child] of shape.children) {
    const value = example(child)
    if (value !== undefined) entries.push([key, value])
  }
  return entries.length ? Object.fromEntries(entries) : shape.value
}

function shadows(name: ts.BindingName, roots: Map<string, string>): boolean {
  return ts.isIdentifier(name) ? roots.has(name.text)
    : name.elements.some(e => ts.isBindingElement(e) && shadows(e.name, roots))
}

/** Read only syntactic accesses rooted at the first parameter. No evaluation,
 * data fetching, or project-wide type checking. */
export function inferUsage(fn: ts.FunctionLikeDeclaration, fields: Map<string, PropField>, budget: number) {
  const param = fn.parameters[0]
  if (!fn.body || !param || budget <= 0) return
  const candidates = new Set([...fields.values()].filter(f =>
    (f.kind === 'json' || f.inferred) && !f.optional && f.defaultValue === undefined && f.sample === undefined && !skip.test(f.name)
  ).map(f => f.name))
  if (!candidates.size) return
  const roots = new Map<string, string>()
  if (ts.isIdentifier(param.name)) roots.set(param.name.text, '')
  else if (ts.isObjectBindingPattern(param.name)) {
    for (const binding of param.name.elements) {
      const key = binding.propertyName ?? binding.name
      if (!ts.isIdentifier(binding.name) || !ts.isIdentifier(key) || binding.dotDotDotToken || binding.initializer) continue
      if (candidates.has(key.text)) roots.set(binding.name.text, key.text)
    }
  }
  if (!roots.size) return
  const shapes = new Map<string, Shape>()
  function record(path: string[], method?: string) {
    const [name, ...keys] = path
    if (!candidates.has(name) || keys.length > 3 || keys.some(key => skip.test(key)) || budget <= 0) return
    const last = path.at(-1)!
    let value: unknown
    if (!method && keys.length) value = leaf(last)
    else if (method && listMethod.test(method)) value = []
    else if (method && stringMethod.test(method)) value = sampleValue({ name: last, kind: 'string', optional: false })
    else if (method === 'length' && /(?:[^s]s|List|Data|people)$/.test(last)) value = []
    if (value === undefined) return
    let shape: Shape = shapes.get(name) ?? { children: new Map() }
    shapes.set(name, shape)
    for (const key of keys) {
      let child: Shape | undefined = shape.children.get(key)
      if (!child) {
        if (--budget < 0) return
        shape.children.set(key, child = { children: new Map() })
      }
      shape = child
    }
    if (method || shape.value === undefined) shape.value = value
  }
  function read(id: ts.Identifier, root: string) {
    const path = root ? [root] : []
    let node: ts.Expression = id
    while (node.parent && path.length <= 4) {
      const parent: ts.Node = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) path.push(parent.name.text)
      else if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteral(parent.argumentExpression)) path.push(parent.argumentExpression.text)
      else if (!ts.isNonNullExpression(parent) && !ts.isParenthesizedExpression(parent)) break
      node = parent
    }
    const parent = node.parent
    if (ts.isCallExpression(parent) && parent.expression === node) {
      const method = path.pop()
      if (method) record(path, method)
    } else if (path.at(-1) === 'length') {
      record(path.slice(0, -1), 'length')
    } else if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isObjectBindingPattern(parent.name)) {
      for (const binding of parent.name.elements) {
        const key = binding.propertyName ?? binding.name
        if (!binding.initializer && !binding.dotDotDotToken && ts.isIdentifier(key)) record([...path, key.text])
      }
    } else if (path.length > 1) {
      if (ts.isBinaryExpression(parent) && parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return
      record(path)
    }
  }
  function visit(node: ts.Node) {
    if (budget <= 0 || ts.isTypeNode(node) || ts.isClassLike(node)) return
    if (ts.isFunctionLike(node) && node.parameters.some(p => shadows(p.name, roots))) return
    if (ts.isCatchClause(node) && node.variableDeclaration && shadows(node.variableDeclaration.name, roots)) return
    if (ts.isBlock(node) && node.statements.some(s => ts.isVariableStatement(s) &&
      s.declarationList.declarations.some(d => shadows(d.name, roots)))) return
    if (ts.isIdentifier(node)) {
      const root = roots.get(node.text)
      if (root !== undefined && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) read(node, root)
    } else ts.forEachChild(node, visit)
  }
  visit(fn.body)
  for (const [name, shape] of shapes) {
    const value = example(shape)
    if (value === undefined) continue
    const field = fields.get(name)!
    field.kind = 'json'
    field.usageSample = value
  }
}
