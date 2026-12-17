// This module is compiled by the target so the component and renderer share React.
import { Component, Fragment, cloneElement, createContext, createElement, useContext, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

const h = createElement

// Only exact, top-level sample records have special meaning. Structured
// clone and JSON never have to carry React elements, refs or callbacks.
function ExampleComponent({ children, className, isOpen, open, showModal }) {
  if (isOpen === false || open === false || showModal === false) return null
  return children ?? h('svg', { 'aria-hidden': true, width: 16, height: 16, viewBox: '0 0 16 16', className },
    h('circle', { cx: 8, cy: 8, r: 5, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 }))
}

function exampleLabel(item) {
  if (item && typeof item === 'object') item = item.label ?? item.name ?? item.id ?? item.value
  return typeof item === 'string' || typeof item === 'number' ? String(item) : 'Example'
}

function sampleKind(value) {
  return value && typeof value === 'object' && Object.hasOwn(value, '$showElement') &&
    Object.keys(value).length === 1 && value.$showElement
}

// Select the entire map before importing modules or creating a query client.
// An omitted mode uses the project default, including when switching to Auto.
function forAuth(value, auth) {
  const marker = sampleKind(value)
  if (!marker || typeof marker !== 'object' || !Object.hasOwn(marker, 'byAuth')) return value
  const modes = marker.byAuth
  if (!modes || typeof modes !== 'object' || Array.isArray(modes) || Object.keys(marker).length !== 1) return null
  return Object.hasOwn(modes, auth ?? 'auto') ? modes[auth ?? 'auto'] : undefined
}

// Only explicit fixtures install a client. Cache misses, refetches and
// mutations go to a local error observable, never an implicit /graphql.
function OfflineApollo({ library, Provider, records, children }) {
  const [client] = useState(() => new library.ApolloClient({
    cache: new library.InMemoryCache().restore(records),
    link: new library.ApolloLink(operation => new library.Observable(observer => {
      observer.error(new Error('Apollo preview is offline. Check $showElementApolloCache or the fetch policy for ' +
        (operation.operationName || 'this operation') + '.'))
    })),
  }))
  useEffect(() => () => client.stop(), [client])
  return h(Provider, { client }, children)
}

// The router retains its route element. Pass the current preview through
// context so ordinary prop edits update it without resetting component state.
const RouteContent = createContext(null)
function PreviewRoute() {
  return useContext(RouteContent)
}

function RouteFailure({ library, expected }) {
  // React Router catches component failures. Send them back to Element
  // instead of treating the router's own error screen as a successful render.
  const error = library.useRouteError()
  if (expected && error === expected) return h(PreviewRoute)
  if (library.isRouteErrorResponse?.(error)) {
    const cause = error.status === 405 ? 'Preview routes do not run app actions.' : error.statusText
    throw new Error('React Router ' + error.status + ': ' + cause)
  }
  throw error
}

function validRouterFixture(fixture) {
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  if (!record(fixture) || Object.keys(fixture).some(key => !['loaderData', 'path', 'error', 'deferred'].includes(key))) return false
  const { path, loaderData, deferred, error } = fixture
  if (path !== undefined && (typeof path !== 'string' || !path.startsWith('/'))) return false
  if (error !== undefined) return typeof error === 'string' && error.trim() && loaderData === undefined && deferred === undefined
  if (deferred === undefined) return loaderData !== undefined
  return record(loaderData) && record(deferred) && Object.entries(deferred).every(([key, entry]) =>
    !Object.hasOwn(loaderData, key) && record(entry) && Object.keys(entry).length === 1 &&
    (Object.hasOwn(entry, 'resolves') || typeof entry.rejects === 'string'))
}

function routeData({ loaderData, deferred }) {
  if (!deferred) return loaderData
  const data = { ...loaderData }
  for (const [key, entry] of Object.entries(deferred)) {
    const promise = Object.hasOwn(entry, 'resolves') ? Promise.resolve(entry.resolves) : Promise.reject(new Error(entry.rejects))
    // A rejected value may never be read, or Await may subscribe after mount.
    // Handle it immediately while keeping the original rejection for Await.
    promise.catch(() => {})
    Object.defineProperty(data, key, { value: promise, enumerable: true })
  }
  return data
}

function DataRouterSample({ library, fixture, location, children }) {
  const [router] = useState(() => {
    const expected = fixture.error ? new Error(fixture.error) : undefined
    return library.createMemoryRouter([{
      id: 'preview', path: fixture.path ?? '*', element: h(PreviewRoute),
      errorElement: h(RouteFailure, { library, expected }),
    }], {
      initialEntries: [location ?? '/'],
      hydrationData: expected ? { errors: { preview: expected } } : { loaderData: { preview: routeData(fixture) } },
    })
  })
  useEffect(() => () => router.dispose(), [router])
  return h(RouteContent.Provider, { value: children }, h(library.RouterProvider, { router }))
}

// Keep each library hook in a dedicated component. Its instance survives
// ordinary prop edits, and context readers see the same object as the prop.
function FormSample({ library, children, editor }) {
  const form = library.useForm()
  return h(library.FormProvider, form, cloneElement(children, editor ? { form, editor } : { form }))
}

// Only seed primitive atoms. A custom write can dispatch actions or
// persist data outside this isolated store.
function atomModule(name) {
  const dot = name.indexOf('.')
  return dot < 0 ? 'jotai' : 'jotai:' + name.slice(0, dot)
}

// Simulate one app shortcut after mount, inside the preview only. A timer
// lets provider effects subscribe and is cancelled on StrictMode replay.
function ShortcutSample({ shortcut, children }) {
  useEffect(() => {
    const timer = setTimeout(() => {
      const { key, alt, shift, mod } = shortcut
      const letter = key.toUpperCase()
      const mac = /Mac|iPhone|iPad/.test(navigator.platform)
      const code = key === '/' ? 'Slash' : 'Key' + letter
      const which = key === '/' ? 191 : letter.charCodeAt(0)
      const init = {
        key, code, which, keyCode: which, ctrlKey: mod && !mac, metaKey: mod && mac,
        altKey: alt, shiftKey: shift, bubbles: true, cancelable: true,
      }
      const target = document.body
      const down = new KeyboardEvent('keydown', init)
      Object.defineProperty(down, Symbol.for('show-element.shortcut'), { value: true })
      target.dispatchEvent(down)
      target.dispatchEvent(new KeyboardEvent('keyup', init))
    }, 0)
    return () => clearTimeout(timer)
  }, [])
  return children
}

function AtomSample({ packages, values, children }) {
  const library = packages.get(atomModule(Object.keys(values)[0]))
  const [store] = useState(() => {
    const instance = library.createStore()
    const primitive = library.atom(null)
    for (const [name, value] of Object.entries(values)) {
      const { atoms } = packages.get(atomModule(name))
      const binding = name.slice(name.indexOf('.') + 1)
      const target = Object.hasOwn(atoms, binding) && atoms[binding]
      if (!target || !Object.hasOwn(target, 'init') || target.write !== primitive.write || target.read !== primitive.read) {
        throw Error('Expected a primitive Jotai atom exported as ' + name)
      }
      instance.set(target, nestedExample(value))
    }
    return instance
  })
  return h(library.Provider, { store }, children)
}

function plateDocument(kind) {
  return kind && typeof kind === 'object' && Object.keys(kind).length === 1 && Object.hasOwn(kind, 'plate')
    ? kind.plate : undefined
}

// A parent can position an overlay through a forwarded DOM ref. Keep the
// child in charge of its own markup and restore its styles on detach.
function RefBox({ rect, children }) {
  const [attach] = useState(() => {
    let restore
    return node => {
      restore?.()
      restore = undefined
      if (!node) return
      if (!(node instanceof HTMLElement)) throw Error('Ref box requires a forwarded HTML element.')
      const style = node.style
      const previous = { display: style.display, left: style.left, top: style.top, width: style.width, height: style.height }
      restore = () => Object.assign(style, previous)
      Object.assign(style, {
        display: 'block', left: rect.x + 'px', top: rect.y + 'px',
        width: rect.width + 'px', height: rect.height + 'px',
      })
    }
  })
  return cloneElement(children, { ref: attach })
}

function PlateSurface({ library, link, markdown, text, select, containerId, children }) {
  const editor = library.usePlateEditor({
    value: [{ type: 'p', children: [{ text }] }],
    plugins: [link?.LinkPlugin, markdown?.MarkdownPlugin].filter(Boolean),
  })
  useEffect(() => {
    // Select after PlateContent registers the DOM nodes. Do not focus the
    // iframe or take the keyboard away from the file tree or props editor.
    if (!select) return
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: text.length } })
    link?.triggerFloatingLink(editor, { focused: true })
  }, [editor, link, text, select])
  const content = h(library.PlateContent)
  return h(library.Plate, { editor }, containerId ? h('div', { id: containerId }, content) : content, children)
}

function ToastSample({ library, message, children }) {
  useEffect(() => {
    const id = library.toast(message, { duration: Infinity })
    return () => library.toast.dismiss(id)
  }, [library, message])
  return children
}

function EditorSample({ library, children, blocks }) {
  // Plate can normalize the tree in place. Never mutate the original fixture.
  const [options] = useState(() => blocks ? { value: structuredClone(blocks) } : undefined)
  const editor = library.usePlateEditor(options)
  return h(library.Plate, { editor }, cloneElement(children, { editor }))
}

// Only an explicit wrapper opts a JSON subtree into runtime samples.
// Hook and library samples still need a top-level prop and a package loader.
function nestedExample(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(nestedExample)
  const kind = sampleKind(value)
  if (kind === 'sample:motion' || kind === 'sample:dropdown') return value
  if (kind) return makeExample(kind) ?? value
  return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, nestedExample(v)]))
}

function dateSample(kind) {
  if (!kind || typeof kind !== 'object' || !Object.hasOwn(kind, 'date') ||
      Object.keys(kind).length !== 1 || !['string', 'number'].includes(typeof kind.date)) return
  const date = new Date(kind.date)
  if (Number.isFinite(date.getTime())) return date
}

// Query data supports dates but must never materialize functions or UI elements.
// Each observer gets a fresh copy, so mutations cannot reach another input.
function querySample(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(querySample)
  return dateSample(sampleKind(value)) ??
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, querySample(item)]))
}

function makeExample(kind, packages) {
  if (kind && typeof kind === 'object' && Object.keys(kind).length === 1) {
    if (Object.hasOwn(kind, 'date')) return dateSample(kind)
    if (Object.hasOwn(kind, 'object')) return nestedExample(kind.object)
    if (Object.hasOwn(kind, 'returns')) {
      const result = nestedExample(kind.returns)
      return () => result
    }
  }
  switch (kind) {
    case 'sample:motion': return packages.get(kind).motionValue(0)
    case 'sample:dropdown': return packages.get(kind)
    case 'sample:component': return ExampleComponent
    case 'sample:element': return h('span', null, 'Sample content')
    case 'sample:render': return props => {
      if (props && typeof props === 'object' && Object.keys(props).some(key =>
        /^(?:isOpen|open|visible|isVisible|show(?:\w*(?:Modal|Dialog))?)$/.test(key) && props[key] === false)) return null
      return h('span', null, 'Sample content')
    }
    case 'sample:form-input': return ({ field, fieldState } = {}) => {
      if (!field || typeof field.onChange !== 'function' || typeof field.name !== 'string') {
        throw new Error('sample:form-input expects a React Hook Form Controller render prop and a field name.')
      }
      return h('input', {
        type: 'text', name: field.name, 'aria-label': field.name, 'aria-invalid': fieldState?.invalid,
        value: field.value ?? '', disabled: field.disabled, onChange: field.onChange, onBlur: field.onBlur, ref: field.ref,
      })
    }
    case 'sample:noop': return () => {}
    case 'sample:predicate': return () => false
    case 'sample:label': return exampleLabel
    case 'sample:root': return document.getElementById('root')
    case 'sample:ref': return { current: null }
    case 'sample:map': return new Map()
    case 'sample:set': return new Set()
  }
}

// Keep refs, collections and functions stable during ordinary edits. Drop
// them on reset, export or account changes and when the marker is removed.
function previewProps(packages) {
  let previous
  const samples = new Map()
  return (props, key) => {
    if (previous !== key) samples.clear()
    previous = key
    let result = props
    for (const name of samples.keys()) if (!Object.hasOwn(props, name)) samples.delete(name)
    for (const name in props) {
      if (!Object.hasOwn(props, name)) continue
      const value = props[name]
      const kind = name === '$showElementContexts' ? { object: value }
        : (name === '$showElementWrap' || name === '$showElementSiblings') && Array.isArray(value)
        ? { object: value } : sampleKind(value)
      if (!kind) {
        samples.delete(name)
        continue
      }
      let entry = samples.get(name)
      const signature = typeof kind === 'object' ? JSON.stringify(kind) : kind
      if (entry?.signature !== signature || typeof entry.kind !== typeof kind) {
        samples.delete(name)
        const example = makeExample(kind, packages)
        if (example === undefined) continue
        entry = { kind, signature, example }
        samples.set(name, entry)
      }
      if (result === props) result = { ...props }
      result[name] = entry.example
    }
    return result
  }
}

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

const MISSING_REDUX = 'could not find react-redux context value; please ensure the component is wrapped in a <Provider>'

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
  // A null React dispatcher can surface during a dependency refresh.
  // Require a matching hook frame so null application props stay editable.
  const hook = /^TypeError: Cannot read properties of null \(reading '(use[A-Z]\w*)'\)$/.exec(message)?.[1]
  const caller = String(error?.stack).split('\n')[1] ?? ''
  if (/^Invalid hook call\./.test(message) ||
      (hook && caller.includes('.' + hook + ' (') && caller.includes('/node_modules/'))) {
    return {
      ...details,
      reloadFrame: true,
      title: 'React could not run a hook in ' + who,
      hint: 'Reload the preview. If this persists, check hook usage and whether the component and renderer share one React installation.',
    }
  }
  // Engines quote property names in access errors. A field named 'provider'
  // or 'context' alone does not indicate that a React wrapper is missing.
  const diagnostic = error instanceof TypeError
    ? message.replace(/(destructure property |reading |access property )(['"])[\w$]+\2/gi, '$1')
    : message
  if (/^useLoaderData must be used within a data router\./.test(message)) return {
    ...details,
    title: who + ' needs route data',
    hint: 'Set $showElementRouter in Props with loaderData matching the value returned by this route.',
    needsProps: true,
  }
  if (/^useRouteError must be used within a data router\./.test(message)) return {
    ...details,
    title: who + ' needs a route error',
    hint: 'Set $showElementRouter in Props to {"error":"Example error"} to preview the boundary.',
    needsProps: true,
  }
  if (message.includes('Could not find "client" in the context') && message.includes('<ApolloProvider>')) return {
    ...details,
    title: who + ' needs an Apollo client',
    hint: 'For offline data, set $showElementApolloCache in Props to a normalized cache including ROOT_QUERY. For a custom client, add ApolloProvider to your preview wrapper.',
    needsProps: true,
  }
  if (message === MISSING_REDUX) return {
    ...details,
    title: who + ' needs a Redux store',
    hint: 'Point --providers at your store or a zero-argument store factory, for example --providers redux=src/store.ts#makeStore.',
  }
  if (CONTEXT_PATTERN.test(diagnostic)) {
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
let replacingDocument = false
// Vite schedules a reload when a dependency changes identity. Pending
// dynamic imports may resolve before navigation. Don't mount a component
// or publish a report from a graph Vite has already discarded.
if (import.meta.hot) import.meta.hot.on('vite:beforeFullReload', payload => {
  if (payload.path === '*') replacingDocument = true
})

// During Vite optimization, a cold frame can link two versions of the
// same React or context module. They cannot share state within a document.
// Check React before mounting. Other chunks only justify a retry when
// the first commit actually fails. The iframe survives its own reload.
function retryMixedDependencies(details) {
  const frame = window.frameElement
  if (!frame || lastReport || frame.dataset.elementRetried === location.href ||
      !new URLSearchParams(location.search).has('show-element-frame')) return false
  // A confirmed React dispatcher failure can occur after the browser's
  // resource buffer filled, leaving just one version in the timing log.
  const retry = () => {
    replacingDocument = true
    frame.dataset.elementRetried = location.href
    location.reload()
    return true
  }
  if (details?.reloadFrame) return retry()
  const versions = new Map()
  for (const resource of performance.getEntriesByType('resource')) {
    if (resource.initiatorType !== 'script' || !resource.name.includes('/deps/')) continue
    if (!details && !/\/deps\/react(?:-dom_client)?\.js\?/.test(resource.name)) continue
    const url = new URL(resource.name)
    const version = url.searchParams.get('v')
    if (url.origin !== location.origin || !version || !url.pathname.endsWith('.js')) continue
    const previous = versions.get(url.pathname)
    if (previous && previous !== version) return retry()
    versions.set(url.pathname, version)
  }
  return false
}
/**
 * Tells the shell whether the preview rendered (`details` null) or failed, so a comparison can mark the
 * variant and tell the agent. Repeats only for a new revision: an error that outlives a change is news.
 */
function reportError(details, revision, providers = []) {
  if (replacingDocument || window.parent === window || (details && retryMixedDependencies(details))) return
  // A successful React commit may contain just text or nothing at all.
  document.documentElement.dataset.showElementRendered = String(revision)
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
  if (/^(?:@clerk\/react: )?[\w$]+ can only be used within the <ClerkProvider \/> component\.(?:\s|$)/.test(message)) return '@clerk/shared/react'
  if (/^useTRPC(?:Client)?\(\) can only be used inside of a <TRPCProvider>$/.test(message)) return 'trpc'
  // A standalone form or pending indicator can run against an idle route.
  // Never infer a loader value, route error, or application action.
  if (/^use(?:Navigation|Fetcher|Fetchers|Revalidator|Submit|FormAction) must be used within a data router\.(?:\s+See https:\/\/reactrouter\.com\/\S+)?$/.test(message)) return 'dataRouter'
  // React Router 8's Form reads the navigation context before useSubmit.
  if (/^TypeError: Cannot destructure property 'useTransitions' of '[^']+\.useContext\(\.\.\.\)' as it is null\.$/.test(message) &&
      /\/(?:deps\/react-router(?:-dom)?\.js|node_modules\/react-router(?:-dom)?\/dist\/[^?\n]+\.m?js)[?:]/.test(String(error.stack).split('\n')[1] ?? '')) return 'dataRouter'
  if (/^use(?:Routes|Location|Navigate|Href|Match|ResolvedPath|NavigationType)\(\) may be used only in the context of a <Router> component\.$/.test(message)) return 'react-router'
  if (message === MISSING_REDUX) return 'redux'
  if (/^Failed to call `use(?:Translations|Formatter)` because the context from `NextIntlClientProvider` was not found[.]/.test(message) ||
      message.startsWith('No intl context found. Have you configured the provider?')) return 'autoIntl'
  if (message === 'No QueryClient set, use QueryClientProvider to set one') return '@tanstack/react-query'
  // Link reads NavigationContext before calling a guarded router hook.
  // Check the throwing frame so an app's own null context stays an error.
  if (/^TypeError: Cannot destructure property 'basename' of '[^']+\.useContext\(\.\.\.\)' as it is null\.$/.test(message) &&
      /\bLinkWithRef\b.*\/(?:deps\/react-router(?:-dom)?\.js|node_modules\/react-router(?:-dom)?\/dist\/[^?\n]+\.m?js)[?:]/.test(String(error.stack).split('\n')[1] ?? '')) return 'react-router'
  // cmdk reads the absent store directly. Only recover when the failing
  // frame itself comes from cmdk, never from an unrelated store consumer.
  if (message === "TypeError: Cannot read properties of undefined (reading 'subscribe')" &&
      /\/(?:deps\/cmdk\.js|node_modules\/cmdk\/dist\/index\.m?js)(?:[?:]|$)/.test(String(error.stack).split('\n')[1] ?? '')) return 'cmdk'
  if (message === 'Plate hooks must be used inside a Plate or PlateController') return 'platejs/react'
  if (message === 'ContextError: useContext returned `undefined`. Seems you forgot to wrap component within <ChakraProvider />') return '@chakra-ui/react'
  if (message === 'Seems like you have not used ReactFlowProvider as an ancestor. Help: https://reactflow.dev/error#001') return '@xyflow/react'
  if (message === 'useDndMonitor must be used within a children of <DndContext>') return '@dnd-kit/core'
  if (/^TypeError: Cannot destructure property '[\w$]+' of 'useFormContext\(\.\.\.\)' as it is null\.$/.test(message)) return 'react-hook-form'
  if (/^`Tabs(?:Content|List|Trigger)` must be used within `Tabs`$/.test(message)) return 'radixTabs'
  if (message === '`Tooltip` must be used within `TooltipProvider`' ||
      /^`Tooltip(?:Trigger|Portal|Content)` must be used within `Tooltip`$/.test(message)) return 'radixTooltip'
  if (/^`Select(?:Trigger|Value|Item|Content)` must be used within `Select`$/.test(message) ||
      message === '`SelectLabel` must be used within `SelectGroup`' ||
      /^`SelectScroll(?:Up|Down)Button` must be used within `SelectContent`$/.test(message)) return 'radixSelect'
  if (/^`Dialog(?:Close|Title|Description|Trigger|Content|Overlay|Portal)` must be used within `Dialog`$/.test(message)) return 'radixDialog'
  if (/^`Popover(?:Portal|Content|Close|Trigger|Anchor)` must be used within `Popover`$/.test(message)) return 'radixPopover'
  if (/^`Menu(?:Item|CheckboxItem|RadioGroup|Group|Label|Separator)` must be used within `Menu`$/.test(message)) return 'radixDropdownMenu'
  if (message === '`Toast` must be used within `ToastProvider`') return 'radixToast'
  // Custom store hooks sometimes name the missing context instead of the
  // wrapper. Only an explicitly registered provider can satisfy the match.
  const missingStore = /^([A-Z][\w$]*) is missing (?:the|its|a) provider[.!]?$/.exec(message)
  if (missingStore) return missingStore[1].endsWith('Provider') ? missingStore[1] : missingStore[1] + 'Provider'
  const missingContext = /^Could not find ([A-Z][\w$]*Provider) context; You need to wrap the part of your app that calls [\w$]+\(\) in a <\1> provider\.$/.exec(message)
  if (missingContext) return missingContext[1]
  const local = /^(?:[\w$.]+(?:\(\))? )?must (?:only )?be (?:used|rendered|called|wrapped) (?:within|inside(?: of)?|in|with) (?:an? )?<?([A-Z][\w$]*Provider)(?:\s*\/?>)?[.!]?$/.exec(message)
  return local?.[1] ?? null
}

// Floating content needs a measured reference or Radix parks it above the
// viewport. Keep that reference out of the tab order and screenshot.
function previewAnchor(component) {
  return component ? h(component, { 'aria-hidden': true, tabIndex: -1, style: {
    visibility: 'hidden', display: 'inline-block', width: 1, height: 1, padding: 0, border: 0,
  } }) : null
}

function dropdownPreview(menu, child) {
  return h(menu.Root, { open: true, modal: false },
    h(menu.Trigger, null, 'Menu'), h(menu.Content, { 'aria-label': 'Preview menu' }, child))
}

function seedCache(client, entries) {
  for (const { key, data } of entries ?? []) {
    client.setQueryData(key, querySample(data))
  }
  return client
}

// Clerk's public hooks read a snapshot on first mount. Keep its fake client
// local to this frame, with no publishable key, tokens or hosted widgets.
function OfflineClerk({ Provider, session, children }) {
  const [explain, setExplain] = useState(false)
  const [snapshot] = useState(() => {
    const source = session?.data?.user
    const loading = session?.status === 'loading'
    const user = source ? {
      ...source,
      id: source.id || 'user_preview',
      firstName: source.firstName ?? source.name?.split(' ')[0] ?? 'Sam',
      fullName: source.fullName ?? source.name ?? source.firstName,
      primaryEmailAddress: source.email ? { emailAddress: source.email } : null,
    } : null
    const offline = async () => { setExplain(true) }
    const clerk = {
      loaded: !loading,
      addListener: () => () => {},
      openSignIn: offline,
      openSignUp: offline,
      redirectToSignIn: offline,
      redirectToSignUp: offline,
      signOut: offline,
      mountUserButton(el) { el.textContent = 'Preview account: ' + user?.firstName },
      unmountUserButton(el) { el.textContent = '' },
    }
    const initialState = loading ? undefined : {
      user, userId: user?.id ?? null,
      sessionClaims: user ? { sub: user.id } : null,
      sessionId: user ? 'sess_preview' : null,
      sessionStatus: user ? 'active' : null,
      orgId: user ? 'org_preview' : null,
      orgRole: user ? user.role ?? 'org:member' : null,
      orgPermissions: user ? [] : null,
    }
    return { clerk, initialState }
  })
  return h(Provider, snapshot, children,
    explain && h('p', { role: 'status' }, 'Offline preview. Change the account in Element controls → Auth.'))
}

async function previewProvider(id, load, error) {
  const mod = await load()
  if (id === '@clerk/shared/react') {
    if (!mod.ClerkContextProvider) return null
    return (child, auth, _queries, _cache, _mutations, session) =>
      h(OfflineClerk, { key: auth ?? 'auto', Provider: mod.ClerkContextProvider, session }, child)
  }
  if (id === 'autoIntl') {
    return child => {
      globalThis[Symbol.for('show-element.intl')] = mod.selection
      return h(mod.Provider, { locale: mod.selection.locale, messages: mod.messages }, child)
    }
  }
  if (id.endsWith('Provider')) {
    const { component, props } = mod
    if (typeof component !== 'function' && !component?.$$typeof) throw new Error('Check the export configured for ' + id + ' in --providers.')
    return child => h(component, props, child)
  }
  if (id === 'dataRouter') {
    if (!mod.createMemoryRouter || !mod.RouterProvider || !mod.useRouteError) return null
    const route = globalThis[Symbol.for('show-element.route')]
    const location = route && route.pathname + route.search + route.hash
    return child => h(DataRouterSample, { library: mod, fixture: {}, location }, child)
  }
  if (id === 'react-router' || id === 'react-router-dom') {
    return mod.MemoryRouter ? child => h(mod.MemoryRouter, null, child) : null
  }
  if (id === 'redux') {
    // The boundary owns the store. Ordinary edits reuse it and a remount
    // invokes the factory again. An exported singleton keeps its identity.
    const { Provider, source } = mod
    const store = typeof source === 'function' ? source() : source
    if (!Provider || !['getState', 'subscribe', 'dispatch'].every(key => typeof store?.[key] === 'function')) {
      throw new Error('Check --providers redux. Select an exported Redux store or a synchronous zero-argument store factory.')
    }
    return child => h(Provider, { store }, child)
  }
  if (id === 'cmdk') return mod.Command ? child => h(mod.Command, { label: 'Preview', shouldFilter: false }, child) : null
  if (id === 'platejs/react') {
    if (!mod.Plate || !mod.usePlateEditor) return null
    function PreviewEditor({ children }) {
      return h(mod.Plate, { editor: mod.usePlateEditor() }, children)
    }
    return child => h(PreviewEditor, null, child)
  }
  if (id === '@chakra-ui/react') {
    if (!mod.ChakraProvider || !mod.defaultSystem) return null
    return child => h(mod.ChakraProvider, { value: mod.defaultSystem }, child)
  }
  if (id === '@xyflow/react') return mod.ReactFlowProvider ? child => h(mod.ReactFlowProvider, null, child) : null
  if (id === '@dnd-kit/core') return mod.DndContext ? child => h(mod.DndContext, null, child) : null
  if (id === 'react-hook-form') {
    if (!mod.useForm || !mod.FormProvider) return null
    function PreviewForm({ children }) {
      return h(mod.FormProvider, mod.useForm(), children)
    }
    return child => h(PreviewForm, null, child)
  }
  // Use the failing primitive, since project wrappers often rename exports.
  if (id === 'radixTabs' && mod.Root && mod.List) {
    const trigger = messageOf(error).startsWith('`TabsTrigger`')
    return child => h(mod.Root, { defaultValue: child.props.value }, trigger ? h(mod.List, null, child) : child)
  }
  if (id === 'radixTooltip' && mod.Provider && mod.Root && mod.Trigger) {
    const part = messageOf(error).split('`')[1]
    return child => h(mod.Provider, { delayDuration: 0 }, part === 'Tooltip' ? child :
      part === 'TooltipTrigger' ? h(mod.Root, null, child) :
        h(mod.Root, { defaultOpen: true }, previewAnchor(mod.Trigger), child))
  }
  if (id === 'radixSelect' && mod.Root && mod.Group && mod.Content && mod.Viewport) {
    const part = messageOf(error).split('`')[1]
    if (part === 'SelectTrigger' || part === 'SelectValue') return child => h(mod.Root, null, child)
    if (part === 'SelectContent') return child => h(mod.Root, { defaultOpen: true }, previewAnchor(mod.Trigger), child)
    return child => h(mod.Root, { defaultOpen: true }, previewAnchor(mod.Trigger), h(mod.Content, { position: 'popper' },
      h(mod.Viewport, null, part === 'SelectLabel' ? h(mod.Group, null, child) : child)))
  }
  if (id === 'radixPopover' && mod.Root && /^`Popover(?:Portal|Content)`/.test(messageOf(error))) {
    return child => h(mod.Root, { defaultOpen: true, modal: false }, previewAnchor(mod.Anchor), child)
  }
  if (id === 'radixDialog' || id === 'radixPopover') return mod.Root ? child => h(mod.Root, { defaultOpen: true, modal: false }, child) : null
  if (id === 'radixDropdownMenu' && mod.Root && mod.Trigger && mod.Content) return child => dropdownPreview(mod, child)
  if (id === 'radixToast') {
    if (!mod.Provider || !mod.Viewport) return null
    return child => h(mod.Provider, null, child, h(mod.Viewport))
  }
  if (id === 'next-auth/react') {
    // SessionProvider itself can fetch, poll or sync with other tabs. Provide the hook's context directly.
    const context = mod.SessionContext ?? mod.default?.SessionContext
    if (!context?.Provider) return null
    const value = { data: null, status: 'unauthenticated', update: async () => null }
    console.info('Element supplied a signed-out NextAuth session for this preview.')
    return child => h(context.Provider, { value }, child)
  }
  if (id === 'trpc') {
    const [context, rpc, query] = mod
    const Provider = context.TRPCProvider ?? context.default?.TRPCProvider
    if (!Provider) throw new Error('The --trpc-context package must export TRPCProvider.')
    function OfflineTRPC({ children, fixtures, cache, mutations }) {
      const [queryClient] = useState(() => {
        const client = new query.QueryClient({
          defaultOptions: { queries: { enabled: false, retry: false }, mutations: { retry: false } },
        })
        // Seed disabled query observers too. Infinite queries wrap the
        // same synthetic procedure response as their first page.
        for (const [path, data] of Object.entries(fixtures ?? {})) {
          const parts = path.split('.')
          client.setQueryDefaults([parts, { type: 'query' }], {
            initialData: () => querySample(data), staleTime: Infinity,
          })
          client.setQueryDefaults([parts, { type: 'infinite' }], {
            initialData: () => ({ pages: [querySample(data)], pageParams: [null] }), staleTime: Infinity,
          })
        }
        return seedCache(client, cache)
      })
      // Direct client calls and explicit refetches use the same fixtures.
      // Never forward a request to the app, including mutations.
      const [trpcClient] = useState(() => rpc.createTRPCClient({ links: [rpc.httpLink({
        url: '/api/trpc',
        fetch: async (url, init) => {
          const path = /^\/api\/trpc\/([\w$.]+)(?:\?|$)/.exec(String(url))?.[1]
          const method = init?.method ?? 'GET'
          const values = method === 'GET' ? fixtures : method === 'POST' ? mutations : undefined
          if (values && path && Object.hasOwn(values, path)) {
            return Response.json({ result: { data: querySample(values[path]) } })
          }
          throw new Error('The Element preview tRPC client is offline.')
        },
      })] }))
      return h(query.QueryClientProvider, { client: queryClient }, h(Provider, { queryClient, trpcClient }, children))
    }
    return (child, auth, fixtures, cache, mutations) => h(OfflineTRPC, {
      key: JSON.stringify([auth, fixtures, cache, mutations]), fixtures, cache, mutations,
    }, child)
  }
  const { QueryClient, QueryClientProvider } = mod.QueryClient ? mod : mod.default ?? {}
  if (!QueryClient || !QueryClientProvider) return null
  function OfflineQuery({ children, cache }) {
    const [client] = useState(() => seedCache(new QueryClient({
      defaultOptions: { queries: { enabled: false, retry: false } },
    }), cache))
    return h(QueryClientProvider, { client }, children)
  }
  return (child, auth, fixtures, cache) => h(OfflineQuery, { key: JSON.stringify([auth, cache]), cache }, child)
}

const providerLabels = {
  'next-auth/react': ['SessionProvider'],
  '@clerk/shared/react': ['ClerkProvider'],
  dataRouter: ['RouterProvider'],
  'react-router': ['MemoryRouter'],
  'react-router-dom': ['MemoryRouter'],
  '@tanstack/react-query': ['QueryClientProvider'],
  redux: ['ReduxProvider'],
  trpc: ['QueryClientProvider', 'TRPCProvider'],
  cmdk: ['Command'],
  'platejs/react': ['Plate'],
  autoIntl: ['IntlProvider'],
  '@chakra-ui/react': ['ChakraProvider'],
  '@xyflow/react': ['ReactFlowProvider'],
  '@dnd-kit/core': ['DndContext'],
  'react-hook-form': ['FormProvider'],
  radixTabs: ['Tabs'],
  radixTooltip: ['TooltipProvider'],
  radixSelect: ['Select'],
  radixDialog: ['Dialog'],
  radixPopover: ['Popover'],
  radixToast: ['ToastProvider'],
  radixDropdownMenu: ['DropdownMenu'],
}

class PreviewBoundary extends Component {
  state = { error: null, componentStack: '', revision: this.props.revision, providers: {}, moved: [] }

  static getDerivedStateFromError(error) {
    return { error: { value: error } }
  }

  static getDerivedStateFromProps(props, state) {
    if (props.revision !== state.revision) return { error: null, componentStack: '', revision: props.revision }
    return null
  }

  pendingProvider() {
    const { error, providers } = this.state
    let id = error && missingProvider(error.value)
    if (id === 'autoIntl') {
      if (this.props.loaders?.NextIntlClientProvider) id = 'NextIntlClientProvider'
      else if (this.props.loaders?.IntlProvider) id = 'IntlProvider'
    }
    if (id === '@clerk/shared/react' && this.props.loaders?.ClerkProvider) id = 'ClerkProvider'
    if (id === '@chakra-ui/react' && this.props.loaders?.ChakraProvider) id = 'ChakraProvider'
    if (id === 'react-router' && !this.props.loaders?.[id]) id = 'react-router-dom'
    if (!id || !this.props.loaders?.[id]) return null
    if (providers.dataRouter && (id === 'react-router' || id === 'react-router-dom')) return null
    if (!Object.hasOwn(providers, id)) return id
    // A provider discovered later can itself depend on an earlier one.
    // Move an existing wrapper outward at most once, even in a cycle.
    if (!id.endsWith('Provider') || !providers[id] || this.state.moved.includes(id)) return null
    const local = Object.keys(providers).filter(key => providers[key] && key.endsWith('Provider'))
    return local.at(-1) === id ? null : id
  }

  async componentDidCatch(_error, info) {
    const componentStack = info?.componentStack ?? ''
    const id = this.pendingProvider()
    if (!id) return this.setState({ componentStack })
    const { error, providers, moved } = this.state
    if (providers[id]) {
      const { [id]: wrap, ...rest } = providers
      this.setState({ providers: { ...rest, [id]: wrap }, moved: [...moved, id], error: null, componentStack: '' })
      return
    }
    // A failed import or incompatible library keeps the original error. Record even unsuccessful
    // attempts so a second exception from the same hook can never create a retry loop.
    let failure = error
    const wrap = await previewProvider(id, this.props.loaders[id], error.value).catch(cause => {
      // Explicit context configuration should surface its own diagnostic.
      if (id === 'trpc' || id === 'redux' || id.endsWith('Provider')) failure = { value: cause }
      return null
    })
    this.setState(state => state.error !== error ? null : {
      providers: {
        ...state.providers,
        // A form can need data APIs after a link installed MemoryRouter.
        // Replace that fallback rather than nesting two routers.
        ...(id === 'dataRouter' && wrap ? { 'react-router': null, 'react-router-dom': null } : {}),
        // The tRPC provider owns its matching query client. Retire a previous
        // fallback so hooks and procedure options always share the same cache.
        ...(id === 'trpc' && wrap ? { '@tanstack/react-query': null } : {}),
        [id]: wrap,
      },
      error: wrap ? null : failure,
      componentStack: wrap ? '' : componentStack,
    })
  }

  componentDidMount() {
    if (this.pendingProvider()) return
    markError(this.state.error !== null)
    const providers = Object.keys(this.state.providers)
      .filter(id => this.state.providers[id])
      .flatMap(id => providerLabels[id] ?? [id])
    reportError(this.state.error && describeError(this.state.error.value, this.props.context), this.props.revision, providers)
  }

  componentDidUpdate() {
    this.componentDidMount()
  }

  render() {
    if (this.state.error === null) {
      // Local providers may consume the wrapper's theme or session. Built-in
      // fallbacks remain outside, so the wrapper can use them too.
      let child = this.props.children
      const entries = Object.entries(this.state.providers)
      for (const [id, wrap] of entries) if (wrap && id.endsWith('Provider')) child = wrap(child)
      child = this.props.shell(child)
      for (const [id, wrap] of entries) if (wrap && !id.endsWith('Provider')) child = wrap(child, this.props.auth, this.props.queries, this.props.cache, this.props.mutations, this.props.session)
      return child
    }
    if (this.pendingProvider()) return null
    const details = describeError(this.state.error.value, this.props.context)
    details.componentStack = cleanStack(this.state.componentStack)
      .split('\n')
      .map(line => line.trim() && '\n  ' + line.trim())
      .join('')
    const { context } = this.props
    const actions = details.reloadFrame
      ? [{ label: 'Reload preview', run: () => location.reload() }]
      : [{ label: 'Try again', run: () => this.setState({ error: null, componentStack: '' }) }]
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
  const signal = AbortSignal.timeout(5000)
  const seen = new Set()
  while (!signal.aborted && queue.length && seen.size < 60) {
    const url = queue.shift()
    if (seen.has(url)) continue
    seen.add(url)
    try {
      const response = await fetch(url, { signal })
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

// Provide structural HTML parents for fragments that have no standalone
// layout (table cells, list items, SVG paths). Never mount arbitrary tags.
const layoutTags = new Set([
  'div', 'section', 'main', 'nav', 'aside', 'ul', 'ol', 'dl', 'fieldset',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'select', 'svg', 'g',
])

// A class-based view can expose a static collection of child components
// consumed by its base render method. Only accept literal lists of local
// component identifiers and literal labels. Never invoke computed getters.
function classCollectionProps(component, props) {
  if (!component?.prototype?.isReactComponent || component.defaultProps) return props
  const render = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(component.prototype), 'render')?.value
  if (typeof render !== 'function') return props
  const body = Function.prototype.toString.call(render)
  const defaults = {}
  let collection = false
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(component))) {
    if (!/^[a-z]\w*$/.test(key) || Object.hasOwn(props, key) || !body.includes('.props.' + key)) continue
    const method = descriptor.value
    if (typeof method !== 'function' || method.length !== 0) continue
    const source = Function.prototype.toString.call(method)
    if (!source.startsWith(key + '()')) continue
    const value = /^\w+\(\)\s*\{\s*return\s+([\s\S]+?);?\s*\}$/.exec(source)?.[1]
    if (!value) continue
    const literal = /^(["'])([^"'\\\r\n]+)\1$/.exec(value)
    if (literal) defaults[key] = literal[2]
    else if (/^\[\s*[A-Z]\w*(?:\s*,\s*[A-Z]\w*)*\s*,?\s*\]$/.test(value)) {
      try {
        const items = method()
        if (!Array.isArray(items) || !items.every(isComponent)) continue
        defaults[key] = items
        // A matching singular prop commonly selects the current index.
        const index = key.endsWith('s') && key.slice(0, -1)
        if (index && new RegExp('\\.props\\.' + index + '\\b').test(body)) defaults[index] = 0
        collection = true
      } catch { /* Keep the normal component diagnostic. */ }
    }
  }
  return collection ? { ...defaults, ...props } : props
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
  if (replacingDocument || retryMixedDependencies()) return
  const container = document.querySelector('#root')
  // React Refresh makes the entry import itself to read its exports. When Vite has seen the entry change
  // (it was written just before the page loaded), that import carries ?t= and runs a second copy first.
  if (container.showElementMounted) return
  container.showElementMounted = true
  // A recent click on an auth control also gives a timer redirect user
  // activation. Mark only actual root links before their native navigation.
  if (window.frameElement && location.pathname === '/__show_element__/' && new URLSearchParams(location.search).has('show-element-frame')) {
    window.addEventListener('click', event => {
      if (!event.isTrusted || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const link = event.composedPath().find(node => node instanceof HTMLAnchorElement)
      if (!link || link.origin !== location.origin || link.pathname !== '/' || link.hasAttribute('download') ||
          (link.target && link.target !== '_self')) return
      const original = link.getAttribute('href')
      const target = new URL(link.href)
      target.searchParams.set('show-element-root-link', '1')
      link.href = target.href
      setTimeout(() => {
        if (link.href === target.href) link.setAttribute('href', original)
      }, 0)
    })
  }
  const root = createRoot(container)
  const packages = new Map()
  const locales = Object.keys(options.providers ?? {}).filter(id => id.startsWith('intl:')).map(id => id.slice(5))
  const routerPackage = options.providers?.['react-router'] ? 'react-router' : 'react-router-dom'
  if (options.providers?.[routerPackage]) options.providers.dataRouter = options.providers[routerPackage]
  const materialize = previewProps(packages)
  const sampleLoaders = new Map([
    ['sample:motion', [options.providers?.['framer-motion'] ?? options.providers?.['motion/react'], ['motionValue']]],
    ['sample:dropdown', [options.providers?.radixDropdownMenu, ['Root', 'Trigger', 'Content']]],
    ['sample:form', [options.providers?.['react-hook-form'], ['useForm', 'FormProvider'], 'form']],
    ['sample:editor', [options.providers?.['platejs/react'], ['usePlateEditor', 'Plate'], 'editor']],
  ])
  let pendingSamples
  const loadError = options.loadError ?? null
  // A failed module link (e.g. a missing named export) never registers its
  // React Refresh boundary. Vite can still send the boundary an update, but
  // only a fresh document will retry the rejected import and its dependencies.
  if (loadError && import.meta.hot) {
    const retry = ({ updates }) => {
      if (!updates.some(update => update.type === 'js-update')) return
      import.meta.hot.off('vite:afterUpdate', retry)
      location.reload()
    }
    import.meta.hot.on('vite:afterUpdate', retry)
  }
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
  const managed = !initial?.embedded && window.parent !== window && new URLSearchParams(location.search).has('show-element-frame')
  const surface = document.createElement('style')
  surface.textContent = `
    html[data-show-element-background] { background: var(--show-element-surface) !important }
    html[data-show-element-background] body, html[data-show-element-background] #root { background: transparent !important }
    html[data-show-element-outlines] #root * { outline: 1px solid rgba(114, 178, 255, 0.5) !important; outline-offset: -1px }
    :where(html[data-show-element-layout=full] body) { margin: 0 }
    :where(html[data-show-element-layout=full] #root) { height: 100vh }
    html[data-show-element-layout=centered] body, html[data-show-element-layout=padded] body { margin: 0 }
    html[data-show-element-layout=padded] #root:not(:has(> .show-element-panel)) { box-sizing: border-box; padding: 24px }
    /* Inline-size containers have no intrinsic width. Give them a
       shrink-to-fit size without overriding author widths or containment. */
    :where(html[data-show-element-layout=centered] #root > *) {
      contain-intrinsic-inline-size: clamp(0px, 100vw - 48px, 320px);
    }
    html[data-show-element-layout=centered] #root:not(:has(> .show-element-panel)) {
      box-sizing: border-box; min-height: 100vh; padding: 24px;
      display: flex; flex-direction: column; align-items: safe center; justify-content: safe center;
    }
  ` + panelStyle
  document.head.append(surface)
  // Load the app's own context only when a mock is selected. Keep fixture
  // values local to this frame, including comparisons sharing a session API.
  const loadSession = options.providers?.['next-auth/react']
  let sessionModule
  let sessionRequest
  let sessionFailure
  let sessionTimer
  const retrySession = { label: 'Retry session', run: () => location.reload() }
  let lastResetKey
  let pendingAuth
  const fixture = options.auth?.session ?? {
    user: { id: 'preview-user', name: 'Sam Rivera', email: 'sam@example.com', image: null },
    expires: '2099-01-01T00:00:00.000Z',
  }
  const fixtures = options.auth?.sessions ?? {}
  const authSessions = Object.keys(fixtures).filter(name => name.trim())
  const sessions = new Map()
  function mockSession(mode) {
    if (!mode || mode === 'auto') return
    if (!sessions.has(mode)) {
      const named = mode.startsWith('session:')
      const status = mode === 'signed-in' || named ? 'authenticated' : mode === 'loading' ? 'loading' : 'unauthenticated'
      const data = named ? fixtures[mode.slice(8)] : mode === 'signed-in' ? fixture : null
      sessions.set(mode, { status, data, update: async () => data })
    }
    return sessions.get(mode)
  }

  let revision = -1
  let lastTheme
  let lastAuth
  // NextAuth v4's getSession() fetches even when useSession() already has a
  // context. Replace only the standalone server's empty fallback, leaving
  // explicit route mocks and app responses untouched. No fixture leaves the frame.
  const endpoint = document.querySelector('meta[name="element-session-fallback"]')?.content
  if (initial && loadSession && endpoint) {
    const original = window.fetch
    window.fetch = function (input, init) {
      const request = input instanceof Request ? input : null
      const url = request?.url ?? (input instanceof URL ? input.href : input)
      const session = sessions.get(lastAuth)
      if (session?.status !== 'authenticated' || typeof url !== 'string' || !url.includes(endpoint) ||
          (init?.method ?? request?.method ?? 'GET').toUpperCase() !== 'GET' || !URL.canParse(url, document.baseURI)) {
        return original.call(this, input, init)
      }
      const target = new URL(url, document.baseURI)
      if (target.origin !== location.origin || target.pathname !== endpoint) return original.call(this, input, init)
      const reply = current => Response.json(current.data, { headers: { 'Cache-Control': 'no-store' } })
      if (options.mockAuth) {
        // The manifest may override this endpoint, including on a live edit.
        return original.call(this, input, init).then(response => {
          // Auth may have changed while the server checked for a mock.
          const current = sessions.get(lastAuth)
          return response.headers.get('X-Element-Session-Fallback') === '1' &&
            current?.status === 'authenticated' ? reply(current) : response
        })
      }
      const signal = init?.signal ?? request?.signal
      return signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve(reply(session))
    }
  }
  let lastExport
  const fetchFailed = loadError !== null && FETCH_FAILURE.test(messageOf(loadError))
  // Don't announce the importing component as the culprit while the
  // diagnostic request is in flight. A stalled request must still leave
  // a usable retry panel, and a later socket message can refine it.
  let diagnosing = fetchFailed && !latestViteError
  if (fetchFailed) {
    const paintError = () => {
      diagnosing = false
      if (lastTheme !== undefined) showLoadError()
    }
    onViteError = paintError
    if (diagnosing) {
      const fallback = setTimeout(() => { if (diagnosing) paintError() }, 300)
      fetchViteError(messageOf(loadError)).catch(() => null).then(error => {
        clearTimeout(fallback)
        if (error && !latestViteError) receiveViteError(error)
        else if (diagnosing) paintError()
      })
    }
  }

  function showPanel(details, shownPath = path, actions) {
    markError(true)
    reportError(details, revision)
    root.render(h(ErrorPanel, { details, path: shownPath, actions }))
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

  // Keep the real path and search intact for Vite, export selection and HMR.
  // Only the fragment is reflected in browser history, without navigation.
  const routeKey = Symbol.for('show-element.route')
  const originalHash = location.hash
  let currentRoute
  let routeOwner
  function applyRoute(path, owner) {
    // A remount or export change starts a fresh in-memory Next query.
    if (path === currentRoute && owner === routeOwner) return true
    let url
    if (path !== undefined) {
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
          path.includes('\\') || /[\x00-\x1f]/.test(path)) return false
      url = new URL(path, location.origin)
      if (url.origin !== location.origin) return false
    }
    const hash = url ? url.hash : originalHash
    if (location.hash !== hash) {
      const target = new URL(location.href)
      target.hash = hash
      history.replaceState(history.state, '', target)
    }
    if (url) window[routeKey] = url
    else delete window[routeKey]
    currentRoute = path
    routeOwner = owner
    return true
  }
  if (import.meta.hot) import.meta.hot.dispose(() => applyRoute(undefined))

  function paint(state, theme) {
    const stage = state.stage
    if (state.revision === revision && theme === lastTheme && stage.auth === lastAuth) return
    lastAuth = stage.auth
    revision = state.revision
    lastTheme = theme
    const html = document.documentElement
    html.classList.toggle('dark', theme === 'dark')
    html.classList.toggle('light', theme === 'light')
    html.dataset.theme = theme
    html.style.colorScheme = theme

    if (loadError) {
      if (!diagnosing) showLoadError()
      return
    }

    const name = (!managed && !initial?.embedded && new URLSearchParams(location.search).get('export')) || state.export || auto
    if (managed && name !== lastExport) {
      lastExport = name
      window.parent.postMessage({ type: 'show-element:exports', names, active: name, revision }, location.origin)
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
        // A directory link opened outside this frame needs its own shell.
        // Keep CLI-managed choices bound to their original session.
        const standalone = managed && !apiUrl && url.searchParams.has('path')
        if (standalone) {
          url.searchParams.delete('show-element-frame')
          url.searchParams.set('tree', '1')
        }
        url.searchParams.set('export', candidate)
        const onClick = managed ? event => {
          if (standalone && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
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
    const rect = state.props.$showElementRefBox
    if (rect !== undefined && (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])) ||
        rect.width <= 0 || rect.height <= 0 || Object.hasOwn(state.props, 'ref'))) {
      showPanel({ title: 'Invalid ref box', message: 'Supply numeric x, y, width and height in pixels. Leave ref unset.' })
      return
    }
    const plate = state.props.$showElementPlate
    const toast = state.props.$showElementToast
    if (plate !== undefined && (typeof plate?.text !== 'string' || !plate.text.trim() ||
        ['link','markdown','select'].some(k => plate[k] !== undefined && typeof plate[k] !== 'boolean') ||
        (plate.containerId !== undefined && (typeof plate.containerId !== 'string' || plate.containerId === 'root')))) {
      showPanel({ title: 'Invalid Plate selection', message: 'Provide text and an optional link boolean.' })
      return
    }
    if (toast !== undefined && (typeof toast !== 'string' || !toast.trim())) {
      showPanel({ title: 'Invalid toast sample', message: 'Provide a nonempty message.' })
      return
    }
    const tool = state.props.$showElementMcp
    const record = value => value && typeof value === 'object' && !Array.isArray(value)
    if (tool !== undefined && (!managed || !record(tool) || !record(tool.result) ||
        (tool.input !== undefined && !record(tool.input)) ||
        (tool.result.content !== undefined && !Array.isArray(tool.result.content)))) {
      showPanel({ title: 'Invalid MCP fixture', message: 'Open in the Element shell and supply a result object and optional input object.' })
      return
    }
    const shortcut = state.props.$showElementShortcut
    if (shortcut !== undefined && (!shortcut || typeof shortcut.key !== 'string' ||
        !/^[a-z/]$/.test(shortcut.key) || Object.keys(shortcut).some(key =>
          key !== 'key' && (!['alt', 'mod', 'shift'].includes(key) || typeof shortcut[key] !== 'boolean')))) {
      showPanel({ title: 'Invalid preview shortcut', message: 'Supply one lowercase letter or / as key, with optional mod, alt and shift booleans.' })
      return
    }
    const route = forAuth(state.props.$showElementRoute, stage.auth)
    const sampleKey = JSON.stringify([state.resetKey, name, stage.auth, route])
    if (!applyRoute(route, sampleKey)) {
      showPanel({ title: 'Invalid preview route', message: 'Supply a local path starting with /, such as /search?q=example.' })
      return
    }
    const router = forAuth(state.props.$showElementRouter, stage.auth)
    if (router !== undefined && !validRouterFixture(router)) {
      showPanel({ title: 'Invalid router fixture', message: 'Supply loaderData or an error message. Use a path starting with / and separate deferred fields with resolves or rejects.' })
      return
    }
    const values = forAuth(state.props.$showElementContexts, stage.auth)
    const props = materialize(Object.hasOwn(state.props, '$showElementContexts')
      ? { ...state.props, $showElementContexts: values } : state.props, sampleKey)
    const apollo = forAuth(state.props.$showElementApolloCache, stage.auth)
    if (apollo !== undefined && (!record(apollo) || !record(apollo.ROOT_QUERY) ||
        !Object.values(apollo).every(record))) {
      showPanel({ title: 'Invalid Apollo cache fixture', message: 'Supply normalized cache records including a ROOT_QUERY object.' })
      return
    }
    const cache = forAuth(state.props.$showElementQueryCache, stage.auth)
    if (cache !== undefined && (!Array.isArray(cache) || cache.some(entry =>
        !Array.isArray(entry?.key) || !Object.hasOwn(entry, 'data')))) {
      showPanel({ title: 'Invalid query cache fixture', message: 'Supply an array of entries with a query key array and data.' })
      return
    }
    const queries = forAuth(state.props.$showElementQueries, stage.auth)
    const mutations = forAuth(state.props.$showElementMutations, stage.auth)
    for (const [kind, values] of [['query', queries], ['mutation', mutations]]) {
      if (values !== undefined && (!options.providers?.trpc || !values || typeof values !== 'object' ||
          Array.isArray(values) || Object.keys(values).some(path => !/^[\w$]+(?:\.[\w$]+)*$/.test(path)))) {
        showPanel({ title: 'Invalid ' + kind + ' fixture', message: 'Configure --trpc-context and supply an object keyed by procedure name.' })
        return
      }
    }
    const atoms = state.props.$showElementAtoms
    if (atoms !== undefined && (!atoms || typeof atoms !== 'object' || Array.isArray(atoms))) {
      showPanel({ title: 'Invalid atom fixture', message: 'Use an object of exported atom names and initial values.' })
      return
    }
    const parents = props.$showElementWrap
    const siblings = props.$showElementSiblings
    let childProps = props
    if (Array.isArray(parents) || Array.isArray(siblings) || atoms || shortcut || tool || rect || plate || toast || Object.hasOwn(props, '$showElementLocale') || Object.hasOwn(props, '$showElementRoute') || Object.hasOwn(props, '$showElementRouter') ||
        Object.hasOwn(props, '$showElementContexts') || Object.hasOwn(props, '$showElementQueries') ||
        Object.hasOwn(props, '$showElementMutations') || Object.hasOwn(props, '$showElementQueryCache') || Object.hasOwn(props, '$showElementApolloCache')) {
      childProps = { ...props }
      if (Array.isArray(parents)) delete childProps.$showElementWrap
      if (Array.isArray(siblings)) delete childProps.$showElementSiblings
      delete childProps.$showElementRefBox
      delete childProps.$showElementPlate
      delete childProps.$showElementToast
      delete childProps.$showElementMcp
      delete childProps.$showElementShortcut
      delete childProps.$showElementLocale
      delete childProps.$showElementRoute
      delete childProps.$showElementRouter
      delete childProps.$showElementContexts
      delete childProps.$showElementAtoms
      delete childProps.$showElementApolloCache
      delete childProps.$showElementQueryCache
      delete childProps.$showElementMutations
      delete childProps.$showElementQueries
    }
    if (options.directoryDefaults) childProps = classCollectionProps(component, childProps)
    let element = h(component, childProps)
    if (rect) element = h(RefBox, { key: JSON.stringify(rect), rect }, element)
    const form = sampleKind(state.props.form) === 'sample:form'
    const blocks = plateDocument(sampleKind(state.props.editor))
    if (blocks !== undefined && (!Array.isArray(blocks) || !blocks.length ||
        blocks.some(node => !Array.isArray(node?.children)))) {
      showPanel({ title: 'Invalid Plate document', message: 'Use a nonempty array of blocks with children.' })
      return
    }
    const editor = blocks !== undefined || sampleKind(state.props.editor) === 'sample:editor'
    if (form) element = h(FormSample, { key: sampleKey, library: packages.get('sample:form') }, element)
    if (editor) element = h(EditorSample, {
      key: blocks ? JSON.stringify([sampleKey, blocks]) : sampleKey,
      library: packages.get('sample:editor'), blocks,
    }, element)
    // Siblings share providers and portal targets with the selected export.
    // Resolve only same-file exports and explicitly registered components.
    // Depth counts wrappers from the outside. A portal anchor often needs
    // to sit beside the content wrapper, outside the portal it positions.
    const depth = Array.isArray(parents) ? parents.length : 0
    const companions = Array.isArray(siblings) ? new Map() : null
    function withCompanions(child, level) {
      const adjacent = companions?.get(level)
      return adjacent ? h(Fragment, null, child, ...adjacent.reverse()) : child
    }
    for (const group of [siblings, parents]) {
      if (!Array.isArray(group)) continue
      const wrapping = group === parents
      for (let index = group.length - 1; index >= 0; index--) {
        if (wrapping) element = withCompanions(element, index + 1)
        const spec = group[index]
        const values = spec?.props
        if (spec && typeof spec === 'object' && Object.hasOwn(spec, 'tag')) {
          if (!wrapping || !layoutTags.has(spec.tag) || Object.keys(spec).some(k => k !== 'tag' && k !== 'className') ||
              (spec.className !== undefined && typeof spec.className !== 'string')) {
            showPanel({ title: 'Invalid layout parent', message: 'Use a supported layout tag and an optional className in $showElementWrap.' })
            return
          }
          element = h(spec.tag, { className: spec.className }, element)
          continue
        }
        const other = typeof spec?.component === 'string'
          ? packages.get('component:' + spec.component)?.component
          : names.includes(spec?.export) && exports[spec.export]
        if (!isComponent(other) || other === component || isAsyncComponent(other) ||
            (values !== undefined && (!values || typeof values !== 'object' || Array.isArray(values) ||
              ['__proto__', 'constructor', 'prototype', 'ref', 'key', 'dangerouslySetInnerHTML']
                .some(key => Object.hasOwn(values, key)) || (wrapping && Object.hasOwn(values, 'children'))))) {
          showPanel({
            title: 'Invalid preview ' + (wrapping ? 'wrapper' : 'sibling') + ' at position ' + (index + 1),
            message: 'Choose another component and supply a props object.' + (wrapping ? ' Element supplies children.' : ''),
          })
          return
        }
        if (wrapping) element = h(other, values, element)
        else {
          const level = spec.depth === undefined ? depth : spec.depth
          if (!Number.isInteger(level) || level < 0 || level > depth) {
            showPanel({ title: 'Invalid sibling depth', message: 'Use a whole number from 0 to ' + depth + ' for sibling ' + (index + 1) + '.' })
            return
          }
          if (!companions.has(level)) companions.set(level, [])
          companions.get(level).push(h(other, values))
        }
      }
    }
    element = withCompanions(element, 0)
    for (const [id, value] of Object.entries(props.$showElementContexts ?? {})) {
      const ctx = packages.get('context:' + id)?.component
      if (!ctx?.Provider || ctx.$$typeof !== Symbol.for('react.context')) {
        showPanel({ title: 'Invalid context export', message: id + ' must reference a React context created with createContext.' })
        return
      }
      element = h(ctx.Provider, { value }, element)
    }
    if (atoms && Object.keys(atoms).length) {
      element = h(AtomSample, {
        key: JSON.stringify([sampleKey, atoms]), packages, values: atoms,
      }, element)
    }
    if (plate) element = h(PlateSurface, {
      key: JSON.stringify([sampleKey, plate]), library: packages.get('platejs/react'),
      link: plate.link ? packages.get('@platejs/link/react') : undefined, text: plate.text,
      markdown: plate.markdown ? packages.get('@platejs/markdown') : undefined,
      select: plate.select !== false, containerId: plate.containerId,
    }, element)
    if (toast) element = h(ToastSample, { key: sampleKey, library: packages.get('sonner'), message: toast }, element)
    if (shortcut) element = h(ShortcutSample, { key: JSON.stringify([sampleKey, shortcut]), shortcut }, element)
    if (router) element = h(DataRouterSample, {
      key: JSON.stringify([sampleKey, router]), library: packages.get(routerPackage), fixture: router, location: route,
    }, element)
    if (apollo) element = h(OfflineApollo, {
      key: JSON.stringify([sampleKey, apollo]), library: packages.get('@apollo/client'),
      Provider: packages.get('@apollo/client/react').ApolloProvider, records: apollo,
    }, element)
    let framed = framework ? framework.wrap(element, component) : element
    if (sampleKind(state.props.as) === 'sample:dropdown') {
      framed = dropdownPreview(packages.get('sample:dropdown'), framed)
    }
    if (stage.auth?.startsWith('session:')) {
      const key = stage.auth.slice(8)
      const data = Object.hasOwn(fixtures, key) && fixtures[key]
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        showPanel({ title: 'No session fixture for “' + key + '”', message: 'Choose another auth state or define this session under auth.sessions in element.config.tsx.' })
        return
      }
    }
    const auth = mockSession(stage.auth)
    const contexts = auth ? [...new Set([
      sessionModule?.SessionContext ?? sessionModule?.default?.SessionContext,
      options.auth?.context,
    ].filter(item => item?.Provider))] : []
    if (auth && !contexts.length && !Wrapper && !options.mockAuth && !options.providers?.['@clerk/shared/react']) {
      if (sessionFailure) {
        showPanel({ title: 'Could not load next-auth/react', message: messageOf(sessionFailure) }, path, [retrySession])
        return
      }
      showPanel({ title: 'No auth context configured', message: 'Set auth.context in element.config.tsx or provide a wrapper that uses the auth prop.' })
      return
    }
    const provide = child => contexts.reduceRight((tree, ctx) => h(ctx.Provider, { value: auth }, tree), child)
    // A wrapper can itself read a session or supply a nested provider. Explicit
    // mocks reach both the wrapper and its children. Auto leaves the tree alone.
    const locale = state.props.$showElementLocale ?? locales[0]
    const intl = locale && packages.get('intl:' + locale)
    if (intl) globalThis[Symbol.for('show-element.intl')] = { locale, locales }
    const shell = child => {
      const wrapped = Wrapper ? provide(h(Wrapper, { stage, theme, auth }, provide(child))) : provide(child)
      return intl ? h(intl.Provider, { locale, messages: intl.messages }, wrapped) : wrapped
    }
    // Include the wrapper and any auto-supplied query client in the reset.
    // Late state updates from the old account then target an unmounted tree.
    const account = options.auth?.remountOnChange === true ? stage.auth ?? 'auto' : null
    const key = JSON.stringify([state.resetKey, name, account, route, tool, tool && theme, Boolean(router)])
    root.render(h(PreviewBoundary, { key, revision, context, auth: stage.auth, session: auth, queries, mutations, cache, loaders: options.providers, shell }, framed))
  }

  function render(state, resolvedTheme) {
    if (replacingDocument) return
    const stage = state.stage
    const theme = resolvedTheme ?? (stage.theme === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : stage.theme)
    if (state.revision < revision || state.revision < (pendingAuth?.state.revision ?? -1)) return
    if (pendingSamples && state.revision < pendingSamples.revision) return
    pendingSamples = undefined
    if (options.mockAuth && !options.mockAuth(stage.auth)) return
    const remount = lastResetKey !== undefined && state.resetKey !== lastResetKey
    lastResetKey = state.resetKey
    pendingAuth = undefined
    if (!loadError && stage.auth && stage.auth !== 'auto' && loadSession) {
      // Browsers cache failed and pending module imports for the document's lifetime.
      if (remount && sessionRequest && sessionModule == null) {
        location.reload()
        return
      }
      if (sessionModule === undefined) {
        // Keep only the latest render while the provider loads. Returning to
        // the project clears it, so a late import cannot restore an old user.
        pendingAuth = { state, resolvedTheme }
        sessionTimer ??= setTimeout(() => {
          if (!pendingAuth) return
          // A loading indicator is not a successful component render. Keep
          // the session report pending until the provider actually settles.
          root.render(h('section', { className: 'show-element-panel', role: 'status' },
            h('p', { className: 'pe-message' }, 'Waiting for next-auth/react…'),
            h('div', { className: 'pe-actions' },
              h('button', { type: 'button', className: 'pe-primary', onClick: retrySession.run }, retrySession.label))))
        }, 1500)
        sessionRequest ??= loadSession().catch(error => {
          sessionFailure = error
          return null
        }).then(mod => {
          sessionModule = mod
          if (pendingAuth) render(pendingAuth.state, pendingAuth.resolvedTheme)
        })
        return
      }
    }
    if (sessionTimer !== undefined) {
      clearTimeout(sessionTimer)
      sessionTimer = undefined
    }
    // Import only the installed libraries used by these explicit samples.
    // A newer edit, reset or auth change supersedes this render.
    if (!loadError) {
      const imports = new Set()
      const libraries = []
      const locale = state.props.$showElementLocale ?? locales[0]
      if (locale !== undefined) {
        if (!locales.includes(locale)) {
          revision = state.revision
          showPanel({ title: 'Unknown preview locale', message: 'Register a catalog with --providers next-intl:en=messages/en.json, use-intl:en=messages/en.json or react-intl:en=messages/en.json.' })
          return
        }
        if (!packages.has('intl:' + locale)) imports.add('intl:' + locale)
      }
      if (forAuth(state.props.$showElementRouter, stage.auth) !== undefined) {
        libraries.push([routerPackage, 'createMemoryRouter', 'RouterProvider', 'useRouteError'])
      }
      if (forAuth(state.props.$showElementApolloCache, stage.auth) !== undefined) {
        libraries.push(['@apollo/client', 'ApolloClient', 'InMemoryCache', 'ApolloLink', 'Observable'])
        libraries.push(['@apollo/client/react', 'ApolloProvider'])
      }
      if (state.props.$showElementPlate) {
        libraries.push(['platejs/react', 'Plate', 'PlateContent', 'usePlateEditor'])
        if (state.props.$showElementPlate.markdown) libraries.push(['@platejs/markdown', 'MarkdownPlugin'])
        if (state.props.$showElementPlate.link) libraries.push(['@platejs/link/react', 'LinkPlugin', 'triggerFloatingLink'])
      }
      if (state.props.$showElementToast) libraries.push(['sonner', 'toast'])
      for (const [id, ...bindings] of libraries) {
        if (!options.providers?.[id] || (packages.has(id) && bindings.some(name => !packages.get(id)?.[name]))) {
          revision = state.revision
          showPanel({ title: 'Missing preview library', message: 'The project must supply ' + id + ' with ' + bindings.join(', ') + '.' })
          return
        }
        if (!packages.has(id)) imports.add(id)
      }
      const values = forAuth(state.props.$showElementContexts, stage.auth)
      if (values !== undefined && (!values || typeof values !== 'object' || Array.isArray(values))) {
        revision = state.revision
        showPanel({ title: 'Invalid context fixture', message: 'Supply an object keyed by registered context name.' })
        return
      }
      for (const name of Object.keys(values ?? {})) {
        const id = 'context:' + name
        if (!options.providers?.[id]) {
          revision = state.revision
          showPanel({ title: 'Unknown context', message: 'Register ' + name + ' using --providers context:Name=path/to/file.ts#Export.' })
          return
        }
        if (!packages.has(id)) imports.add(id)
      }
      const atoms = state.props.$showElementAtoms
      if (atoms && typeof atoms === 'object' && !Array.isArray(atoms)) {
        for (const name of Object.keys(atoms)) {
          const id = atomModule(name)
          if (!options.providers?.[id]) {
            revision = state.revision
            showPanel({ title: 'No atom module configured', message: 'Use --providers ' + id + '=path/to/atoms.ts to supply the preview atoms.' })
            return
          }
          if (!packages.has(id)) imports.add(id)
        }
      }
      for (const group of [state.props.$showElementWrap, state.props.$showElementSiblings]) {
        if (!Array.isArray(group)) continue
        for (const spec of group) {
          if (typeof spec?.component !== 'string') continue
          const id = 'component:' + spec.component
          if (options.providers?.[id] && !packages.has(id)) imports.add(id)
        }
      }
      if (imports.size) {
        pendingSamples = state
        Promise.all([...imports].map(async id => [id, await options.providers[id]()])).then(loaded => {
          if (pendingSamples !== state) return
          for (const [id, mod] of loaded) packages.set(id, mod)
          render(state, resolvedTheme)
        }).catch(error => {
          if (pendingSamples !== state) return
          pendingSamples = undefined
          revision = state.revision
          showPanel({ title: 'Could not load preview component', message: messageOf(error) })
        })
        return
      }
      for (const name in state.props) {
        if (!Object.hasOwn(state.props, name)) continue
        const marker = sampleKind(state.props[name])
        const kind = name === 'editor' && plateDocument(marker) !== undefined ? 'sample:editor' : marker
        if (!sampleLoaders.has(kind) || packages.has(kind)) continue
        const [load, required, prop] = sampleLoaders.get(kind)
        if (prop && name !== prop) continue
        pendingSamples = state
        Promise.resolve().then(() => load?.()).then(mod => {
          if (pendingSamples !== state) return
          const missing = required.find(key => !mod?.[key])
          if (missing) throw Error('The project does not supply ' + missing + ' for ' + kind)
          packages.set(kind, mod)
          render(state, resolvedTheme)
        }).catch(error => {
          if (pendingSamples !== state) return
          pendingSamples = undefined
          revision = state.revision
          showPanel({ title: 'Could not load preview sample', message: messageOf(error) })
        })
        return
      }
    }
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
    if (!apiUrl && import.meta.hot) {
      const updateId = data => {
        if (data.path === path) window.parent.postMessage({ type: 'show-element:file-id', ...data }, location.origin)
      }
      import.meta.hot.on('show-element:file-id', updateId)
      import.meta.hot.send('show-element:watch-file', { path, id: initial?.fileId })
      import.meta.hot.dispose(() => import.meta.hot.off('show-element:file-id', updateId))
    }
    window.parent.postMessage({ type: 'show-element:ready', names, auto, authSessions, fileId: initial?.fileId, importFailed: loadError !== null }, location.origin)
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
