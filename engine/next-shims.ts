// Browser stand-ins for next/* modules, used when Element previews a component from a Next.js project.
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import type { Plugin } from 'vite'
import { nextProjectPlugins } from './next-project'
import {
  appServerExports,
  exportedNames,
  importedNames,
  pagesServerExports,
  previewRoutePage,
  serverActionExports,
  stripExports,
} from './next-transforms'
import { cleanId, resolveFromProject, toPosix } from './project'

/** Import prefix the generated modules use for each other; resolved to a \0 virtual id. */
const shimPrefix = 'show-element-next-shim:'
const facadePrefix = '\0show-element-next-facade:'

/**
 * Shared helpers. Errors Element cannot recover from carry `error.showElement = {kind, title, hint}` so the
 * preview can explain them: kind 'server-only' for server APIs, 'next-navigation' for redirect()/notFound(),
 * 'unsupported' for next/* exports Element has no stand-in for.
 */
const runtime = `
export function previewError(kind, title, hint) {
  const error = new Error(title)
  error.showElement = { kind, title, hint }
  return error
}
const browserOnly = 'Element renders the component in the browser, where there is no request, server or database.'
export function serverOnly(api, hint) {
  return previewError('server-only', api + ' only runs on the server', hint ?? browserOnly + ' Pass the data it would provide as props instead.')
}
export function serverAction(name, file) {
  return async function serverActionStub() {
    throw serverOnly('Server Action ' + name + ' (' + file + ')', browserOnly + ' Server Actions can’t be called from a preview; pass a stub function as a prop to try the interaction.')
  }
}
export function missingExport(module, name, kind) {
  return function missingNextExport() {
    if (kind === 'server-only') throw serverOnly(name + ' from ' + module)
    throw previewError('unsupported', name + ' from ' + module + ' isn’t available in Element',
      'Element replaces ' + module + ' with a browser stand-in that doesn’t include ' + name + '. Pass what it provides as a prop, or provide it from a element.config.tsx wrapper.')
  }
}

const added = new Set()
function addStyle(key, css) {
  if (typeof document === 'undefined' || added.has(key)) return
  added.add(key)
  const style = document.createElement('style')
  style.setAttribute('data-show-element-font', key)
  style.textContent = css
  document.head.append(style)
}
function addStylesheet(href) {
  if (typeof document === 'undefined' || added.has(href)) return
  added.add(href)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  link.setAttribute('data-show-element-font', '')
  document.head.append(link)
}
function hash(text) {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}
const list = (value) => value === undefined || value === null ? [] : (Array.isArray(value) ? value : [value]).map(String)
const quote = (family) => "'" + family.replace(/\\\\/g, '').replace(/'/g, "\\\\'") + "'"

// Mirrors next/font's return value: className applies the font, variable defines options.variable.
function fontObject(family, options, fallback, weight, style) {
  const stack = [quote(family), ...fallback].join(', ')
  const id = hash(family + JSON.stringify(options))
  const className = '__show_element_font_' + id
  const css = { fontFamily: stack }
  let rule = 'font-family:' + stack + ';'
  if (weight) { rule += 'font-weight:' + weight + ';'; css.fontWeight = Number(weight) || weight }
  if (style) { rule += 'font-style:' + style + ';'; css.fontStyle = style }
  addStyle(className, '.' + className + '{' + rule + '}')
  const font = { className, style: css }
  if (typeof options.variable === 'string') {
    const variableClass = '__show_element_font_variable_' + id
    addStyle(variableClass, '.' + variableClass + '{' + options.variable + ':' + stack + '}')
    font.variable = variableClass
  }
  return font
}

function genericFamily(family) {
  if (/mono|code|consol/i.test(family)) return 'monospace'
  if (/serif/i.test(family) && !/sans/i.test(family)) return 'serif'
  return 'sans-serif'
}

const axisOrder = (a, b) => Number(/^[A-Z]/.test(a)) - Number(/^[A-Z]/.test(b)) || (a < b ? -1 : a > b ? 1 : 0)

/** Loads the family from Google Fonts' CSS API, the same files next/font downloads at build time. */
export function googleFont(exportName, meta) {
  const family = exportName.replace(/_/g, ' ')
  return function loadGoogleFont(options = {}) {
    const weights = list(options.weight)
    const styles = list(options.style)
    const variable = (!weights.length || weights.includes('variable')) && Boolean(meta?.weights?.includes('variable'))
    const wghtAxis = meta?.axes?.find((axis) => axis.tag === 'wght')
    const wght = variable
      ? (wghtAxis ? [wghtAxis.min + '..' + wghtAxis.max] : [])
      : (weights.length ? weights : meta?.weights?.length === 1 ? meta.weights : ['400'])
          .filter((value) => value !== 'variable')
          .sort((a, b) => Number(a) - Number(b))
    const ital = []
    if (!styles.length || styles.includes('normal')) ital.push('0')
    if (styles.includes('italic')) ital.push('1')
    const extra = variable ? list(options.axes).map((tag) => meta?.axes?.find((axis) => axis.tag === tag)).filter(Boolean) : []
    const extraRanges = new Map(extra.map((axis) => [axis.tag, axis.min + '..' + axis.max]))
    const tags = [...(ital.includes('1') ? ['ital'] : []), ...extraRanges.keys(), ...(wght.length ? ['wght'] : [])].sort(axisOrder)
    const tuples = []
    for (const i of ital) {
      for (const w of wght.length ? wght : ['']) {
        tuples.push(tags.map((tag) => tag === 'ital' ? i : tag === 'wght' ? w : extraRanges.get(tag)).join(','))
      }
    }
    const plain = tags.length === 0 || (tags.length === 1 && tags[0] === 'wght' && wght.length === 1 && wght[0] === '400')
    const spec = plain ? '' : ':' + tags.join(',') + '@' + tuples.join(';')
    addStylesheet('https://fonts.googleapis.com/css2?family=' + encodeURIComponent(family).replace(/%20/g, '+') + spec + '&display=' + (options.display ?? 'swap'))
    const fallback = list(options.fallback)
    return fontObject(family, options, fallback.length ? fallback : [genericFamily(family)],
      !variable && wght.length === 1 ? wght[0] : undefined, styles.length === 1 ? styles[0] : undefined)
  }
}

const fontFormats = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype', eot: 'embedded-opentype' }

/** next/font/local: src paths are relative to the module that calls localFont. */
export function localFont(base) {
  return function loadLocalFont(options = {}) {
    const sources = Array.isArray(options.src) ? options.src : [{ path: options.src, weight: options.weight, style: options.style }]
    const id = hash(base + JSON.stringify(options))
    const family = '__show_element_local_' + id
    const origin = typeof location === 'undefined' ? 'http://localhost/' : location.href
    const faces = sources.map((source) => {
      const url = new URL(String(source.path), new URL(base, origin)).href
      const format = fontFormats[String(source.path).split('.').pop().toLowerCase()]
      const weight = source.weight ?? options.weight
      const style = source.style ?? options.style
      const declarations = list(options.declarations?.map((item) => item.prop + ':' + item.value))
      return '@font-face{' + [
        'font-family:' + quote(family),
        'src:url(' + JSON.stringify(url) + ')' + (format ? ' format(' + JSON.stringify(format) + ')' : ''),
        'font-display:' + (options.display ?? 'swap'),
        ...(weight ? ['font-weight:' + weight] : []),
        ...(style ? ['font-style:' + style] : []),
        ...declarations,
      ].join(';') + '}'
    })
    addStyle('face-' + id, faces.join('\\n'))
    const single = (value) => typeof value === 'string' && !value.includes(' ') ? value : undefined
    return fontObject(family, options, list(options.fallback), single(options.weight), single(options.style))
  }
}
`

const nextImage = `
import { createElement, forwardRef } from 'react'

export function getImageProps({
  src, alt = '', width, height, fill, priority, preload, placeholder, blurDataURL, loader, quality,
  unoptimized, overrideSrc, loading, style, onLoadingComplete, ...rest
}) {
  const data = typeof src === 'object' && src !== null ? (src.default ?? src) : null
  let url = data ? data.src : src
  if (!fill) {
    width ??= data?.width
    height ??= data?.height
  }
  if (loader && !unoptimized) url = loader({ src: url, width: Number(width) || data?.width || 0, quality: quality ?? 75 })
  const eager = priority || preload
  return {
    props: {
      ...rest,
      src: overrideSrc ?? url,
      alt,
      width: fill ? undefined : width,
      height: fill ? undefined : height,
      loading: eager ? 'eager' : (loading ?? 'lazy'),
      fetchPriority: eager ? 'high' : rest.fetchPriority,
      decoding: 'async',
      style: fill
        ? { position: 'absolute', height: '100%', width: '100%', inset: 0, color: 'transparent', ...style }
        : { color: 'transparent', ...style },
    },
  }
}

const NextImage = forwardRef(function NextImage({ onLoadingComplete, onLoad, ...props }, ref) {
  const { props: image } = getImageProps(props)
  return createElement('img', {
    ...image,
    ref,
    onLoad: (event) => {
      onLoad?.(event)
      onLoadingComplete?.(event.currentTarget)
    },
  })
})
export default NextImage
`

const nextLink = `
import { Children, cloneElement, createElement, forwardRef } from 'react'

function formatHref(href) {
  if (typeof href !== 'object' || href === null) return href
  if (href instanceof URL) return href.href
  const path = href.pathname ?? ''
  const query = typeof href.query === 'string'
    ? href.query
    : href.query && typeof href.query === 'object'
      ? new URLSearchParams(Object.entries(href.query).flatMap(([k, v]) => Array.isArray(v) ? v.map((item) => [k, String(item)]) : [[k, String(v)]])).toString()
      : (href.search ?? '').replace(/^\\?/, '')
  const hash = href.hash ? (href.hash.startsWith('#') ? href.hash : '#' + href.hash) : ''
  return (path || (query || hash ? '' : '#')) + (query ? '?' + query : '') + hash
}

// The app's routes aren't served by Element, so a click on an in-app link keeps the preview in place.
function stayInPreview(event, href, target) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (target && target !== '_self') return
  let url
  try { url = new URL(href, location.href) } catch { return }
  if (url.origin !== location.origin) return
  if (url.hash && url.pathname === location.pathname && url.search === location.search) return
  event.preventDefault()
}

const NextLink = forwardRef(function NextLink(
  { href, as, children, prefetch, replace, scroll, shallow, locale, legacyBehavior, passHref, onNavigate, unstable_dynamicOnHover, onClick, ...rest },
  ref,
) {
  const url = formatHref(as ?? href)
  if (legacyBehavior) {
    const child = typeof children === 'string' || typeof children === 'number' ? createElement('a', null, children) : Children.only(children)
    return cloneElement(child, {
      href: url,
      ref,
      onClick: (event) => {
        child.props.onClick?.(event)
        onClick?.(event)
        stayInPreview(event, url, child.props.target)
      },
    })
  }
  return createElement('a', {
    ...rest,
    href: url,
    ref,
    onClick: (event) => {
      onClick?.(event)
      stayInPreview(event, url, rest.target)
    },
  }, children)
})
export default NextLink
export function useLinkStatus() { return { pending: false } }
`

// Isolate metadata in the preview document. Skip active resources, scripts,
// refresh directives and application-supplied HTML.
const nextHead = `
import { Children, Fragment, useEffect } from 'react'
export default function Head({ children }) {
  useEffect(() => {
    const nodes = []
    function visit(child) {
      if (!child) return
      if (child.type === Fragment) return Children.forEach(child.props.children, visit)
      const props = child.props
      if (child.type === 'title') {
        const node = document.createElement('title')
        node.textContent = Children.toArray(props.children).filter(value =>
          typeof value === 'string' || typeof value === 'number').join('')
        document.head.prepend(node)
        nodes.push(node)
      } else if (child.type === 'meta' && (props.name || props.property) &&
          props.name !== 'viewport' && typeof props.content === 'string') {
        const node = document.createElement('meta')
        if (props.name) node.name = props.name
        if (props.property) node.setAttribute('property', props.property)
        node.content = props.content
        document.head.append(node)
        nodes.push(node)
      }
    }
    Children.forEach(children, visit)
    return () => nodes.forEach(node => node.remove())
  }, [children])
  return null
}
`

const nextNavigation = `
import { useSyncExternalStore } from 'react'
import { previewError } from '${shimPrefix}runtime'
const noop = () => {}
// Components often drive local controls through query parameters. Never
// navigate the actual iframe or follow a request for a different page.
const listeners = new Set()
function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function updateQuery(href) {
  if (typeof href !== 'string' || !(href.startsWith('?') || href.startsWith('/')) || href.startsWith('//')) return
  const current = previewRoute() ?? new URL('/', location.origin)
  let target
  try { target = new URL(href, current) } catch { return }
  if (target.origin !== location.origin || target.pathname !== current.pathname || target.search === current.search) return
  const next = new URL(current)
  next.search = target.search
  globalThis[Symbol.for('show-element.route')] = next
  for (const listener of listeners) listener()
}
const router = { push: updateQuery, replace: updateQuery, back: noop, forward: noop, refresh: noop, hmrRefresh: noop, prefetch: noop }
export class ReadonlyURLSearchParams extends URLSearchParams {}
let previousSearch = ''
let searchParams = new ReadonlyURLSearchParams()
const previewRoute = () => globalThis[Symbol.for('show-element.route')]
export function useRouter() { return router }
export function usePathname() { return previewRoute()?.pathname ?? '/' }
const readSearch = () => previewRoute()?.search ?? ''
export function useSearchParams() {
  const search = useSyncExternalStore(subscribe, readSearch, readSearch)
  if (search !== previousSearch) {
    previousSearch = search
    searchParams = new ReadonlyURLSearchParams(search)
  }
  return searchParams
}
export function useParams() { return {} }
export function useSelectedLayoutSegment() { return null }
export function useSelectedLayoutSegments() { return [] }
export function useServerInsertedHTML() {}
export function unstable_rethrow() {}
export function unstable_isUnrecognizedActionError() { return false }
export const RedirectType = { push: 'push', replace: 'replace' }
const leaves = (call, hint) => previewError('next-navigation', call + ' was called while rendering', hint + ' Pass props that let the component render, or preview another state.')
export function redirect(url) { throw leaves('redirect(' + JSON.stringify(String(url)) + ')', 'In the app this navigates away instead of rendering.') }
export function permanentRedirect(url) { throw leaves('permanentRedirect(' + JSON.stringify(String(url)) + ')', 'In the app this navigates away instead of rendering.') }
export function notFound() { throw leaves('notFound()', 'In the app this renders the not-found page instead.') }
export function forbidden() { throw leaves('forbidden()', 'In the app this renders the 403 page instead.') }
export function unauthorized() { throw leaves('unauthorized()', 'In the app this renders the 401 page instead.') }
`

const nextRouter = `
import { createElement } from 'react'
const noop = () => {}
const router = {
  get pathname() { return previewRoute()?.pathname ?? '/' },
  get route() { return this.pathname },
  get query() { return previewQuery() },
  get asPath() {
    const url = previewRoute()
    return url ? url.pathname + url.search + url.hash : '/'
  },
  basePath: '',
  isReady: true, isFallback: false, isPreview: false, isLocaleDomain: false,
  get locale() { return globalThis[Symbol.for('show-element.intl')]?.locale },
  get locales() { return globalThis[Symbol.for('show-element.intl')]?.locales },
  get defaultLocale() { return this.locales?.[0] },
  push: async () => true, replace: async () => true, reload: noop, back: noop, forward: noop,
  prefetch: async () => {}, beforePopState: noop, events: { on: noop, off: noop, emit: noop },
}
const previewRoute = () => globalThis[Symbol.for('show-element.route')]
let previousRoute
let query = {}
function previewQuery() {
  const url = previewRoute()
  if (previousRoute !== url) {
    previousRoute = url
    const params = url?.searchParams ?? new URLSearchParams()
    query = Object.fromEntries(Array.from(new Set(params.keys()), key => {
      const values = params.getAll(key)
      return [key, values.length === 1 ? values[0] : values]
    }))
  }
  return query
}
router.router = router
export function useRouter() { return router }
export default router
export const Router = router
export function withRouter(Component) {
  const WithRouter = (props) => createElement(Component, { router, ...props })
  WithRouter.displayName = 'withRouter(' + (Component.displayName || Component.name || 'Component') + ')'
  return WithRouter
}
export function createRouter() { return router }
export function makePublicRouterInstance() { return router }
`

const nextCompatRouter = `
import { useRouter as usePagesRouter } from '${shimPrefix}next/router'
export function useRouter() { return usePagesRouter() }
`

const nextDynamic = `
import { createElement, lazy, Suspense } from 'react'
export default function dynamic(loader, options = {}) {
  if (typeof loader === 'object' && loader !== null && !('then' in loader)) {
    options = loader
    loader = options.loader
  }
  const Lazy = lazy(() =>
    Promise.resolve(typeof loader === 'function' ? loader() : loader).then((mod) => ({
      default: mod?.default ?? mod ?? (() => null),
    })),
  )
  const Loading = options.loading
  return function DynamicComponent(props) {
    const fallback = Loading ? createElement(Loading, { isLoading: true, pastDelay: true, error: null }) : null
    return createElement(Suspense, { fallback }, createElement(Lazy, props))
  }
}
`

const serverOnlyNote = (api: string, hint: string) => `throw serverOnly(${JSON.stringify(api)}, ${JSON.stringify(hint)})`
const noRequest = 'Element renders the component in the browser, where there is no incoming request. Pass the values it would read as props instead.'

const nextHeaders = `
import { serverOnly } from '${shimPrefix}runtime'
export function cookies() { ${serverOnlyNote('cookies()', noRequest)} }
export function headers() { ${serverOnlyNote('headers()', noRequest)} }
export function draftMode() { ${serverOnlyNote('draftMode()', noRequest)} }
`

const nextCache = `
import { serverOnly } from '${shimPrefix}runtime'
export function unstable_cache(fn) { return fn }
export function unstable_noStore() {}
export function cacheLife() {}
export function cacheTag() {}
export function unstable_cacheLife() {}
export function unstable_cacheTag() {}
export function revalidatePath() { throw serverOnly('revalidatePath()') }
export function revalidateTag() { throw serverOnly('revalidateTag()') }
export function updateTag() { throw serverOnly('updateTag()') }
export function refresh() { throw serverOnly('refresh()') }
export function unstable_expirePath() { throw serverOnly('unstable_expirePath()') }
export function unstable_expireTag() { throw serverOnly('unstable_expireTag()') }
`

const nextServer = `
import { serverOnly } from '${shimPrefix}runtime'
export class NextRequest extends Request {
  constructor(input, init) {
    super(input, init)
    this.nextUrl = new URL(this.url, location.href)
  }
}
export class NextResponse extends Response {
  static json(body, init) {
    const headers = new Headers(init?.headers)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    return new NextResponse(JSON.stringify(body), { ...init, headers })
  }
  static redirect(url, init) {
    const status = typeof init === 'number' ? init : init?.status ?? 307
    return new NextResponse(null, { status, headers: { Location: String(url) } })
  }
  static rewrite() { return new NextResponse(null) }
  static next() { return new NextResponse(null) }
}
export class ImageResponse { constructor() { throw serverOnly('ImageResponse') } }
export function after() {}
export async function connection() {}
export function userAgentFromString(ua = '') {
  return { ua, isBot: /bot|crawl|spider/i.test(ua), browser: {}, device: {}, engine: {}, os: {}, cpu: {} }
}
export function userAgent() { return userAgentFromString(navigator.userAgent) }
export const URLPattern = globalThis.URLPattern
`

const nextOg = `
import { serverOnly } from '${shimPrefix}runtime'
export class ImageResponse { constructor() { throw serverOnly('ImageResponse') } }
`

const nextApp = `
import { Component, createElement } from 'react'
export default class App extends Component {
  render() {
    const { Component: Page, pageProps } = this.props
    return createElement(Page, pageProps)
  }
}
`

const nextDocument = `
import { Component, createElement } from 'react'
export function Html(props) { return createElement('div', props) }
export function Head() { return null }
export function Main() { return null }
export function NextScript() { return null }
export default class Document extends Component {
  render() { return null }
}
`

const nextError = `
import { createElement } from 'react'
export default function NextError({ statusCode, title }) {
  return createElement('div', null, createElement('h1', null, statusCode ?? 'Error'), title ? createElement('p', null, title) : null)
}
`

const nextForm = `
import { createElement, forwardRef } from 'react'
const Form = forwardRef(function Form({ action, replace, scroll, prefetch, onSubmit, ...rest }, ref) {
  return createElement('form', {
    ...rest,
    ref,
    action,
    onSubmit: (event) => {
      onSubmit?.(event)
      // A string action navigates to another route, which the preview doesn't serve.
      if (typeof action === 'string' && !event.defaultPrevented) event.preventDefault()
    },
  })
})
export default Form
`

const shims: Record<string, string> = {
  'next/image': nextImage,
  'next/legacy/image': nextImage,
  'next/link': nextLink,
  'next/font/google': '',
  'next/font/local': '',
  'next/navigation': nextNavigation,
  'next/router': nextRouter,
  'next/compat/router': nextCompatRouter,
  'next/head': nextHead,
  'next/script': `
    import { createElement } from 'react'
    export default function Script({src}) {
      return typeof src === 'string' ? createElement('template', {'data-element-script': src}) : null
    }
  `,
  'next/dynamic': nextDynamic,
  'next/app': nextApp,
  'next/document': nextDocument,
  'next/error': nextError,
  'next/form': nextForm,
  'next/web-vitals': 'export function useReportWebVitals() {}',
  'next/amp': 'export function useAmp() { return false }',
  'next/config': 'export default function getConfig() { return { publicRuntimeConfig: {}, serverRuntimeConfig: {} } }\nexport function setConfig() {}',
  'next/headers': nextHeaders,
  'next/cache': nextCache,
  'next/server': nextServer,
  'next/og': nextOg,
  'next/root-params': 'export {}',
  // In Next.js these fail the build when imported on the wrong side; a preview only needs them to resolve.
  'server-only': 'export {}',
  'client-only': 'export {}',
}

/** Modules whose exports Element doesn't implement are server APIs; elsewhere they are just unsupported. */
const serverOnlyModules = new Set(['next/headers', 'next/cache', 'next/server', 'next/og', 'next/root-params'])

const knownExports = new Map(Object.entries(shims).map(([id, code]) => [id, exportedNames(code, id + '.js')]))

const isIdentifier = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name)
function exportAs(local: string, name: string) {
  return 'export { ' + local + ' as ' + (isIdentifier(name) || name === 'default' ? name : JSON.stringify(name)) + ' }'
}

interface Facade {
  /** The next/* module. */
  s: string
  /** Export names the shim lacks. */
  n: string[]
  /** URL of the importing module's directory, for next/font/local paths. */
  d?: string
}

const encode = (facade: Facade) => Buffer.from(JSON.stringify(facade)).toString('base64url')
const decode = (id: string) => JSON.parse(Buffer.from(id, 'base64url').toString('utf8')) as Facade
const sourceFile = /\.[cm]?[jt]sx?$/

type FontData = Record<string, { weights?: string[]; styles?: string[]; axes?: { tag: string; min: number; max: number }[] }>

const fontDataByRoot = new Map<string, FontData>()

/** Google Fonts metadata from the project's own next install, so weights and axes match next/font. Read once per project. */
function loadFontData(root: string): FontData {
  let data = fontDataByRoot.get(root)
  if (!data) {
    try {
      data = JSON.parse(readFileSync(resolveFromProject(root, 'next/dist/compiled/@next/font/dist/google/font-data.json'), 'utf8')) as FontData
    } catch {
      data = {}
    }
    fontDataByRoot.set(root, data)
  }
  return data
}

/** Browser URL of a directory: root-relative inside the project, /@fs/ outside it. */
function directoryUrl(root: string, dir: string) {
  const rel = relative(root, dir)
  if (!rel) return '/'
  if (rel.startsWith('..') || isAbsolute(rel)) return '/@fs' + toPosix(dir).replace(/^\/?/, '/') + '/'
  return '/' + toPosix(rel) + '/'
}

/** Generated code that loads a next/font call; shared by facades and the root-layout font module. */
export function fontModuleCode(root: string) {
  return {
    google(exportName: string) {
      const fontData = loadFontData(root)
      return 'googleFont(' + JSON.stringify(exportName) + ', ' + JSON.stringify(fontData[exportName.replace(/_/g, ' ')] ?? null) + ')'
    },
    local(dir: string) {
      return 'localFont(' + JSON.stringify(directoryUrl(root, dir)) + ')'
    },
  }
}

/** Modules whose imports `show-element:next-shims` needs to know: they import a shimmed module. */
const importsShim = (code: string) => code.includes('next/') || code.includes('server-only') || code.includes('client-only')

export function nextShimsPlugin(): Plugin[] {
  let root = process.cwd()
  let fonts = fontModuleCode(root)
  // What each module imports from shimmed modules, recorded as it is transformed (and re-recorded on HMR).
  const importsByFile = new Map<string, Map<string, Set<string>>>()

  function importsOf(importer: string) {
    const file = cleanId(importer)
    const recorded = importsByFile.get(file)
    if (recorded) return recorded
    // Modules Vite doesn't transform through these plugins, such as pre-bundled dependencies.
    if (!sourceFile.test(file) || !isAbsolute(file)) return null
    try {
      return importedNames(readFileSync(file, 'utf8'), file)
    } catch {
      return null
    }
  }

  const shimPlugin: Plugin = {
    name: 'show-element:next-shims',
    enforce: 'pre',
    configResolved(config) {
      root = config.root
      fonts = fontModuleCode(root)
    },
    resolveId(source, importer) {
      if (source.startsWith(shimPrefix)) return '\0' + source
      if (!(source in shims)) return
      const bindings = importer ? importsOf(importer)?.get(source) : undefined
      const known = knownExports.get(source)!
      const missing = [...(bindings ?? [])].filter((name) => !known.has(name))
      if (source === 'next/font/local') {
        const dir = importer && isAbsolute(cleanId(importer)) ? dirname(cleanId(importer)) : root
        return facadePrefix + encode({ s: source, n: missing.filter((name) => name !== 'default'), d: dir })
      }
      if (!missing.length) return '\0' + shimPrefix + source
      return facadePrefix + encode({ s: source, n: missing.sort() })
    },
    load(id) {
      if (id === '\0' + shimPrefix + 'runtime') return runtime
      if (id.startsWith('\0' + shimPrefix)) return shims[id.slice(shimPrefix.length + 1)]
      if (!id.startsWith(facadePrefix)) return
      const facade = decode(id.slice(facadePrefix.length))
      const missingKind = serverOnlyModules.has(facade.s) ? 'server-only' : 'unsupported'
      const known = knownExports.get(facade.s)!
      const base = JSON.stringify(shimPrefix + facade.s)
      const lines = [
        'import { googleFont, localFont, missingExport } from ' + JSON.stringify(shimPrefix + 'runtime'),
        ...([...known].some((name) => name !== 'default') ? ['export * from ' + base] : []),
        ...(known.has('default') ? ['export { default } from ' + base] : []),
      ]
      if (facade.s === 'next/font/local') {
        lines.push('const localFontLoader = ' + fonts.local(facade.d ?? root), 'export default localFontLoader')
      }
      facade.n.forEach((name, index) => {
        const local = '__show_element_' + index
        const value =
          facade.s === 'next/font/google' && name !== 'default'
            ? fonts.google(name)
            : 'missingExport(' + JSON.stringify(facade.s) + ', ' + JSON.stringify(name) + ', ' + JSON.stringify(missingKind) + ')'
        lines.push('const ' + local + ' = ' + value, exportAs(local, name))
      })
      return lines.join('\n')
    },
  }

  const sourcePlugin: Plugin = {
    name: 'show-element:next-source',
    enforce: 'pre',
    transform(code, id) {
      const file = cleanId(id)
      if (id.startsWith('\0') || !sourceFile.test(file)) return
      if (importsShim(code)) importsByFile.set(file, importedNames(code, file))
      else importsByFile.delete(file)
      if (file.includes(sep + 'node_modules' + sep)) return
      const rel = toPosix(relative(root, file))
      const actions = serverActionExports(code, file)
      if (actions) {
        const names = [...actions]
        return {
          code: [
            'import { serverAction } from ' + JSON.stringify(shimPrefix + 'runtime'),
            ...names.flatMap((name, index) => [
              'const __show_element_' + index + ' = serverAction(' + JSON.stringify(name) + ', ' + JSON.stringify(rel) + ')',
              exportAs('__show_element_' + index, name),
            ]),
          ].join('\n'),
          map: null,
        }
      }
      const strip = [
        ...(/^(src\/)?pages\//.test(rel) ? pagesServerExports : []),
        ...(/^(src\/)?app\//.test(rel) ? appServerExports : []),
      ].filter((name) => code.includes(name))
      const stripped = strip.length ? stripExports(code, file, strip) : null
      const output = previewRoutePage(stripped ?? code, rel)
      return output === code ? undefined : { code: output, map: null }
    },
  }

  return [shimPlugin, sourcePlugin, ...nextProjectPlugins()]
}
