import type { PropField, PropSchemas } from '../../../engine/props'
import type { Props } from '../state'

/** A field for a prop the schema doesn't declare, guessed from its current value. */
function inferField(name: string, value: unknown): PropField {
  if (typeof value === 'boolean') return { name, kind: 'boolean', optional: true }
  if (typeof value === 'number') return { name, kind: 'number', optional: true }
  if (typeof value === 'string') {
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return { name, kind: 'color', optional: true }
    if (value.length > 36 || value.includes('\n')) return { name, kind: 'text', optional: true }
    return { name, kind: 'string', optional: true }
  }
  if (Array.isArray(value) && value.length > 0) {
    if (value.every((item) => typeof item === 'string')) return { name, kind: 'array', itemKind: 'string', optional: true }
    if (value.every((item) => typeof item === 'number')) return { name, kind: 'array', itemKind: 'number', optional: true }
  }
  return { name, kind: 'json', optional: true }
}

/** The active export's declared props, then any other props that are set. */
export function fieldsFor(schemas: PropSchemas, active: string | null, props: Props) {
  const declared = (active && schemas[active]) || []
  const seen = new Set(declared.map((field) => field.name))
  const fields = [...declared]
  for (const [name, value] of Object.entries(props)) {
    if (seen.has(name)) continue
    seen.add(name)
    fields.push(inferField(name, value))
  }
  return fields
}

/** Changes whenever the rows would need to be rebuilt rather than just synced. */
export function fieldsSignature(active: string | null, fields: PropField[]) {
  const shape = fields.map((f) => `${f.name}:${f.kind}:${(f.options ?? []).join(',')}:${f.min ?? ''}:${f.max ?? ''}:${f.itemKind ?? ''}`)
  return (active ?? '') + '|' + shape.join(';')
}
