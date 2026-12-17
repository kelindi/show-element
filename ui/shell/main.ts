// The Element shell: the page around the preview iframe, with the floating mark and its panel.
import type { ShellConfig } from '../../engine/shell'
import { cliCommand, setupCopyCommand } from './cli-command'
import { startCompare } from './compare'
import { $ } from './dom'
import { createFiles } from './files'
import { createFrame } from './frame'
import { createHeader } from './header'
import { createPanel } from './panel'
import { watchSamples } from './props/samples'
import { createPropsPane } from './props/pane'
import { escape, setupShortcuts } from './shortcuts'
import { createStageControls } from './stage'
import { darkMode } from './stage/theme'
import { createStore } from './state'
import { subscribe } from './subscription'
import { createTabs } from './tabs'

const config: ShellConfig = JSON.parse($('#show-element-shell-input').textContent ?? '')
document.title = config.file + ' · Element'

function start() {
  return config.compare ? startCompare(config) : startPreview(config)
}

// Share a single route list across all boards. The first event arrives before
// any component imports. Ordinary response edits never disturb the preview.
if (!config.mocksFile) start()
else {
  const endpoint = '/__show_element__/mock-routes'
  const root = document.documentElement
  let refresh: (() => void) | undefined
  function update(routes: string) {
    if (routes === root.dataset.elementRoutes) return
    root.dataset.elementRoutes = routes
    clearTimeout(fallback)
    if (refresh) refresh()
    else refresh = start()
  }
  // An interrupted stream must not leave an empty shell indefinitely.
  const fallback = window.setTimeout(() => { refresh = start() }, 3000)
  const connect = () => subscribe(() => {
    const stream = new EventSource(endpoint)
    stream.onmessage = event => update(event.data)
    return stream
  }, async signal => {
    const response = await fetch(endpoint, { signal })
    if (!response.ok) return
    const routes = await response.json()
    if (!signal.aborted) update(JSON.stringify(routes))
  })
  let stop = connect()
  window.addEventListener('pagehide', () => stop())
  window.addEventListener('pageshow', event => {
    if (event.persisted) stop = connect()
  })
}

/** One component, with the Stage and Props tabs. */
function startPreview(config: ShellConfig) {
  const store = createStore(config)
  const files = createFiles(store, changeFile)
  const header = createHeader(store, files.selectExport)
  const panel = createPanel()
  const tabs = createTabs(() => propsPane.render())
  const frame = createFrame(config, {
    report: store.reportRender,
    ready(names, auto, sessions) {
      store.setAuthSessions(sessions)
      if (names) store.exports.names = names
      store.resolveDefault(auto)
      render()
    },
    exports(names, active) {
      if (names) store.exports.names = names
      if (active) store.exports.active = active
      header.sync()
      files.sync(store.exports.active)
      propsPane.render()
    },
    select: files.selectExport,
    keydown(event) {
      if (event.key === 'Escape') escape(panel)
      // Retry can leave focus in the frame. Only take R on Element's own
      // screens so an interactive component keeps all of its shortcuts.
      if (event.key.toLowerCase() === 'r' && !event.defaultPrevented && !event.repeat &&
          !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing &&
          (event.target as Node | null)?.ownerDocument?.querySelector('#root > .show-element-panel')) {
        event.preventDefault()
        store.remount()
      }
    },
    props() {
      panel.open()
      tabs.select('props')
    },
  })
  const stage = createStageControls(store, frame)
  const propsPane = createPropsPane(store, tabs.swap)

  setupCopyCommand(() => cliCommand(store.state.file || config.path || config.file, store.exports.active, store.shownStage(), config.defaultLayout, store.shownProps(), config))
  setupShortcuts(store, panel, stage, files)

  function changeFile(next: ShellConfig) {
    config = next
    document.title = next.file + ' · Element'
    frame.replace(next)
    store.navigateFile(next)
    syncSamples()
    stage.changeFile()
    propsPane.changeFile()
    render()
    frame.load()
  }

  /** Shows the current settings, in the preview and in the panel. */
  function render() {
    const shown = store.shownStage()
    const theme = stage.sync(shown)
    if (store.state.export) store.exports.active = store.state.export
    header.sync()
    files.sync(store.exports.active)
    propsPane.render()
    frame.render(store.state, shown, theme, stage.outlines, store.shownProps())
  }

  store.onRender(render)
  // A system theme flip applies at once.
  darkMode.addEventListener('change', () => render())
  store.connect()
  const syncSamples = watchSamples(store)
  stage.applyViewport()
  render()
  frame.load()
  panel.introduce()
  return () => {
    frame.replace(config)
    render()
    frame.load()
  }
}
