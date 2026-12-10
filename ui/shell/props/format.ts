import type { PropField } from '../../../engine/props'

const formatNumber = (n: number) => String(Number(n.toFixed(4)))

/** A range's readout: '—' when unset, with a % for 0–100 percentage-like props. */
export function rangeReadout(field: PropField, value: number) {
  if (!Number.isFinite(value)) return '—'
  const text = formatNumber(value)
  const percent = field.min === 0 && field.max === 100 && /^(?:progress|percent|percentage|completion|volume)$/i.test(field.name)
  return percent ? text + '%' : text
}

/** A typed-in value: true, false, null, a number, a JSON object or array, or else the text itself. */
export function parseLooseValue(raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return null
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed)
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return raw // not valid JSON after all: keep the text
    }
  }
  return raw
}
