import type { Props } from '../state'

function object(value: unknown): value is Props {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
  if (!object(a) || !object(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && same(a[k], b[k]))
}

// JSON has no undefined values, so undefined represents a missing key.
const get = (obj: Props, key: string) => Object.hasOwn(obj, key) ? obj[key] : undefined

/** Merge independent object edits. Arrays are atomic since their indices can shift. */
export function mergeDraft(base: Props, draft: Props, current: Props) {
  const conflicts: string[] = []
  const props: Props = Object.create(null)
  const unsetProps: string[] = []

  function merge(before: unknown, mine: unknown, latest: unknown, path: string): unknown {
    if (same(before, mine)) return latest
    if (same(before, latest) || same(mine, latest)) return mine
    if ((before === undefined || object(before)) && object(mine) && object(latest)) {
      const original = before ?? {}
      const result: Props = Object.assign(Object.create(null), latest)
      for (const key of new Set([...Object.keys(original), ...Object.keys(mine)])) {
        const value = merge(get(original, key), get(mine, key), get(latest, key), path + '.' + key)
        if (value === undefined) delete result[key]
        else result[key] = value
      }
      return result
    }
    conflicts.push(path)
    return mine
  }

  for (const key of new Set([...Object.keys(base), ...Object.keys(draft)])) {
    const latest = get(current, key)
    const value = merge(get(base, key), get(draft, key), latest, key)
    if (same(value, latest)) continue
    if (value === undefined) unsetProps.push(key)
    else props[key] = value
  }
  return { props, unsetProps, conflicts }
}
