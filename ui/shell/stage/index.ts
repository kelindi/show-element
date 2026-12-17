import type { Layout, Stage } from '../../../engine/stage'
import { authModes, showAuth } from '../auth'
import { $, byHand, h } from '../dom'
import type { Frame } from '../frame'
import { action, type Option, type Part, pick, row, seg, toggle } from '../kit'
import type { Store } from '../state'
import { readStored, writeStored } from '../storage'
import { createColorPicker } from './color-picker'
import { nextTheme, resolvedTheme, shownBackground } from './theme'
import { createViewport } from './viewport'

const icon = (body: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
const WINDOW = '<rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2.2"/>'
const BLOCK = (x: number, y: number) => `<rect x="${x}" y="${y}" width="5" height="4" rx="1" fill="currentColor" stroke="none"/>`

const THEMES: Option<Stage['theme']>[] = [
  { value: 'system', label: 'System', icon: icon('<circle cx="8" cy="8" r="5.3"/><path d="M8 2.7a5.3 5.3 0 0 1 0 10.6z" fill="currentColor" stroke="none"/>') },
  { value: 'light', label: 'Light', icon: icon('<circle cx="8" cy="8" r="2.7"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>') },
  { value: 'dark', label: 'Dark', icon: icon('<path d="M13.3 9.7A5.7 5.7 0 0 1 6.3 2.7a5.7 5.7 0 1 0 7 7z"/>') },
]
const LAYOUTS: Option<Layout>[] = [
  { value: 'centered', label: 'Centered', icon: icon(WINDOW + BLOCK(5.5, 6)) },
  { value: 'padded', label: 'Padded', icon: icon(WINDOW + BLOCK(4, 5)) },
  { value: 'full', label: 'Full', icon: icon(WINDOW.replace('/>', ' fill="currentColor"/>')) },
]
const WIDTHS: Option<number>[] = [
  { value: 0, label: 'Full width', text: 'Full' },
  ...[375, 768, 1024].map((width) => ({ value: width, label: width + ' px', text: String(width) })),
]
const GRIDS: Option<number>[] = [4, 8, 16, 24, 32].map((size) => ({ value: size, label: size + ' px' }))
const BACKGROUNDS: Array<[string | null, string]> = [
  [null, 'App background'],
  ['#ffffff', 'White'],
  ['#f3f3f1', 'Light gray'],
  ['#181818', 'Dark gray'],
  ['#000000', 'Black'],
]

/** The Stage tab: theme, background, width, layout, grid and outlines, and how they show on the preview. */
export function createStageControls(store: Store, frame: Frame) {
  const defaults: Stage = { theme: 'system', background: null, grid: 0, layout: store.config.defaultLayout }
  // The layout picked for this file is remembered in this browser, like the mark's position.
  const layoutKey = () => 'show-element.layout:' + store.config.path
  let layoutRestored = false
  const overlay = $('#grid-overlay')
  // A local lens, not saved on the session.
  let outlines = false
  // The size the grid comes back on at.
  let lastGrid = 8

  const stage = () => store.shownStage()
  function set(next: Partial<Stage>) {
    if (next.layout) writeStored(layoutKey(), next.layout)
    store.changeStage(next)
  }
  function setOutlines(on: boolean) {
    outlines = on
    frame.inspect(on)
    sync()
  }

  const viewport = createViewport(() => sync())
  const picker = createColorPicker((hex) => set({ background: hex }))

  const only = <K extends keyof Stage>(key: K, value: Stage[K]) => ({ [key]: value }) as Partial<Stage>
  /** The row for one saved setting; its × puts back the default. */
  const saved = <K extends keyof Stage>(name: string, key: K, part: Part | Part[]) =>
    row(name, part, { changed: () => stage()[key] !== defaults[key], reset: () => set(only(key, defaults[key])) })
  const choice = <K extends keyof Stage>(name: string, key: K, options: Option<Stage[K]>[]) =>
    saved(name, key, seg(name, options, () => stage()[key], (value) => set(only(key, value))))

  /** The colours themselves. The last one opens the colour field over the panel. */
  function swatches(): Part {
    const presets = BACKGROUNDS.map(([value, label]) => {
      const swatch = h('button', { type: 'button', className: 'pm-swatch', title: label, aria: { label } })
      if (value) swatch.style.setProperty('--c', value)
      else swatch.dataset.none = ''
      swatch.onclick = () => set({ background: value })
      return swatch
    })
    const custom = h('button', { type: 'button', className: 'pm-swatch pm-custom', title: 'Custom color', aria: { label: 'Custom color', expanded: 'false', controls: 'pm-picker' } })
    custom.onclick = (event) => picker.toggle(custom, !byHand(event))
    return {
      element: h('div', { className: 'pm-swatches', role: 'group', aria: { label: 'Background' } }, ...presets, custom),
      sync() {
        const background = stage().background
        const index = BACKGROUNDS.findIndex(([value]) => value === background)
        for (const [i, swatch] of presets.entries()) swatch.setAttribute('aria-pressed', String(i === index))
        custom.setAttribute('aria-pressed', String(index < 0))
      },
    }
  }

  // The grid's size sits beside its switch once it is on; the space is always held.
  const gridSize = pick('Grid size', GRIDS, () => stage().grid || lastGrid, (grid) => set({ grid }), 'pm-pick-sm')
  const gridSizeWhenOn: Part = {
    element: gridSize.element,
    sync() {
      gridSize.sync()
      gridSize.element.toggleAttribute('data-off', !stage().grid)
      gridSize.element.tabIndex = stage().grid ? 0 : -1
    },
  }

  const rows = [
    [choice('Theme', 'theme', THEMES), saved('Background', 'background', swatches())],
    [
      row('Width', seg('Width', WIDTHS, () => viewport.width, (width) => viewport.setWidth(width, true)), {
        changed: () => viewport.width !== 0,
        reset: () => viewport.setWidth(0, true),
      }),
      choice('Layout', 'layout', LAYOUTS),
    ],
    [
      saved('Grid', 'grid', [toggle('Grid', () => stage().grid > 0, (on) => set({ grid: on ? lastGrid : 0 })), gridSizeWhenOn]),
      row('Outlines', toggle('Element outlines', () => outlines, setOutlines), { changed: () => outlines, reset: () => setOutlines(false) }),
    ],
  ]
  let authRow: Part | undefined
  if (store.config.mocksFile || store.config.sampleStream || showAuth(store)) {
    defaults.auth = 'auto'
    const auth = () => stage().auth ?? 'auto'
    authRow = row('Auth', pick('Auth', () => authModes(store.authSessions), auth, value => set({ auth: value })), {
      changed: () => auth() !== 'auto',
      reset: () => set({ auth: 'auto' }),
    })
    rows[0].push(authRow)
  }
  $('#pm-tab-stage').append(...rows.map((group) => h('div', { className: 'pm-rows' }, ...group.map((part) => part.element))))

  const reset = action('Reset stage', (event) => {
    byHand(event)
    outlines = false
    frame.inspect(false)
    viewport.setWidth(0, true)
    set({ ...defaults })
  })
  $('#pm-foot-stage').append(reset)

  /** Shows the current settings in the controls. */
  function sync() {
    if (authRow) authRow.element.hidden = !showAuth(store)
    for (const part of rows.flat()) part.sync()
    reset.disabled = !rows.flat().some((part) => part.element.hasAttribute('data-changed'))
  }

  /** Once the session's state is known, brings back this file's remembered layout unless one was chosen. */
  function restoreLayout(shown: Stage) {
    if (layoutRestored || store.state.revision < 0) return
    layoutRestored = true
    const remembered = readStored(layoutKey()) as Layout | null | undefined
    if (remembered && remembered !== shown.layout && shown.layout === defaults.layout && LAYOUTS.some((layout) => layout.value === remembered)) {
      store.changeStage({ layout: remembered }, true)
    }
  }

  return {
    get outlines() {
      return outlines
    },
    applyViewport: viewport.apply,
    changeFile() {
      defaults.layout = store.config.defaultLayout
      layoutRestored = false
    },
    cycleTheme() {
      set({ theme: nextTheme(stage().theme) })
    },
    toggleGrid() {
      set({ grid: stage().grid ? 0 : lastGrid })
    },
    /** Shows `shown` on the preview and in the controls; returns the resolved theme. */
    sync(shown: Stage) {
      const theme = resolvedTheme(shown)
      frame.setColorScheme(theme)
      overlay.hidden = shown.grid === 0
      overlay.style.setProperty('--size', shown.grid + 'px')
      if (shown.grid) lastGrid = shown.grid
      picker.sync(shownBackground(shown))
      sync()
      restoreLayout(shown)
      return theme
    },
  }
}

export type StageControls = ReturnType<typeof createStageControls>
