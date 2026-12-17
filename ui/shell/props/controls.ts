// One control per kind of prop, all built from the same parts and laid out in the same row.
import type { PropField, PropKind } from '../../../engine/props'
import type { SessionPatch } from '../../../engine/session'
import { parseHex } from '../color'
import { h } from '../dom'
import { action, type Part, pick, row, toggle } from '../kit'
import type { Props } from '../state'
import { rangeReadout } from './format'

interface Context {
  field: PropField
  /** The override when there is one, else the default. */
  value(): unknown
  overridden(): boolean
  set(value: unknown): void
  unset(): void
  sample(value: unknown): void
}

/** What a text field shows: the override, or nothing so the placeholder shows the default. */
const shown = ({ value, overridden }: Context, format: (value: unknown) => string = String) =>
  overridden() && value() != null ? format(value()) : ''
const placeholder = ({ defaultValue }: PropField, format: (value: unknown) => string = String) =>
  defaultValue !== undefined ? format(defaultValue) : ''
const focused = (element: Element) => document.activeElement === element
const pretty = (value: unknown) => JSON.stringify(value, null, 2)

/** A text field. `parse` turns what is typed into the prop's value: undefined unsets it, a throw marks the field. */
function text(context: Context, { area = false, format = String as (value: unknown) => string, parse = (raw: string): unknown => raw } = {}): Part {
  const options = { className: 'pm-txt', spellcheck: false, autocomplete: 'off' as const, placeholder: placeholder(context.field, format), aria: { label: context.field.name } }
  const element = area ? h('textarea', options) : h('input', { type: 'text', ...options })
  element.oninput = () => {
    try {
      const next = parse(element.value)
      if (next === undefined) context.unset()
      else context.set(next)
      element.removeAttribute('data-bad')
    } catch {
      element.setAttribute('data-bad', '') // mid-edit: keep the last valid value until this parses
    }
  }
  const sync = () => {
    if (focused(element)) return
    element.value = shown(context, format)
    element.removeAttribute('data-bad')
  }
  // Leaving something that doesn't parse puts back the prop's current value.
  element.onblur = () => element.hasAttribute('data-bad') && sync()
  return { element, sync }
}

/** A − [n] + stepper, held within the field's min and max. */
function number(context: Context): Part {
  const { field } = context
  const current = () => (typeof context.value() === 'number' ? (context.value() as number) : 0)
  const within = (n: number) => Number(Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n)).toFixed(6))
  const nudge = (label: string, sign: string, direction: number) => {
    const button = h('button', { type: 'button', textContent: sign, aria: { label: `${label} ${field.name}` } })
    button.onclick = () => context.set(within(current() + direction * (field.step ?? 1)))
    return button
  }
  const less = nudge('Decrease', '−', -1)
  const more = nudge('Increase', '+', 1)
  const input = text(context, {
    parse(raw) {
      if (raw.trim() === '') return undefined
      if (!Number.isFinite(Number(raw))) throw new Error('not a number')
      return Number(raw)
    },
  })
  ;(input.element as HTMLInputElement).inputMode = 'decimal'
  return {
    element: h('div', { className: 'pm-inset pm-step' }, less, input.element, more),
    sync() {
      less.disabled = field.min !== undefined && current() <= field.min
      more.disabled = field.max !== undefined && current() >= field.max
      input.sync()
    },
  }
}

/** A slider with a live readout beside it. */
function range(context: Context): Part[] {
  const { field } = context
  const min = field.min ?? 0
  const max = field.max ?? 100
  const slider = h('input', { type: 'range', className: 'pm-range', min: String(min), max: String(max), step: String(field.step ?? (max - min <= 2 ? 0.05 : 1)), aria: { label: field.name } })
  const readout = h('span', { className: 'pm-read' })
  slider.oninput = () => context.set(Number(slider.value))
  return [
    {
      element: slider,
      sync() {
        const value = typeof context.value() === 'number' ? (context.value() as number) : min
        if (!focused(slider)) slider.value = String(value)
        slider.style.setProperty('--pct', (max === min ? 0 : (Math.max(min, Math.min(max, value)) - min) / (max - min)) * 100 + '%')
        readout.textContent = rangeReadout(field, value)
      },
    },
    { element: readout, sync() {} },
  ]
}

/** A swatch (opening the native colour picker) beside a hex field. */
function color(context: Context): Part {
  const { field } = context
  const native = h('input', { type: 'color', aria: { label: `${field.name} color picker` } })
  const swatch = h('label', { className: 'pm-dab' }, native)
  const hex = text(context, {
    parse(raw) {
      if (raw.trim() === '') return undefined
      const parsed = parseHex(raw)
      if (!parsed) throw new Error('not a colour')
      return parsed
    },
  })
  ;(hex.element as HTMLInputElement).maxLength = 7
  ;(hex.element as HTMLInputElement).placeholder = parseHex(field.defaultValue) ?? '#000000'
  native.oninput = () => context.set(native.value)
  return {
    element: h('div', { className: 'pm-inset pm-color' }, swatch, hex.element),
    sync() {
      const active = parseHex(context.value()) ?? '#808080'
      swatch.style.setProperty('--c', active)
      if (!focused(native)) native.value = active
      hex.sync()
    },
  }
}

/** Chips for string[] and number[]: Enter or comma adds, Backspace on empty removes the last, a click removes one. */
function tags(context: Context): Part {
  const { field } = context
  const numeric = field.itemKind === 'number'
  const items = (): unknown[] => (Array.isArray(context.value()) ? [...(context.value() as unknown[])] : [])
  const input = h('input', { type: 'text', className: 'pm-txt', placeholder: 'Add…', spellcheck: false, autocomplete: 'off', aria: { label: field.name } })
  const element = h('div', { className: 'pm-inset pm-tags' }, input)
  // The chips last drawn, so a sync with the same items leaves them alone.
  let drawn = ''
  const commit = () => {
    const raw = input.value.trim()
    const item = numeric ? Number(raw) : raw
    if (!raw || (numeric && !Number.isFinite(item))) return
    input.value = ''
    context.set([...items(), item])
  }
  element.onclick = (event) => {
    if (event.target === element) input.focus()
  }
  input.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      commit()
    } else if (event.key === 'Backspace' && input.value === '' && items().length) {
      context.set(items().slice(0, -1))
    }
  }
  input.onblur = commit
  return {
    element,
    sync() {
      const next = JSON.stringify(items())
      if (next === drawn) return
      drawn = next
      for (const chip of element.querySelectorAll('.pm-tag')) chip.remove()
      for (const [index, item] of items().entries()) {
        const chip = h('button', { type: 'button', className: 'pm-tag', textContent: String(item), title: `Remove ${item}` })
        chip.onclick = () => context.set(items().filter((_, i) => i !== index))
        input.before(chip)
      }
    },
  }
}

const sampleLabels = new Map([
  ['sample:component', 'Component'],
  ['sample:element', 'Element'],
  ['sample:render', 'Render content'],
  ['sample:label', 'Return label'],
  ['sample:predicate', 'Return false'],
  ['sample:ref', 'Local ref'],
  ['sample:motion', 'Motion value'],
  ['sample:dropdown', 'Dropdown menu'],
  ['sample:map', 'Empty map'],
  ['sample:set', 'Empty set'],
])

function json(context: Context): Part {
  const editor = text(context, { area: true, format: pretty, parse: raw => raw.trim() ? JSON.parse(raw) : undefined })
  const { name, itemSample, sample, usageSample } = context.field
  if (sample && typeof sample === 'object' && '$showElement' in sample && typeof sample.$showElement === 'string') {
    const label = sampleLabels.get(sample.$showElement)
    if (label) {
      const active = () => {
        const value = context.value()
        return !!value && typeof value === 'object' && '$showElement' in value &&
          value.$showElement === sample.$showElement && Object.keys(value).length === 1
      }
      const control = toggle('Mock ' + name, active, on => on ? context.sample(sample) : context.unset())
      const option = h('label', {className: 'pm-sample-option'}, control.element, h('span', {textContent: label}))
      const element = h('div', {className: 'pm-list-editor'}, option, editor.element)
      return {
        element,
        sync() {
          // Preserve manual JSON overrides and never replace a focused draft.
          const custom = focused(editor.element) || (context.overridden() && !active())
          option.hidden = custom
          editor.element.hidden = !custom
          if (custom) editor.sync()
          else control.sync()
        },
      }
    }
  }
  const infer = usageSample !== undefined
  if (!infer && itemSample === undefined) return editor
  const empty = () => {
    const value = context.value()
    return value === undefined || (!infer && Array.isArray(value) && value.length === 0)
  }
  const add = action(infer ? 'Try inferred data' : 'Add sample item', () => {
    if (!empty()) return
    context.sample(infer ? usageSample : [itemSample])
  })
  add.setAttribute('aria-label', (infer ? 'Try inferred data for ' : 'Add sample item to ') + name)
  if (infer) add.title = 'Guess an editable example from how the component uses ' + name
  const element = h('div', { className: 'pm-list-editor' }, editor.element, add)
  return {
    element,
    sync() {
      editor.sync()
      add.hidden = !empty()
    },
  }
}

const controls: Record<PropKind, (context: Context) => Part | Part[]> = {
  boolean: (context) => toggle(context.field.name, () => Boolean(context.value()), context.set),
  enum: (context) =>
    context.field.options?.length
      ? pick(context.field.name, context.field.options.map((option) => ({ value: option as unknown, label: String(option) })), context.value, context.set)
      : text(context),
  number,
  range,
  color,
  array: tags,
  string: (context) => text(context),
  text: (context) => text(context, { area: true }),
  json,
}
const TALL = new Set<PropKind>(['text', 'array', 'json'])

/** The row editing one prop, with the control its kind calls for. */
export function propRow(field: PropField, host: { patch(body: SessionPatch): void; props(): Props; filled: Map<string, string> }) {
  const { name } = field
  const overridden = () => Object.hasOwn(host.props(), name)
  const context: Context = {
    field,
    overridden,
    value: () => (overridden() ? host.props()[name] : field.defaultValue),
    set: (value) => host.patch({ props: { [name]: value } }),
    sample(value) {
      // An explicitly supplied [] belongs to the user, even if they choose
      // to replace it. Only undo values that began as generated samples.
      if (!overridden() || host.filled.has(name)) host.filled.set(name, JSON.stringify(value))
      context.set(value)
    },
    unset: () => host.patch({ unsetProps: [name] }),
  }
  const part = row(name, (controls[field.kind] ?? controls.string)(context), {
    changed: overridden,
    reset: context.unset,
    top: TALL.has(field.kind),
    title: field.description,
    required: !field.optional && field.defaultValue === undefined,
  })
  return { ...part, field }
}

export type PropRow = ReturnType<typeof propRow>
