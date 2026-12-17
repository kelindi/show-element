import { watchSchemas } from './schemas'
import { sampleProps, sampleValue, presetFor } from '../../../engine/prop-samples'
import { $, byHand, h, instantly } from '../dom'
import { action, dismiss, field, filterBox, floatingFrom } from '../kit'
import type { Props, Store } from '../state'
import type { Tabs } from '../tabs'
import { propRow, type PropRow } from './controls'
import { mergeDraft } from './draft'
import { fieldsFor, fieldShape } from './fields'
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
  const warning = h('p', { className: 'pm-json-warning', role: 'status', hidden: true })
  const editor = h('div', { className: 'pm-json-wrap', hidden: true }, warning, area, error)
  const pane = $('#pm-tab-props')
  pane.append(search, list, empty, editor)

  let rows: PropRow[] = []
  let activeExport: string | null = null
  let json = false
  let dirty = false
  let base: Props = {}
  let syncing: Props | undefined
  const host = { patch: store.patch, filled: store.filled, props: () => syncing ?? store.shownProps() }

  // The footer holds the actions, and the add form in the same place, so "+ Add" never pushes a row.
  const add = action('+ Add', (event) => {
    showJson(false, byHand(event))
    showForm(true)
  })
  const mode = action('JSON', (event) => showJson(!json, byHand(event)))
  // Remember only values added by the last fill. Drop a key as soon as it
  // changes, even if an edit later restores the original sample.
  const filled = store.filled
  function trackSamples(props: Props) {
    if (store.config.apiUrl && activeExport !== store.exports.active) filled.clear()
    for (const [key, sample] of filled) {
      if (JSON.stringify(props[key]) !== sample) filled.delete(key)
    }
  }
  const samples = action('Fill samples', () => {
    const props = store.shownProps()
    trackSamples(props)
    if (filled.size) {
      store.patch({ unsetProps: [...filled.keys()] })
      return
    }
    const preset = presetFor(store.config.presets, store.exports.active, store.propSchemas)
    const fields = fieldsFor(store.propSchemas, store.exports.active, props, store.config.samples, preset)
    const values = sampleProps(fields, props, store.config.samples, preset)
    for (const [key, value] of Object.entries(values)) filled.set(key, JSON.stringify(value))
    if (filled.size) store.patch({ props: values })
  }, 'pm-samples')
  const clear = action('Clear', () => store.patch({ unsetProps: Object.keys(store.shownProps()) }))
  const discard = action('Discard draft', () => {
    dirty = false
    if (store.tree) store.tree.draft = undefined
    refreshJson()
  })
  const apply = action('Apply', applyJson, 'pm-go')
  apply.title = '⌘↵'
  const name = field('New prop name', 'name', 'pm-add-name')
  const value = field('New prop value', 'value')
  const cancel = h('button', { type: 'button', className: 'pm-icon-btn', title: 'Cancel (Esc)', aria: { label: 'Cancel' } })
  cancel.innerHTML = CROSS
  const form = h('form', { className: 'pm-acts', autocomplete: 'off', hidden: true }, name, value, h('button', { type: 'submit', className: 'pm-action pm-go', textContent: 'Add' }), cancel)
  const acts = h('div', { className: 'pm-acts' }, add, mode, samples, h('span', { className: 'pm-gap' }), clear, discard, apply)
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
    const original = name.value
    const draft = value.value
    const saved = store.patch({ props: { [key]: parseLooseValue(draft) } })
    Promise.resolve(saved).then(ok => {
      if (ok === false || name.value !== original || value.value !== draft) return
      name.value = value.value = ''
      if (form.contains(document.activeElement)) name.focus()
    })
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

  function refreshJson() {
    base = store.shownProps()
    area.value = JSON.stringify(base, null, 2)
    error.hidden = warning.hidden = discard.hidden = true
    add.hidden = false
  }

  function checkDraft() {
    add.hidden = json && dirty
    discard.hidden = !add.hidden
    warning.hidden = true
    const current = store.shownProps()
    if (!dirty || apply.disabled || current === base) return
    let draft: unknown
    try {
      draft = JSON.parse(area.value.trim() || '{}')
    } catch {
      return // Show syntax errors only on Apply.
    }
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return
    const { conflicts } = mergeDraft(base, draft as Props, current)
    if (!conflicts.length) return
    warning.textContent = 'Changed elsewhere: ' + conflicts.join(', ') + '. Apply keeps your edits.'
    warning.hidden = false
  }

  async function applyJson() {
    if (apply.disabled) return
    let parsed: unknown
    try {
      parsed = JSON.parse(area.value.trim() || '{}')
    } catch (problem) {
      return fail((problem as Error).message)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('Props must be a JSON object.')
    error.hidden = true
    const draft = area.value
    const { props, unsetProps } = mergeDraft(base, parsed as Props, store.shownProps())
    if (unsetProps.length || Object.keys(props).length) {
      apply.disabled = discard.disabled = true
      const saved = await store.saveDraft({ props, unsetProps })
      apply.disabled = discard.disabled = false
      if (saved === false) {
        checkDraft()
        fail('Draft not saved. Review your changes and apply again.')
        return
      }
    }
    if (area.value !== draft) {
      base = parsed as Props
      return checkDraft()
    }
    dirty = false
    if (store.tree) store.tree.draft = undefined
    refreshJson()
  }
  area.oninput = () => {
    dirty = true
    if (store.tree) store.tree.draft = { text: area.value, base }
    error.hidden = true
    checkDraft()
  }
  area.onblur = () => {
    if (!dirty) queueMicrotask(render)
  }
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
  // An inferred one-line input can become a textarea or color picker as you type.
  // Change its shape once editing ends so the caret survives the transition.
  list.addEventListener('focusout', () => queueMicrotask(render))

  /** Rebuilds the rows only when the fields change; otherwise just shows the current values. */
  function render() {
    if (pane.hidden) return
    // The store restores the selected export before rendering. A draft is
    // private to that export and must never apply to the next one.
    if (store.tree) {
      const draft = store.tree.draft
      if (draft && (!dirty || base !== draft.base)) {
        dirty = true
        base = draft.base
        area.value = draft.text
        error.hidden = true
      } else if (!draft && dirty) {
        dirty = false
        refreshJson()
      }
    }
    const props = store.shownProps()
    clear.disabled = Object.keys(props).length === 0
    clear.hidden = json
    add.hidden = json && dirty
    discard.hidden = !add.hidden
    apply.hidden = !json
    mode.setAttribute('aria-pressed', String(json))
    trackSamples(props)
    samples.hidden = true
    editor.hidden = !json
    list.hidden = json
    if (json) {
      if (!dirty && document.activeElement !== area) refreshJson()
      else checkDraft()
      search.hidden = true
      empty.hidden = true
      return
    }

    const preset = presetFor(store.config.presets, store.exports.active, store.propSchemas)
    const fields = fieldsFor(store.propSchemas, store.exports.active, props, store.config.samples, preset)
    const missing = preset && Object.keys(preset).some(name => !Object.hasOwn(props, name))
    samples.hidden = !filled.size && !missing && !fields.some(field => !Object.hasOwn(props, field.name) && sampleValue(field, store.config.samples) !== undefined)
    samples.textContent = filled.size ? 'Undo samples' : 'Fill samples'
    samples.title = filled.size ? 'Remove unchanged sample values' : 'Fill missing required props with editable sample values'
    if (!filled.size && store.config.samplesFile) samples.title = (preset ? 'Apply preset and missing samples from ' : 'Fill missing required props from ') + store.config.samplesFile
    const active = store.exports.active
    if (activeExport === active && list.contains(document.activeElement)) {
      const focused = rows.find(row => row.element.contains(document.activeElement))
      if (focused) {
        const index = fields.findIndex(field => field.name === focused.field.name)
        if (index >= 0) fields[index] = focused.field
        else fields.splice(rows.indexOf(focused), 0, focused.field)
      }
    }
    search.hidden = fields.length < FILTER_FROM
    if (fields.length < FILTER_FROM) filter.value = ''
    let reopen: string | undefined
    if (activeExport !== active || fields.length !== rows.length ||
        fields.some((field, i) => fieldShape(field) !== fieldShape(rows[i].field))) {
      // The menu lives outside the list and would otherwise keep the old options alive.
      const anchor = list.querySelector<HTMLElement>('.pm-pick[aria-expanded="true"]')
      const open = anchor && floatingFrom(anchor) ? rows.find(row => row.element.contains(anchor)) : undefined
      if (activeExport !== active) {
        if (open) dismiss()
        list.replaceChildren()
        rows = []
      }
      const previous = new Map(rows.map(row => [row.field.name, row]))
      activeExport = active
      rows = fields.map(field => {
        const row = previous.get(field.name)
        if (row && fieldShape(row.field) === fieldShape(field)) {
          previous.delete(field.name)
          return row
        }
        return propRow(field, host)
      })
      list.style.minHeight = ''
      if (open && previous.has(open.field.name)) {
        dismiss()
        reopen = open.field.name
      }
      for (const row of previous.values()) row.element.remove()
      rows.forEach((row, i) => {
        if (list.children[i] === row.element) return
        if (row.element.contains(document.activeElement)) {
          // Move its siblings around the active input. Moving the input itself
          // with insertBefore would blur it and discard its selection.
          while (list.children[i] !== row.element && row.element.previousElementSibling) {
            list.insertBefore(row.element.previousElementSibling, row.element.nextSibling)
          }
        } else list.insertBefore(row.element, list.children[i] ?? null)
      })
    }
    // Snapshot queued edits once per pass. Event handlers still read fresh values.
    syncing = props
    try {
      for (const row of rows) row.sync()
    } finally {
      syncing = undefined
    }
    applyFilter()
    if (reopen !== undefined) {
      const replacement = rows.find(row => row.field.name === reopen && !row.element.hidden)
      replacement?.element.querySelector<HTMLButtonElement>('.pm-pick')?.click()
    }
  }

  const panel = $('#pm-panel')
  const schemas = watchSchemas(store,
    () => !!store.config.autoFill || (!pane.hidden && panel.matches(':popover-open')),
    () => {
      if (store.config.autoFill) {
        const { samples, presets } = store.config
        void store.syncSamples({ samples, presets })
      } else render()
    },
  )
  new MutationObserver(schemas.sync).observe(pane, { attributes: true, attributeFilter: ['hidden'] })
  panel.addEventListener('toggle', schemas.sync)

  return {
    render,
    changeFile() {
      // Two files can both use the export name "default". Do not reuse
      // controls, draft text or an in-flight schema from the previous file.
      activeExport = null
      rows = []
      list.replaceChildren()
      filter.value = name.value = value.value = ''
      if (!form.hidden) showForm(false)
      dirty = false
      refreshJson()
      schemas.restart()
    },
  }
}
