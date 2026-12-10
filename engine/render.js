// This module is compiled by the target so the component and renderer share React.
import { Component, createElement } from 'react'
import { createRoot } from 'react-dom/client'

const h = createElement

// ───── Error descriptions ─────
// Element shims attach `error.showElement = { kind, title, hint }` so they can explain themselves.
const ASYNC_PATTERN = /async Client Component|async\/await is not yet supported/i
const CONTEXT_PATTERN =
  /\b\w*Provider\b|\bcontext\b|<\w*Router>|must (?:only )?be (?:used|rendered|called|wrapped) (?:with)?in/i
const PROPS_PATTERN =
  /cannot read propert(?:y|ies) of (?:undefined|null)|(?:undefined|null) is not an object|cannot destructure|can't access property|is (?:undefined|null)$|is not iterable|is not a function/i

function isAsyncComponent(value) {
  const fn = value?.type ?? value?.render ?? value
  const tag = Object.prototype.toString.call(fn)
  return tag === '[object AsyncFunction]' || tag === '[object AsyncGeneratorFunction]'
}

function errorInfo(error) {
  for (let current = error, depth = 0; current && depth < 4; current = current.cause, depth++) {
    const info = current.showElement
    if (info && typeof info === 'object' && typeof info.title === 'string') return info
  }
  return null
}

function humanize(kind) {
  const text = String(kind || 'Element').replaceAll(/[-_]+/g, ' ')
  return text[0].toUpperCase() + text.slice(1)
}

function cleanStack(stack) {
  if (!stack) return ''
  return String(stack)
    .replaceAll(location.origin, '')
    .replaceAll(/[?&]t=\d+/g, '')
    .replaceAll(/\?v=[\da-f]+/g, '')
    .trim()
}

function messageOf(error) {
  if (error instanceof Error) return (error.name && error.name !== 'Error' ? error.name + ': ' : '') + error.message
  return String(error?.message ?? error)
}

function providerName(message) {
  return message.match(/<?\b([A-Z]\w*Provider)\b/)?.[1] ?? null
}

const SERVER_COMPONENT = {
  label: 'Server Component',
  title: 'This is an async Server Component',
  hint: 'Element renders client components — preview a child client component instead.',
}

const LOAD_FAILURES = {
  load: { label: 'Load error', hint: 'Fix the error and save. The preview reloads when the file changes.' },
  config: { label: 'Config error', hint: 'Fix element.config and save. The preview reloads when the file changes.' },
}

/**
 * Turns a thrown value into what the panel shows. `where` is render, load, config or async; an async
 * component never throws, so `error` is unused for async.
 */
function describeError(error, { where = 'render', name, file, props, hasWrapper } = {}) {
  if (where === 'async') {
    return { ...SERVER_COMPONENT, message: '', code: '', frame: '', stack: '', componentStack: '' }
  }
  const label = name ? (name === 'default' ? 'The default export' : '<' + name + '>') : 'This component'
  const message = messageOf(error)
  const details = {
    label: 'Render error',
    title: label + ' threw an error',
    hint: '',
    message,
    code: '',
    frame: typeof error?.frame === 'string' ? error.frame.trim() : '',
    stack: cleanStack(error?.stack),
    componentStack: '',
  }
  const info = errorInfo(error)
  if (info) {
    return { ...details, label: humanize(info.kind), title: info.title, hint: info.hint ?? '' }
  }
  if (ASYNC_PATTERN.test(message)) return { ...details, ...SERVER_COMPONENT }
  if (LOAD_FAILURES[where]) {
    return { ...details, ...LOAD_FAILURES[where], title: "Couldn't load " + (file || 'the component') }
  }
  if (CONTEXT_PATTERN.test(message)) {
    const provider = providerName(message) ?? 'YourProvider'
    return {
      ...details,
      label: 'Missing provider',
      title: label + ' needs a context provider',
      hint: hasWrapper
        ? 'Element is using your element.config wrapper. Add the provider this component expects to it.'
        : 'Wrap previews in your providers with a element.config.tsx at the project root:',
      code: hasWrapper ? '' : `// element.config.tsx\nexport default {\n  wrapper: ({ children }) => (\n    <${provider}>{children}</${provider}>\n  ),\n}`,
    }
  }
  if (error instanceof TypeError && PROPS_PATTERN.test(message)) {
    const keys = Object.keys(props ?? {})
    return {
      ...details,
      label: 'Missing props',
      title: label + ' may need props',
      hint:
        'It read a value that wasn’t passed in. Set props in the Props tab of the Element menu or with --props, ' +
        'or provide the data through a element.config.tsx wrapper. ' +
        (keys.length ? 'Current props: ' + keys.join(', ') + '.' : 'No props are set.'),
    }
  }
  return details
}

// ───── Error panel ─────
const darkPanel = `
    --pe-bg: #1a1a1a; --pe-surface: #111111; --pe-line: #ffffff1a; --pe-text: #f0f0f0;
    --pe-muted: #a3a3a3; --pe-subtle: #757575; --pe-button: #242424; --pe-button-hover: #2e2e2e;
`
const panelStyle = `
  .show-element-panel {
    --pe-bg: #ffffff; --pe-surface: #f5f5f5; --pe-line: #e5e5e5; --pe-text: #171717;
    --pe-muted: #6b6b6b; --pe-subtle: #8f8f8f; --pe-button: #ffffff; --pe-button-hover: #f0f0f0;
    --pe-sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --pe-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    box-sizing: border-box; max-width: 600px; margin: max(24px, 10vh) auto 24px; padding: 0 20px;
    color: var(--pe-text); font: 13px/1.5 var(--pe-sans); text-align: left; -webkit-font-smoothing: antialiased;
  }
  html.dark .show-element-panel {${darkPanel}}
  @media (prefers-color-scheme: dark) {
    html:not(.light):not(.dark) .show-element-panel {${darkPanel}}
  }
  .show-element-panel *, .show-element-panel *::before { box-sizing: border-box }
  .show-element-panel .pe-card {
    background: var(--pe-bg); border: 1px solid var(--pe-line); border-radius: 12px; padding: 20px 22px;
  }
  .show-element-panel .pe-label {
    margin: 0 0 6px; color: var(--pe-subtle); font: 500 11px/16px var(--pe-sans); letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .show-element-panel .pe-title { margin: 0; color: var(--pe-text); font: 600 15px/22px var(--pe-sans); letter-spacing: -0.005em }
  .show-element-panel .pe-hint { margin: 6px 0 0; color: var(--pe-muted); font: 13px/20px var(--pe-sans); text-wrap: pretty }
  .show-element-panel .pe-code, .show-element-panel .pe-message, .show-element-panel .pe-stack {
    margin: 14px 0 0; padding: 10px 12px; overflow: auto; border: 1px solid var(--pe-line); border-radius: 8px;
    background: var(--pe-surface); color: var(--pe-text); font: 12px/18px var(--pe-mono); white-space: pre;
    tab-size: 2;
  }
  .show-element-panel .pe-message { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px }
  .show-element-panel .pe-stack { margin-top: 8px; max-height: 280px; color: var(--pe-muted) }
  .show-element-panel details { margin: 14px 0 0 }
  .show-element-panel summary {
    display: inline-flex; align-items: center; gap: 6px; cursor: pointer; color: var(--pe-muted);
    font: 500 12px/18px var(--pe-sans); list-style: none; user-select: none; -webkit-user-select: none;
  }
  .show-element-panel summary::-webkit-details-marker { display: none }
  .show-element-panel summary::before {
    content: ""; width: 5px; height: 5px; border: solid currentColor; border-width: 0 1.5px 1.5px 0;
    transform: rotate(-45deg); transition: transform 140ms ease;
  }
  .show-element-panel details[open] summary::before { transform: rotate(45deg) translate(-1px, -1px) }
  .show-element-panel summary:hover { color: var(--pe-text) }
  .show-element-panel .pe-actions { display: flex; gap: 8px; margin: 16px 0 0 }
  .show-element-panel button {
    appearance: none; margin: 0; padding: 5px 12px; border: 1px solid var(--pe-line); border-radius: 7px;
    background: var(--pe-button); color: var(--pe-text); font: 500 12px/18px var(--pe-sans); cursor: pointer;
  }
  .show-element-panel button:hover { background: var(--pe-button-hover) }
  .show-element-panel button:focus-visible, .show-element-panel summary:focus-visible, .show-element-panel a:focus-visible {
    outline: 2px solid var(--pe-muted); outline-offset: 2px
  }
  .show-element-panel ul { margin: 10px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 6px }
  .show-element-panel a {
    display: inline-block; padding: 3px 10px; border: 1px solid var(--pe-line); border-radius: 7px;
    background: var(--pe-button); color: var(--pe-text); font: 500 12px/18px var(--pe-mono); text-decoration: none;
  }
  .show-element-panel a:hover { background: var(--pe-button-hover) }
  html[data-show-element-error] vite-error-overlay { display: none }
  html[data-show-element-error]:not([data-show-element-background]) { background: #f5f5f5 }
  html.dark[data-show-element-error]:not([data-show-element-background]) { background: #111111 }
  html[data-show-element-error]:not([data-show-element-background]) body { background: transparent }
`

function ErrorPanel({ details, action }) {
  const trace = [details.componentStack && 'Component stack' + details.componentStack, details.stack]
    .filter(Boolean)
    .join('\n\n')
  return h(
    'section',
    { className: 'show-element-panel', role: 'alert', 'aria-labelledby': 'show-element-error-title' },
    h(
      'div',
      { className: 'pe-card' },
      h('p', { className: 'pe-label' }, details.label),
      h('h1', { className: 'pe-title', id: 'show-element-error-title' }, details.title),
      details.hint && h('p', { className: 'pe-hint' }, details.hint),
      details.code && h('pre', { className: 'pe-code' }, details.code),
      details.message && details.message !== details.title &&
        h('pre', { className: 'pe-message', 'data-show-element-error-message': '' }, details.message),
      details.frame && h('pre', { className: 'pe-code' }, details.frame),
      trace && h('details', null, h('summary', null, 'Stack trace'), h('pre', { className: 'pe-stack' }, trace)),
      action && h('div', { className: 'pe-actions' }, h('button', { type: 'button', onClick: action.run }, action.label)),
    ),
  )
}

function markError(on) {
  document.documentElement.toggleAttribute('data-show-element-error', on)
}

let lastReport = ''
/**
 * Tells the shell whether the preview rendered (`details` null) or failed, so a comparison can mark the
 * variant and tell the agent. Repeats only for a new revision: an error that outlives a change is news.
 */
function reportError(details, revision) {
  if (window.parent === window) return
  const error = details ? { title: details.title, message: details.message } : null
  const key = JSON.stringify([error, revision])
  if (key === lastReport) return
  lastReport = key
  window.parent.postMessage({ type: 'show-element:error', error }, location.origin)
}

class PreviewBoundary extends Component {
  state = { error: null, componentStack: '', revision: this.props.revision }

  static getDerivedStateFromError(error) {
    return { error: { value: error } }
  }

  static getDerivedStateFromProps(props, state) {
    if (props.revision !== state.revision) return { error: null, componentStack: '', revision: props.revision }
    return null
  }

  componentDidCatch(_error, info) {
    this.setState({ componentStack: info?.componentStack ?? '' })
  }

  componentDidMount() {
    markError(this.state.error !== null)
    reportError(this.state.error && describeError(this.state.error.value, this.props.context), this.props.revision)
  }

  componentDidUpdate() {
    this.componentDidMount()
  }

  render() {
    if (this.state.error === null) return this.props.children
    const details = describeError(this.state.error.value, this.props.context)
    details.componentStack = cleanStack(this.state.componentStack)
      .split('\n')
      .map(line => line.trim() && '\n  ' + line.trim())
      .join('')
    return h(ErrorPanel, {
      details,
      action: { label: 'Try again', run: () => this.setState({ error: null, componentStack: '' }) },
    })
  }
}

// A failed transform only reaches the browser as "Failed to fetch dynamically imported module"; Vite sends the
// real error (file, code frame, location) over its socket, sometimes before the import rejects.
const FETCH_FAILURE = /dynamically imported module|Importing a module script failed|Failed to fetch/i
let latestViteError = null
let onViteError = null
if (import.meta.hot) {
  import.meta.hot.on('vite:error', (payload) => {
    latestViteError = payload?.err ?? null
    onViteError?.()
  })
}

function isComponent(value) {
  return (
    typeof value === 'function' ||
    [Symbol.for('react.memo'), Symbol.for('react.forward_ref'), Symbol.for('react.lazy')].includes(
      value?.$$typeof,
    )
  )
}

/**
 * Tells the shell how tall the rendered content is, so a comparison can size its tiles to fit.
 * Measures the root's children, not the page, which a centered layout stretches to the frame.
 */
function reportSize(container) {
  let last = -1
  const measure = () => {
    let top = Infinity
    let bottom = -Infinity
    for (const child of container.children) {
      const box = child.getBoundingClientRect()
      top = Math.min(top, box.top)
      bottom = Math.max(bottom, box.bottom)
    }
    const height = bottom > top ? Math.ceil(bottom - top) : 0
    if (height === last) return
    last = height
    window.parent.postMessage({ type: 'show-element:size', height }, location.origin)
  }
  const sizes = new ResizeObserver(measure)
  const watchChildren = () => {
    sizes.disconnect()
    for (const child of container.children) sizes.observe(child)
    measure()
  }
  new MutationObserver(watchChildren).observe(container, { childList: true })
  watchChildren()
}

/**
 * Called by the frame entry that engine/frame-entry.ts appends to this file's source.
 * Mounts the preview into #root. `options.loadError` comes from a failed dynamic import of the
 * component (`where: 'load'`) or element.config (`where: 'config'`); the panel replaces the component.
 * `options.framework` (engine/tanstack-runtime.js) can turn exports into components with `adapt` and
 * wrap the rendered component with `wrap`.
 */
export function mountPreview(moduleExports, Wrapper, initial, apiUrl, options = {}) {
  const container = document.querySelector('#root')
  // React Refresh makes the entry import itself to read its exports. When Vite has seen the entry change
  // (it was written just before the page loaded), that import carries ?t= and runs a second copy first.
  if (container.showElementMounted) return
  container.showElementMounted = true
  const root = createRoot(container)
  const loadError = options.loadError ?? null
  const file = options.file ?? ''
  const framework = options.framework ?? null
  const adapted = framework && !loadError ? framework.adapt(moduleExports) : { exports: moduleExports, preferred: null }
  const exports = adapted.exports
  const names = Object.keys(exports ?? {}).filter(
    (name) => (name === 'default' || /^[A-Z]/.test(name)) && isComponent(exports[name]),
  )
  const auto = names.includes(adapted.preferred) ? adapted.preferred
    : names.includes('default') ? 'default' : names.length === 1 ? names[0] : null
  const managed = window.parent !== window && new URLSearchParams(location.search).has('show-element-frame')
  const surface = document.createElement('style')
  surface.textContent = `
    html[data-show-element-background] { background: var(--show-element-surface) !important }
    html[data-show-element-background] body, html[data-show-element-background] #root { background: transparent !important }
    html[data-show-element-outlines] #root * { outline: 1px solid rgba(114, 178, 255, 0.5) !important; outline-offset: -1px }
    html[data-show-element-layout=centered] body, html[data-show-element-layout=padded] body { margin: 0 }
    html[data-show-element-layout=padded] #root:not(:has(> .show-element-panel)) { box-sizing: border-box; padding: 24px }
    html[data-show-element-layout=centered] #root:not(:has(> .show-element-panel)) {
      box-sizing: border-box; min-height: 100vh; padding: 24px;
      display: flex; flex-direction: column; align-items: safe center; justify-content: safe center;
    }
  ` + panelStyle
  document.head.append(surface)
  let revision = -1
  let lastTheme
  const fetchFailed = loadError !== null && FETCH_FAILURE.test(messageOf(loadError))
  // Vite's error can arrive after the first paint; show it as soon as it does.
  if (fetchFailed) onViteError = () => lastTheme !== undefined && showLoadError()

  function showPanel(details, action) {
    markError(true)
    reportError(details, revision)
    root.render(h(ErrorPanel, { details, action }))
  }

  function showLoadError() {
    const viteError = fetchFailed ? latestViteError : null
    const source = viteError && !errorInfo(loadError) ? viteError : loadError
    const details = describeError(source, { where: options.where ?? 'load', file })
    if (source === viteError) {
      // Vite messages repeat the absolute path and often the code frame that is shown separately.
      let message = String(viteError.message ?? '')
      if (viteError.id) message = message.replaceAll(viteError.id, viteError.id.split('/').pop())
      if (details.frame) message = message.split('\n\n')[0]
      details.message = message.trim()
    }
    showPanel(details, { label: 'Reload', run: () => location.reload() })
  }

  function paint(state, theme) {
    const stage = state.stage
    if (state.revision === revision && theme === lastTheme) return
    revision = state.revision
    lastTheme = theme
    const html = document.documentElement
    html.classList.toggle('dark', theme === 'dark')
    html.classList.toggle('light', theme === 'light')
    html.dataset.theme = theme
    html.style.colorScheme = theme

    if (loadError) {
      showLoadError()
      return
    }

    const name = (!managed && new URLSearchParams(location.search).get('export')) || state.export || auto
    if (managed) {
      window.parent.postMessage({ type: 'show-element:exports', names, active: name }, location.origin)
    }
    if (!name || !Object.hasOwn(exports, name) || !isComponent(exports[name])) {
      const title = name
        ? 'Cannot render export: ' + name
        : names.length
          ? 'Select a component export'
          : 'No renderable component exports found.'
      markError(false)
      // Without a name it's a file browser asking for a pick; a missing export is a failure.
      reportError(name ? { title, message: '' } : null, revision)
      const links = names.map((candidate) => {
        const url = new URL(location.href)
        url.searchParams.set('export', candidate)
        const onClick = managed ? event => {
          event.preventDefault()
          window.parent.postMessage({ type: 'show-element:select', name: candidate }, location.origin)
        } : undefined
        return h('li', { key: candidate }, h('a', { href: url.href, onClick }, candidate))
      })
      root.render(
        h('main', { className: 'show-element-panel' },
          h('div', { className: 'pe-card' },
            h('p', { className: 'pe-label' }, file || 'Exports'),
            h('p', { className: 'pe-title' }, title),
            !names.length && h('p', { className: 'pe-hint' }, 'Export a component (a function or memo/forwardRef) from this file to preview it.'),
            links.length > 0 && h('ul', null, links))),
      )
      return
    }
    const context = { name, file, props: state.props, hasWrapper: Boolean(Wrapper) }
    if (isAsyncComponent(exports[name])) {
      showPanel(describeError(null, { ...context, where: 'async' }))
      return
    }
    const element = h(exports[name], state.props)
    const component = framework ? framework.wrap(element, exports[name]) : element
    const preview = Wrapper ? h(Wrapper, { stage, theme }, component) : component
    root.render(h(PreviewBoundary, { key: state.resetKey, revision, context }, preview))
  }

  function render(state, resolvedTheme) {
    const stage = state.stage
    const theme = resolvedTheme ?? (stage.theme === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : stage.theme)
    if (state.revision < revision) return
    const html = document.documentElement
    // The surface is plain CSS, so a colour being picked repaints without a React render.
    html.toggleAttribute('data-show-element-background', stage.background !== null)
    html.style.setProperty('--show-element-surface', stage.background ?? '')
    html.dataset.showElementLayout = stage.layout
    paint(state, theme)
  }

  if (managed) {
    const receive = event => {
      if (event.source !== window.parent || event.origin !== location.origin) return
      if (event.data?.type === 'show-element:render') {
        render(event.data.state, event.data.theme)
      } else if (event.data?.type === 'show-element:inspect') {
        document.documentElement.toggleAttribute('data-show-element-outlines', Boolean(event.data.outlines))
      }
    }
    window.addEventListener('message', receive)
    window.parent.postMessage({ type: 'show-element:ready', names, auto }, location.origin)
    reportSize(container)
    if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('message', receive))
  } else if (apiUrl) {
    const events = new EventSource(apiUrl + '/events')
    // The server sends its current snapshot on every connection, including reconnects.
    events.onmessage = (event) => render(JSON.parse(event.data))
    if (import.meta.hot) import.meta.hot.dispose(() => events.close())
  } else {
    render(initial)
  }
}
