import type { PropField, PropSchemas } from './props'

const dateField = /^(?:date|dateString|dateTime|timestamp)$|(?:At|Date|DateTime)$/

/** JSON-only examples. Leave unknown values and request destinations for the user. */
export function sampleValue(field: PropField, samples?: Record<string, unknown>): unknown {
  const { name, kind, optional, defaultValue } = field
  if (optional || defaultValue !== undefined || ['__proto__', 'constructor', 'prototype'].includes(name)) return
  if (samples && Object.hasOwn(samples, name)) {
    const value = samples[name]
    if (field.inferred || kind === 'json' || (value === null && field.nullable)) return value
    if (kind === 'enum' && field.options?.some(option => option === value)) return value
    if (kind === 'array' && Array.isArray(value) && value.every(item => typeof item === field.itemKind)) return value
    if ((kind === 'range' || kind === 'number') && typeof value === 'number') return value
    if ((kind === 'string' || kind === 'text' || kind === 'color') && typeof value === 'string') return value
    if (kind === 'boolean' && typeof value === 'boolean') return value
  }
  if (field.inferred) return
  if (field.sample !== undefined) return field.sample
  switch (kind) {
    case 'enum': return field.options?.[0]
    case 'boolean': return /^(?:isOpen|open|show|visible|isVisible|isShown|shouldShow|show(?:[A-Z]\w*)?(?:Modal|Dialog))$/.test(name)
    case 'color': return '#3669d6'
    case 'range':
    case 'number': {
      const { min, max, step } = field
      if (min !== undefined && max !== undefined) {
        const mid = (min + max) / 2
        return step && step > 0 ? min + Math.floor((mid - min) / step) * step : mid
      }
      // A one-pixel preview can mount successfully and still be invisible.
      // Respect explicit bounds and restrict this guess to common dimensions.
      if (min === undefined && max === undefined && step === undefined) {
        if (name === 'size' || name === 'iconSize' || name === 'avatarSize') return 32
        if (name === 'width') return 240
        if (name === 'height') return 120
      }
      return min ?? Math.min(1, max ?? 1)
    }
    case 'array': return field.itemKind === 'number' ? [1, 2] : ['Design', 'Research']
    case 'string':
    case 'text':
      if (/^(?:src|srcSet|href|url|action|className|style|password|token|secret)$|(?:Url|URL|Src|Token|Password|Secret)$/.test(name)) return
      if (/^(?:name|fullName|displayName|author)$/i.test(name)) return 'Sam Rivera'
      if (name === 'currencyCode') return 'USD'
      if (name === 'amount') return '24.00'
      if (/email$/i.test(name)) return 'sam@example.com'
      if (/^(?:id|key)$|Id$/.test(name)) return 'example-1'
      if (dateField.test(name)) return '2026-01-15T12:00:00Z'
      if (name === 'children') return 'Sample content'
      return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
  }
}

type Values = Record<string, unknown>
// Resolve opt-in schema examples for the current export before inferring
// controls. An unavailable example must never leak its marker to the app.
export function presetFor(presets: Record<string, Values> | undefined, active: string | null, schemas?: PropSchemas) {
  if (!active || !presets || !Object.hasOwn(presets, active)) return
  const preset = presets[active]
  let resolved = preset
  for (const [name, value] of Object.entries(preset)) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, '$showElement') || Object.keys(value).length !== 1) continue
    const marker = (value as Values).$showElement
    if (marker !== 'sample:inferred' && marker !== 'sample:item') continue
    const field = schemas && Object.hasOwn(schemas, active) ? schemas[active].find(f => f.name === name) : undefined
    const example = marker === 'sample:item' ? field?.itemSample : field?.usageSample
    if (resolved === preset) resolved = { ...preset }
    if (example === undefined) delete resolved[name]
    else resolved[name] = marker === 'sample:item' ? [example] : example
  }
  return resolved
}

export function sampleProps(fields: PropField[], current: Values, samples?: Values, preset?: Values) {
  const entries: [string, unknown][] = []
  if (preset) {
    for (const [name, value] of Object.entries(preset)) {
      if (!Object.hasOwn(current, name)) entries.push([name, value])
    }
  }
  for (const field of fields) {
    if (Object.hasOwn(current, field.name) || (preset && Object.hasOwn(preset, field.name))) continue
    const value = sampleValue(field, samples)
    if (value !== undefined) entries.push([field.name, value])
  }
  return Object.fromEntries(entries)
}

// Directory previews have no caller to supply required data. Only synthesize
// typed records, lists and display content. Leave auth, routes, callbacks and
// other runtime stand-ins for an explicit Fill or project fixture.
const reserved = /^(?:ref|key|action|style|className|authorization|cookie|headers|host|origin|endpoint|to|params|searchParams|session|auth|permissions|role|roles|isAdmin|isAuthenticated|isSignedIn|dangerouslySetInnerHTML)$|(?:url|uri|href|src|srcset|endpoint|picture|image|avatar)$|password|token|secret|apiKey|accessKey|credential|sessionId|authHeader/i

function displayData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(displayData).filter(item => item !== undefined)
  if (!value || typeof value !== 'object') return value
  if (Object.hasOwn(value, '$showElement')) return
  const props: Values = {}
  for (const [name, child] of Object.entries(value)) {
    if (reserved.test(name) || ['__proto__', 'prototype', 'constructor'].includes(name)) continue
    const data = displayData(child)
    if (data !== undefined) props[name] = name === 'path' && typeof data === 'string' ? '/' : data
  }
  return Object.keys(props).length ? props : undefined
}

export function directorySamples(fields: PropField[], current: Values) {
  const entries: [string, unknown][] = []
  for (const field of fields) {
    const { name, kind } = field
    if (field.inferred || field.optional || field.defaultValue !== undefined || Object.hasOwn(current, name) || reserved.test(name)) continue
    const date = kind === 'string' && dateField.test(name)
    const text = (kind === 'string' || kind === 'text') && /^(?:children|title|label|text|description|summary|message|body|content|excerpt|amount|currencyCode)$/.test(name)
    if (!date && !text && kind !== 'array' && kind !== 'json') continue
    const value = sampleValue(field)
    if (value === undefined) continue
    const item = Array.isArray(value) && !value.length ? displayData(field.itemSample) : undefined
    const sample = item === undefined ? displayData(value) : [item]
    if (sample !== undefined) entries.push([name, sample])
  }
  return Object.fromEntries(entries)
}
