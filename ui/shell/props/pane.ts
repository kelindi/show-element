import { $, byHand, h, instantly } from '../dom'
import { action, field, filterBox } from '../kit'
import type { Props, Store } from '../state'
import type { Tabs } from '../tabs'
import { propRow, type PropRow } from './controls'
import { fieldsFor, fieldsSignature } from './fields'
import { parseLooseValue } from './format'

/** From this many props, the pane gets a filter box. */
const FILTER_FROM = 7
const CROSS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'

/** The Props tab: a typed control per prop, a filter, a JSON view of them all, "+ Add" and Clear. */
export function createPropsPane(store: Store, swap: Tabs['swap']) {
  const scroll = $('.pm-scroll')
  const { element: search, input: filter } = filterBox('Filter props')
  const list = h('div', { className: 'pm-rows' })
  const empty = h('p', { className: 'pm-empty', hidden: true })
  const area = h('textarea', { className: 'pm-txt pm-json', spellcheck: false, aria: { label: 'Props JSON' } })
  const error = h('p', { className: 'pm-json-error', role: 'alert', hidden: true })
  const editor = h('div', { className: 'pm-json-wrap', hidden: true }, area, error)
  $('#pm-tab-props').append(search, list, empty, editor)

  let rows: PropRow[] = []
  let signature = ''
  let json = false

  // The footer holds the actions, and the add form in the same place, so "+ Add" never pushes a row.
  const add = action('+ Add', (event) => {
    showJson(false, byHand(event))
    showForm(true)
  })
  const mode = action('JSON', (event) => showJson(!json, byHand(event)))
  const clear = action('Clear', () => store.patch({ unsetProps: Object.keys(store.state.props) }))
  const apply = action('Apply', applyJson, 'pm-go')
  apply.title = '⌘↵'
  const name = field('New prop name', 'name', 'pm-add-name')
  const value = field('New prop value', 'value')
  const cancel = h('button', { type: 'button', className: 'pm-icon-btn', title: 'Cancel (Esc)', aria: { label: 'Cancel' } })
  cancel.innerHTML = CROSS
  const form = h('form', { className: 'pm-acts', autocomplete: 'off', hidden: true }, name, value, h('button', { type: 'submit', className: 'pm-action pm-go', textContent: 'Add' }), cancel)
  const acts = h('div', { className: 'pm-acts' }, add, mode, h('span', { className: 'pm-gap' }), clear, apply)
  $('#pm-foot-props').append(acts, form)

  function showForm(open: boolean) {
    acts.hidden = open
    form.hidden = !open
    ;(open ? name : add).focus({ preventScroll: true })
  }
  cancel.onclick = () => showForm(false)
  form.onsubmit = (event) => {
    event.preventDefault()
    const key = name.value.trim()
    if (!key) return name.focus()
    store.patch({ props: { [key]: parseLooseValue(value.value) } })
    name.value = value.value = ''
    name.focus()
  }
  form.onkeydown = (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    instantly()
    showForm(false)
  }

  /** The JSON view takes exactly the height of the list it replaces, so the footer stays where it was. */
  function showJson(on: boolean, animate: boolean) {
    if (on === json) return
    const height = scroll.offsetHeight
    swap(() => {
      json = on
      if (on) area.style.height = Math.max(120, height - 8) + 'px'
      render()
    }, animate)
  }

  function fail(message: string) {
    error.textContent = message
    error.hidden = false
  }

  /** Sets exactly the props in the textarea: missing keys are unset, the rest merged. */
  function applyJson() {
    let parsed: unknown
    try {
      parsed = JSON.parse(area.value.trim() || '{}')
    } catch (problem) {
      return fail((problem as Error).message)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('Props must be a JSON object.')
    error.hidden = true
    const props = parsed as Props
    const removed = Object.keys(store.state.props).filter((key) => !Object.hasOwn(props, key))
    store.patch({
      ...(removed.length ? { unsetProps: removed } : {}),
      ...(Object.keys(props).length || !removed.length ? { props } : {}),
    })
  }
  area.oninput = () => (error.hidden = true)
  area.onkeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      applyJson()
    }
  }

  function applyFilter() {
    const needle = filter.value.trim().toLowerCase()
    // While filtering, the list keeps its height: the panel doesn't breathe with every keystroke.
    if (!needle) list.style.minHeight = ''
    else if (!list.style.minHeight) list.style.minHeight = list.offsetHeight + 'px'
    let matches = 0
    for (const row of rows) {
      const { name, description } = row.field
      row.element.hidden = Boolean(needle) && !(name + ' ' + (description ?? '')).toLowerCase().includes(needle)
      if (!row.element.hidden) matches++
    }
    empty.hidden = json || matches > 0
    empty.textContent = rows.length ? 'No matching props.' : 'No typed props found.'
  }
  filter.oninput = applyFilter

  /** Rebuilds the rows only when the fields change; otherwise just shows the current values. */
  function render() {
    const props = store.state.props
    clear.disabled = Object.keys(props).length === 0
    clear.hidden = json
    apply.hidden = !json
    mode.setAttribute('aria-pressed', String(json))
    editor.hidden = !json
    list.hidden = json
    if (document.activeElement !== area) {
      area.value = JSON.stringify(props, null, 2)
      error.hidden = true
    }

    const fields = fieldsFor(store.propSchemas, store.exports.active, props)
    search.hidden = json || fields.length < FILTER_FROM
    if (fields.length < FILTER_FROM) filter.value = ''
    const next = fieldsSignature(store.exports.active, fields)
    if (next !== signature) {
      signature = next
      rows = fields.map((field) => propRow(field, { patch: store.patch, props: () => store.state.props }))
      list.style.minHeight = ''
      list.replaceChildren(...rows.map((row) => row.element))
    }
    for (const row of rows) row.sync()
    applyFilter()
  }

  return { render }
}
