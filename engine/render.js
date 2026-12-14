// This module is compiled by the target so the component and renderer share React.
import { Component, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'

const h = createElement

// ───── Error descriptions ─────
// Element shims attach `error.showElement = { title, hint }` so they can explain themselves.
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

const SAVE_NOTE = 'Save the file and the preview comes back'

/** Not a failure: Element doesn't render async Server Components. */
const serverComponent = (who) => ({
  failed: false,
  title: who + ' is an async Server Component',
  hint: 'Element renders client components. Open one that it renders instead.',
})

/** Who a sentence is about: the component's own name where it has one. */
function whoOf(name, component) {
  const own = component?.displayName ?? component?.type?.name ?? component?.render?.name ?? component?.name
  if (own && own !== 'default') return own
  return name && name !== 'default' ? name : 'This component'
}

/**
 * Turns a thrown value into what the panel shows: one sentence (`title`), the error's own `message`, at most one
 * line of advice (`hint`, with `code` when there is something to add), and `failed` when it is a failure rather
 * than something Element doesn't do. `where` is render, load, config or async; for async, `error` is unused.
 */
function describeError(error, { where = 'render', who = 'This component', file, hasWrapper } = {}) {
  if (where === 'async') return { ...serverComponent(who), message: '', stack: '' }
  const message = messageOf(error)
  const details = {
    failed: true,
    title: who + ' crashed while rendering',
    hint: '',
    note: '',
    message,
    code: '',
    focus: '',
    frame: typeof error?.frame === 'string' ? error.frame.trim() : '',
    line: error?.loc?.line ?? null,
    stack: cleanStack(error?.stack),
    componentStack: '',
  }
  const info = errorInfo(error)
  if (info) return { ...details, title: info.title, hint: info.hint ?? '' }
  if (ASYNC_PATTERN.test(message)) return { ...details, ...serverComponent(who) }
  if (where === 'load' || where === 'config') {
    return { ...details, title: 'Couldn\u2019t load ' + (file || 'the component'), note: SAVE_NOTE, stack: '' }
  }
  if (CONTEXT_PATTERN.test(message)) {
    const provider = providerName(message)
    const tag = provider ?? 'YourProvider'
    return {
      ...details,
      title: provider ? `${who} needs a ${provider} around it` : who + ' needs a context provider',
      hint: hasWrapper ? 'Add it to the wrapper in your element.config' : 'Give previews the provider in element.config.tsx at your project root',
      code: hasWrapper ? '' : `export default {\n  wrapper: ({ children }) => <${tag}>{children}</${tag}>,\n}`,
      focus: hasWrapper ? '' : `<${tag}>{children}</${tag}>`,
    }
  }
  if (error instanceof TypeError && PROPS_PATTERN.test(message)) {
    return { ...details, needsProps: true, title: who + ' needs props to render' }
  }
  return details
}

// A code frame from Vite or esbuild: `  4 |   </section>`, Babel's `> 4 | …`, and a caret line under the failure.
const FRAME_ROW = /^\s*(>)?\s*(\d+)\s*\|(.*)$/
const FRAME_CARET = /^\s*\|\s*\^/
/** A code frame as rows of { number, code, failed }. */
function frameRows(frame, line) {
  if (!frame) return []
  const rows = []
  for (const text of frame.split('\n')) {
    const row = FRAME_ROW.exec(text)
    if (row) rows.push({ number: Number(row[2]), code: row[3].trimEnd(), failed: Boolean(row[1]) })
    else if (FRAME_CARET.test(text) && rows.length) rows[rows.length - 1].failed = true
  }
  if (line && !rows.some((row) => row.failed)) for (const row of rows) row.failed = row.number === line
  // Blank lines at either end say nothing; the frame's own separator and shared indentation go too.
  while (rows.length && !rows[0].code && !rows[0].failed) rows.shift()
  while (rows.length && !rows[rows.length - 1].code && !rows[rows.length - 1].failed) rows.pop()
  const indent = Math.min(...rows.filter((row) => row.code).map((row) => /^ */.exec(row.code)[0].length))
  for (const row of rows) row.code = row.code.slice(Number.isFinite(indent) ? indent : 0)
  return rows
}

// ───── Error panel ─────
const darkPanel = `
    --pe-bg: #111111; --pe-ink: #ededed; --pe-body: #c8c8c8; --pe-dim: #8f8f8f; --pe-faint: #5c5c5c;
    --pe-row: #1c1c1c; --pe-red: #f26b6b; --pe-rule: #4a4a4a;
`
const panelStyle = `
  .show-element-panel {
    --pe-bg: #ffffff; --pe-ink: #141414; --pe-body: #3d3d3d; --pe-dim: #6b6b6b; --pe-faint: #a3a3a3;
    --pe-row: #f5f5f5; --pe-red: #e5484d; --pe-rule: #cfcfcf;
    --pe-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --pe-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    box-sizing: border-box; padding: clamp(32px, 14vh, 128px) clamp(24px, 10vw, 128px) 48px;
    color: var(--pe-ink); font: 14px/20px var(--pe-sans); text-align: left; -webkit-font-smoothing: antialiased;
  }
  html.dark .show-element-panel {${darkPanel}}
  @media (prefers-color-scheme: dark) {
    html:not(.light):not(.dark) .show-element-panel {${darkPanel}}
  }
  .show-element-panel *, .show-element-panel *::before, .show-element-panel *::after { box-sizing: border-box }
  .show-element-panel .pe-where {
    display: flex; align-items: center; gap: 10px; margin: 0 0 14px; min-width: 0;
    color: var(--pe-dim); font: 13px/20px var(--pe-mono);
  }
  .show-element-panel .pe-where span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
  .show-element-panel .pe-dot { flex: none; width: 7px; height: 7px; border-radius: 99px; background: var(--pe-red) }
  .show-element-panel .pe-line { flex: none; color: var(--pe-faint) }
  .show-element-panel .pe-title {
    margin: 0 0 18px; max-width: 760px; color: var(--pe-ink); font: 300 30px/38px var(--pe-sans);
    letter-spacing: -0.015em; text-wrap: balance;
  }
  .show-element-panel .pe-message {
    margin: 0 0 40px; max-width: 680px; max-height: 240px; overflow: auto; color: var(--pe-ink);
    font: 15px/24px var(--pe-mono); white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .show-element-panel .pe-hint { margin: 0 0 40px; max-width: 680px; color: var(--pe-dim); font: 15px/24px var(--pe-sans); text-wrap: pretty }
  /* Advice with code to add reads as the code's caption. */
  .show-element-panel .pe-hint:has(+ .pe-code) { margin: 0 0 12px; font: 14px/20px var(--pe-sans) }
  .show-element-panel .pe-code {
    margin: 0 0 40px; overflow-x: auto; color: var(--pe-faint); font: 13px/22px var(--pe-mono); white-space: pre; tab-size: 2;
  }
  .show-element-panel .pe-code b { color: var(--pe-ink); font-weight: 400 }
  /* Rows hang 12px left of the text, so a highlighted row's fill frames the line numbers. */
  .show-element-panel .pe-frame { margin: -12px 0 40px -12px; max-width: 692px; overflow-x: auto; font: 13px/26px var(--pe-mono) }
  .show-element-panel .pe-row { display: flex; width: max-content; min-width: 100%; padding: 0 12px; border-radius: 6px; white-space: pre }
  .show-element-panel .pe-row[data-failed] { background: var(--pe-row) }
  .show-element-panel .pe-n { flex: none; width: 36px; color: var(--pe-faint); user-select: none; -webkit-user-select: none }
  .show-element-panel .pe-row[data-failed] .pe-n { color: var(--pe-red) }
  .show-element-panel .pe-note { margin: 0 0 40px; color: var(--pe-dim) }
  .show-element-panel .pe-actions { display: flex; flex-wrap: wrap; gap: 12px 28px }
  .show-element-panel .pe-actions button {
    appearance: none; margin: 0; padding: 0; border: 0; background: none; color: var(--pe-dim);
    font: 14px/20px var(--pe-sans); cursor: pointer;
  }
  .show-element-panel .pe-actions .pe-primary {
    color: var(--pe-ink); text-decoration: underline; text-decoration-color: var(--pe-rule); text-underline-offset: 4px;
  }
  .show-element-panel .pe-stack {
    margin: 20px 0 0; max-width: 680px; max-height: 320px; overflow: auto; color: var(--pe-dim);
    font: 12px/18px var(--pe-mono); white-space: pre;
  }
  .show-element-panel .pe-pick { margin: 14px 0 0 -12px; padding: 0; width: min(372px, calc(100% + 12px)); list-style: none }
  .show-element-panel .pe-pick a {
    display: flex; align-items: center; justify-content: space-between; height: 40px; padding: 0 12px;
    border-radius: 8px; color: var(--pe-body); font: 15px/20px var(--pe-sans); text-decoration: none;
  }
  .show-element-panel .pe-pick i { color: var(--pe-faint); font-style: normal; opacity: 0 }
  .show-element-panel .pe-pick a:is(:hover, :focus-visible) { background: var(--pe-row); color: var(--pe-ink); outline: 0 }
  .show-element-panel .pe-pick a:is(:hover, :focus-visible) i { opacity: 1 }
  @media (hover: hover) and (pointer: fine) {
    .show-element-panel .pe-actions button:hover { color: var(--pe-ink) }
    .show-element-panel .pe-actions .pe-primary:hover { text-decoration-color: currentColor }
  }
  .show-element-panel button:focus-visible { outline: 2px solid var(--pe-dim); outline-offset: 3px; border-radius: 2px }
  @media (max-width: 520px) {
    .show-element-panel .pe-title { font-size: 24px; line-height: 30px }
  }
  html[data-show-element-error] vite-error-overlay { display: none }
  html[data-show-element-error]:not([data-show-element-background]) { background: #ffffff }
  html.dark[data-show-element-error]:not([data-show-element-background]) { background: #111111 }
  html[data-show-element-error]:not([data-show-element-background]) body { background: transparent }
`

/** Where the panel is about: a red dot for a failure, the project path, and the line when there is one. */
function Where({ path, line, failed }) {
  return h(
    'p',
    { className: 'pe-where' },
    failed && h('i', { className: 'pe-dot', 'aria-hidden': true }),
    h('span', null, path),
    line && h('span', { className: 'pe-line' }, 'line ' + line),
  )
}

/** `code` with `focus`, the part to add, in full ink and the rest receding. */
function Code({ code, focus }) {
  const at = focus ? code.indexOf(focus) : -1
  return h(
    'pre',
    { className: 'pe-code' },
    at < 0 ? code : [code.slice(0, at), h('b', { key: 'focus' }, focus), code.slice(at + focus.length)],
  )
}

/** The panel for `details`; `actions` are buttons, the first underlined, ahead of the stack trace's own. */
function ErrorPanel({ details, path, actions = [] }) {
  const [stackOpen, setStackOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const trace = [details.componentStack && 'Component stack' + details.componentStack, details.stack]
    .filter(Boolean)
    .join('\n\n')
  const rows = frameRows(details.frame, details.line)
  const copy = () => navigator.clipboard?.writeText(details.code).then(() => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  })
  const buttons = details.code ? [{ label: copied ? 'Copied' : 'Copy config', run: copy }, ...actions] : actions
  return h(
    'section',
    { className: 'show-element-panel', role: 'alert', 'aria-labelledby': 'show-element-error-title' },
    path && h(Where, { path, line: rows.find((row) => row.failed)?.number, failed: details.failed }),
    h('h1', { className: 'pe-title', id: 'show-element-error-title' }, details.title),
    details.message && details.message !== details.title &&
      h('pre', { className: 'pe-message', 'data-show-element-error-message': '' }, details.message),
    details.hint && h('p', { className: 'pe-hint' }, details.hint),
    details.code && h(Code, details),
    rows.length > 0 && h(
      'div',
      { className: 'pe-frame' },
      rows.map((row) => h('div', { key: row.number, className: 'pe-row', 'data-failed': row.failed || undefined },
        h('span', { className: 'pe-n' }, row.number), row.code || ' ')),
    ),
    details.note && h('p', { className: 'pe-note' }, details.note),
    (buttons.length > 0 || trace) && h(
      'div',
      { className: 'pe-actions' },
      buttons.map((action, index) =>
        h('button', { key: action.label, type: 'button', onClick: action.run, className: index ? undefined : 'pe-primary' }, action.label)),
      trace && h('button', { type: 'button', onClick: () => setStackOpen(!stackOpen), 'aria-expanded': stackOpen },
        stackOpen ? 'Hide stack trace' : 'Stack trace'),
    ),
    stackOpen && h('pre', { className: 'pe-stack' }, trace),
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
function reportError(details, revision, providers = []) {
  if (window.parent === window) return
  // The session API accepts up to 8,000 characters per field, including compiler diagnostics.
  const error = details ? { title: details.title.slice(0, 8000), message: (details.message ?? '').slice(0, 8000) } : null
  const key = JSON.stringify([error, revision, providers])
  if (key === lastReport) return
  lastReport = key
  window.parent.postMessage({ type: 'show-element:error', error, revision, providers }, location.origin)
}

// Match the hooks' own diagnostics, never a generic mention of a provider.
function missingProvider(error) {
  if (errorInfo(error)) return null
  const message = messageOf(error)
  if (/\[next-auth\]:\s*`?useSession`? must be wrapped in a <SessionProvider\s*\/?>/.test(message)) return 'next-auth/react'
  if (message === 'No QueryClient set, use QueryClientProvider to set one') return '@tanstack/react-query'
  return null
}

async function previewProvider(id, load) {
  const mod = await load()
  if (id === 'next-auth/react') {
    // SessionProvider itself can fetch, poll or sync with other tabs. Provide the hook's context directly.
    const context = mod.SessionContext ?? mod.default?.SessionContext
    if (!context?.Provider) return null
    const value = { data: null, status: 'unauthenticated', update: async () => null }
    console.info('Element supplied a signed-out NextAuth session for this preview.')
    return child => h(context.Provider, { value }, child)
  }
  const { QueryClient, QueryClientProvider } = mod.QueryClient ? mod : mod.default ?? {}
  if (!QueryClient || !QueryClientProvider) return null
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  console.info('Element supplied an empty QueryClient with automatic queries disabled by default.')
  return child => h(QueryClientProvider, { client }, child)
}

class PreviewBoundary extends Component {
  state = { error: null, componentStack: '', revision: this.props.revision, providers: {} }

  static getDerivedStateFromError(error) {
    return { error: { value: error } }
  }

  static getDerivedStateFromProps(props, state) {
    if (props.revision !== state.revision) return { error: null, componentStack: '', revision: props.revision }
    return null
  }

  pendingProvider() {
    const { error, providers } = this.state
    const id = error && missingProvider(error.value)
    return id && this.props.loaders?.[id] && !Object.hasOwn(providers, id) ? id : null
  }

  async componentDidCatch(_error, info) {
    const componentStack = info?.componentStack ?? ''
    const id = this.pendingProvider()
    if (!id) return this.setState({ componentStack })
    const { error } = this.state
    // A failed import or incompatible library keeps the original error. Record even unsuccessful
    // attempts so a second exception from the same hook can never create a retry loop.
    const wrap = await previewProvider(id, this.props.loaders[id]).catch(() => null)
    this.setState(state => state.error !== error ? null : {
      providers: { ...state.providers, [id]: wrap },
      error: wrap ? null : error,
      componentStack: wrap ? '' : componentStack,
    })
  }

  componentDidMount() {
    if (this.pendingProvider()) return
    markError(this.state.error !== null)
    const providers = Object.keys(this.state.providers)
      .filter(id => this.state.providers[id])
      .map(id => id === 'next-auth/react' ? 'SessionProvider' : 'QueryClientProvider')
    reportError(this.state.error && describeError(this.state.error.value, this.props.context), this.props.revision, providers)
  }

  componentDidUpdate() {
    this.componentDidMount()
  }

  render() {
    if (this.state.error === null) {
      // Existing wrappers stay closest to the component and retain precedence.
      let child = this.props.children
      for (const wrap of Object.values(this.state.providers)) if (wrap) child = wrap(child)
      return child
    }
    if (this.pendingProvider()) return null
    const details = describeError(this.state.error.value, this.props.context)
    details.componentStack = cleanStack(this.state.componentStack)
      .split('\n')
      .map(line => line.trim() && '\n  ' + line.trim())
      .join('')
    const { context } = this.props
    const actions = [{ label: 'Try again', run: () => this.setState({ error: null, componentStack: '' }) }]
    // In the preview shell, props are one click away in its Props tab.
    if (details.needsProps && context.panel) {
      actions.unshift({ label: 'Set props', run: () => window.parent.postMessage({ type: 'show-element:props' }, location.origin) })
    }
    return h(ErrorPanel, { details, path: context.path, actions })
  }
}

// A failed transform only reaches the browser as "Failed to fetch dynamically imported module"; Vite sends the
// real error (file, code frame, location) over its socket, sometimes before the import rejects.
const FETCH_FAILURE = /dynamically imported module|Importing a module script failed|Failed to fetch/i
let latestViteError = null
let onViteError = null
function receiveViteError(error) {
  latestViteError = error
  onViteError?.()
}
if (import.meta.hot) import.meta.hot.on('vite:error', (payload) => receiveViteError(payload?.err ?? null))

// A static import in Vite's output: `import "/src/a.scss"` or `import { x } from "/src/b.ts"`.
const STATIC_IMPORT = /\bimport\s*(?:[^'"]*?\bfrom\s*)?["']([^"']+)["']/g

/**
 * The socket can deliver Vite's error before this module listens for it, and then it is gone. The browser
 * names the module it imported, not the one that failed, so walk that module's imports, requesting each again,
 * until Vite answers one with its error page and the error's JSON in it.
 */
async function fetchViteError(message) {
  const start = /https?:\/\/\S+/.exec(message)?.[0]
  if (!start || new URL(start).origin !== location.origin) return null
  const queue = [start]
  const seen = new Set()
  while (queue.length && seen.size < 60) {
    const url = queue.shift()
    if (seen.has(url)) continue
    seen.add(url)
    try {
      const response = await fetch(url)
      const text = await response.text()
      if (response.status === 500) {
        const json = /const error = (.*)\n/.exec(text)?.[1]
        return json ? JSON.parse(json) : null
      }
      if (!response.ok) continue
      for (const [, specifier] of text.matchAll(STATIC_IMPORT)) {
        // Pre-bundled dependencies and Vite's own modules compiled already; they are not what failed.
        if (specifier.startsWith('/@') || specifier.includes('/node_modules/')) continue
        const next = new URL(specifier, url)
        if (next.origin === location.origin) queue.push(next.href)
      }
    } catch {
      // A module that can't be fetched at all says nothing about which one failed; keep looking.
    }
  }
  return null
}

/** Code frames read from the person's own files, by file and the import they could not resolve. */
const sourceFrames = new Map()

/** Reads `id`, an absolute module path, as written and frames the line that imports `specifier`; null when it can't. */
async function sourceFrame(id, specifier) {
  const key = id + '\0' + specifier
  let found = null
  try {
    const { default: text } = await import(/* @vite-ignore */ import.meta.env.BASE_URL + '@fs' + id + '?raw')
    const lines = text.split('\n')
    const at = lines.findIndex((line) => line.includes("'" + specifier + "'") || line.includes('"' + specifier + '"'))
    if (at >= 0) {
      const first = Math.max(0, at - 1)
      const frame = lines.slice(first, at + 3).map((line, index) => (first + index === at ? '> ' : '  ') + (first + index + 1) + ' | ' + line)
      found = { frame: frame.join('\n'), line: at + 1 }
    }
  } catch {
    // The file can't be read as written: the panel goes without a frame.
  }
  sourceFrames.set(key, found)
  return found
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
  const path = options.path ?? ''
  const file = path.split('/').pop()
  // Vite names modules by absolute path; the panel names them from the project's directory.
  const projectRoot = (options.root ?? '').replace(/\/?$/, '/')
  // Whether the preview shell is the parent, so an error panel can offer what its panel does.
  let panel = false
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
  if (fetchFailed && !latestViteError) {
    fetchViteError(messageOf(loadError)).then((error) => error && !latestViteError && receiveViteError(error))
  }

  function showPanel(details, shownPath = path) {
    markError(true)
    reportError(details, revision)
    root.render(h(ErrorPanel, { details, path: shownPath }))
  }

  function showLoadError() {
    const viteError = fetchFailed ? latestViteError : null
    const source = viteError && !errorInfo(loadError) ? viteError : loadError
    const details = describeError(source, { where: options.where ?? 'load', file })
    let shownPath = path
    if (source === viteError) {
      const id = String(viteError.id ?? viteError.loc?.file ?? '').split('?')[0]
      // The module that failed can be one the component imports: a stylesheet, a helper.
      if (id) shownPath = id.startsWith(projectRoot) ? id.slice(projectRoot.length) : id
      const failedName = shownPath.split('/').pop()
      // Vite messages repeat the absolute path and often the code frame that is shown separately.
      let message = String(viteError.message ?? '')
      if (id) message = message.replaceAll(id, failedName)
      if (details.frame) message = message.split('\n\n')[0]
      message = message.trim()
      // Import analysis runs on the compiled module, so its frame shows code the person didn't write.
      if (viteError.plugin === 'vite:import-analysis') details.frame = ''
      const missing = /Failed to resolve import "([^"]+)"/.exec(message)
      if (missing) {
        // The person's own import line, read from the file as written.
        const own = sourceFrames.get(id + '\0' + missing[1])
        if (own === undefined) sourceFrame(id, missing[1]).then(() => latestViteError === viteError && showLoadError())
        Object.assign(details, {
          title: failedName + ' imports a file that isn\u2019t there',
          message: 'Failed to resolve import "' + missing[1] + '"',
          note: 'Create the file or fix the path, then save',
          frame: own?.frame ?? '',
          line: own?.line ?? null,
        })
      } else {
        if (details.frame || viteError.loc) {
          details.title = failedName + ' doesn\u2019t compile'
          details.line = viteError.loc?.line ?? null
        }
        // `Broken.tsx: Expected … (4:2)`: the file and position are shown already.
        if (message.startsWith(failedName + ':')) message = message.slice(failedName.length + 1).trimStart()
        details.message = message.replace(/\s*\(\d+:\d+\)$/, '').replace(/\.$/, '')
      }
    }
    showPanel(details, shownPath)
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
      const count = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][names.length] ?? names.length
      const title = name
        ? 'There\u2019s no ' + name + ' in ' + file
        : file + ' has ' + count + ' component' + (names.length === 1 ? '' : 's')
      markError(false)
      // Without a name it's a file browser asking for a pick; a missing export is a failure.
      reportError({ title, message: '' }, revision)
      const links = names.map((candidate) => {
        const url = new URL(location.href)
        url.searchParams.set('export', candidate)
        const onClick = managed ? event => {
          event.preventDefault()
          window.parent.postMessage({ type: 'show-element:select', name: candidate }, location.origin)
        } : undefined
        return h('li', { key: candidate }, h('a', { href: url.href, onClick }, candidate, h('i', { 'aria-hidden': true }, '\u2192')))
      })
      root.render(
        h('main', { className: 'show-element-panel' },
          path && h(Where, { path, failed: Boolean(name) }),
          h('h1', { className: 'pe-title' }, title),
          !names.length && h('p', { className: 'pe-hint' }, 'Export a function component from it to see it here.'),
          links.length > 0 && h('ul', { className: 'pe-pick' }, links)),
      )
      return
    }
    const component = exports[name]
    const context = { who: whoOf(name, component), path, hasWrapper: Boolean(Wrapper), panel }
    if (isAsyncComponent(component)) {
      showPanel(describeError(null, { ...context, where: 'async' }))
      return
    }
    const element = h(component, state.props)
    const framed = framework ? framework.wrap(element, component) : element
    const preview = Wrapper ? h(Wrapper, { stage, theme }, framed) : framed
    root.render(h(PreviewBoundary, { key: JSON.stringify([state.resetKey, name]), revision, context, loaders: options.providers }, preview))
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
        panel = Boolean(event.data.panel)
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
