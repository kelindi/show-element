// The Element shell: the page around the preview iframe, with the floating mark and its panel.
import type { ShellConfig } from '../../engine/shell'
import { cliCommand, setupCopyCommand } from './cli-command'
import { startCompare } from './compare'
import { $ } from './dom'
import { createFiles } from './files'
import { createFrame } from './frame'
import { createHeader } from './header'
import { createPanel } from './panel'
import { createPropsPane } from './props/pane'
import { escape, setupShortcuts } from './shortcuts'
import { createStageControls } from './stage'
import { darkMode } from './stage/theme'
import { createStore } from './state'
import { createTabs } from './tabs'

const config: ShellConfig = JSON.parse($('#show-element-shell-input').textContent ?? '')
document.title = config.file + ' · Element'

if (config.compare) startCompare(config)
else startPreview(config)

/** One component, with the Stage and Props tabs. */
function startPreview(config: ShellConfig) {
  const store = createStore(config)
  const header = createHeader(store)
  const files = createFiles(config)
  const panel = createPanel()
  const tabs = createTabs()
  const frame = createFrame(config.frame, {
    report: store.reportRender,
    ready(names, auto) {
      if (names) store.exports.names = names
      if (!store.exports.active && auto) store.exports.active = auto
      render()
    },
    exports(names, active) {
      if (names) store.exports.names = names
      if (active) store.exports.active = active
      header.sync()
      files.sync(store.exports.active)
      propsPane.render()
    },
    select(name) {
      store.patch({ export: name })
    },
    keydown(event) {
      if (event.key === 'Escape') escape(panel)
    },
    props() {
      panel.open()
      tabs.select('props')
    },
  })
  const stage = createStageControls(store, frame)
  const propsPane = createPropsPane(store, tabs.swap)

  setupCopyCommand(() => cliCommand(store.state.file || config.file, store.exports.active, store.shownStage(), config.defaultLayout, store.state.props))
  setupShortcuts(store, panel, stage, files)

  /** Shows the current settings, in the preview and in the panel. */
  function render() {
    const shown = store.shownStage()
    const theme = stage.sync(shown)
    if (store.state.export) store.exports.active = store.state.export
    header.sync()
    files.sync(store.exports.active)
    propsPane.render()
    frame.render(store.state, shown, theme, stage.outlines)
  }

  store.onRender(render)
  // A system theme flip applies at once.
  darkMode.addEventListener('change', () => render())
  store.connect()
  stage.applyViewport()
  render()
  frame.load()
  panel.introduce()
}
