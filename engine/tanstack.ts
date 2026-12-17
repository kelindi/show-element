// TanStack Router and TanStack Start support: finding the generated route tree and the app's router factory,
// previewing route files as pages (engine/tanstack-runtime.js runs in the frame), reading a route's path params
// as its props, and stubbing server functions where no Start server runs them.
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import type { Plugin } from 'vite'
import { importedNames } from './next-transforms'

export interface TanStackProject {
  /** The project uses TanStack Start (server functions, SSR). */
  start: boolean
  /** Absolute path of the file-based routes directory. */
  routesDirectory: string
  /** Absolute path of the generated route tree, when there is one. */
  routeTree: string | null
  /** Absolute path of the module exporting the app's router factory (getRouter/createRouter) or router. */
  router: string | null
}

const scriptExtensions = ['tsx', 'ts', 'jsx', 'js']

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** The app's router module: one that exports getRouter or createRouter (a factory), or a `router` instance. */
const routerExport = /export\s+(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*(?:getRouter|createRouter)\b|(?:const|let|var)\s+(?:getRouter|createRouter|router)\b)|export\s*\{[^}]*\b(?:getRouter|createRouter|router)\b[^}]*\}/

function findRouterModule(dir: string) {
  for (const ext of scriptExtensions) {
    const file = join(dir, 'router.' + ext)
    try {
      if (routerExport.test(readFileSync(file, 'utf8'))) return file
    } catch {
      /* Not this extension. */
    }
  }
  return null
}

/** TanStack Router settings for a project root, or null when it doesn't use TanStack Router. */
export function tanstackProject(root: string): TanStackProject | null {
  const pkg = readJson(join(root, 'package.json')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  const start = Boolean(deps['@tanstack/react-start'])
  if (!start && !deps['@tanstack/react-router']) return null
  // tsr.config.json holds the router generator's settings; the Vite plugins read it too.
  const config = (readJson(join(root, 'tsr.config.json')) ?? {}) as { routesDirectory?: string; generatedRouteTree?: string }
  const routesDirectory = resolve(root, config.routesDirectory ?? './src/routes')
  const candidates = [
    config.generatedRouteTree,
    './src/routeTree.gen.ts',
    './app/routeTree.gen.ts',
    './src/routeTree.gen.js',
    join(dirname(routesDirectory), 'routeTree.gen.ts'),
  ].filter((candidate): candidate is string => Boolean(candidate))
  const routeTree = candidates.map((candidate) => resolve(root, candidate)).find(existsSync) ?? null
  const router = findRouterModule(routeTree ? dirname(routeTree) : dirname(routesDirectory))
  return { start, routesDirectory, routeTree, router }
}

/** Root route files (__root.tsx); like an entry file, they import the app's global stylesheet. */
export function tanstackRootFiles(root: string) {
  const project = tanstackProject(root)
  if (!project) return []
  return scriptExtensions.map((ext) => join(project.routesDirectory, '__root.' + ext)).filter(existsSync)
}

/**
 * Frame code that defines `previewFramework(config, previewLoaders)` for mountPreview. `specifier` turns an
 * absolute path into an import specifier the frame can load.
 */
export async function tanstackFrameSource(project: TanStackProject, specifier: (file: string) => string) {
  const runtime = await readFile(new URL('./tanstack-runtime.js', import.meta.url), 'utf8')
  const loader = (file: string | null) => (file ? '() => import(' + specifier(file) + ')' : 'null')
  return runtime + '\nconst previewLoaders = { routeTree: ' + loader(project.routeTree) + ', router: ' + loader(project.router) + ' }'
}

export interface RouteParam {
  name: string
  required: boolean
}

/** Path params in a route path or file route id such as /posts/$postId, /files/$ or /{-$lang}/about. */
export function routeParams(path: string): RouteParam[] {
  const params: RouteParam[] = []
  for (const segment of path.split('/')) {
    if (segment === '$') params.push({ name: '_splat', required: false })
    for (const match of segment.matchAll(/\{(-?)\$([\w$]+)\}|^\$([\w$]+)$/g)) {
      params.push({ name: match[2] ?? match[3], required: match[1] !== '-' })
    }
  }
  return params
}

const routeFactories = new Set(['createFileRoute', 'createLazyFileRoute', 'createLazyRoute'])
const rootFactories = new Set(['createRootRoute', 'createRootRouteWithContext'])

function calleeName(expression: ts.Expression) {
  return ts.isIdentifier(expression) ? expression.text : null
}

/**
 * When `expression` creates a TanStack route (createFileRoute('/x')({...}), createRootRoute({...}),
 * createRoute({ path })), the params its URL takes; otherwise null.
 */
export function tanstackRouteParams(expression: ts.Expression): RouteParam[] | null {
  if (!ts.isCallExpression(expression)) return null
  const name = calleeName(expression.expression)
  if (name && rootFactories.has(name)) return []
  if (name === 'createRoute') {
    const options = expression.arguments[0]
    if (!options || !ts.isObjectLiteralExpression(options)) return []
    for (const property of options.properties) {
      if (
        ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'path' &&
        ts.isStringLiteralLike(property.initializer)
      ) {
        return routeParams(property.initializer.text)
      }
    }
    return []
  }
  // createFileRoute('/posts/$postId')(options) and createRootRouteWithContext<Context>()(options).
  const inner = expression.expression
  if (!ts.isCallExpression(inner)) return null
  const factory = calleeName(inner.expression)
  if (factory && rootFactories.has(factory)) return []
  if (!factory || !routeFactories.has(factory)) return null
  const path = inner.arguments[0]
  return path && ts.isStringLiteralLike(path) ? routeParams(path.text) : []
}

const startPrefix = '\0show-element-tanstack-start:'

/** Browser stand-ins for @tanstack/react-start exports a component may call while it renders. */
const startRuntime = `
// The render API includes the message but omits the panel hint.
function serverOnly(name, message) {
  const title = name + ' only runs on the server'
  const error = new Error(message ?? title)
  error.showElement = { kind: 'server-only', title, hint: message
    ? 'Attached previews call real server functions. Use a development environment with test data.'
    : 'Keep server-only code out of the browser. Call it from a TanStack Start server function instead.' }
  return error
}
export function serverOnlyExport(name) {
  return function serverOnlyStub() { throw serverOnly(name) }
}
function chain(finish) {
  const builder = new Proxy({}, {
    get(_, key) {
      if (key === 'then') return undefined
      return (...args) => finish(key, args) ?? builder
    },
  })
  return builder
}
export const createServerFn = () => chain((key) => key === 'handler' ? async function serverFunctionStub() {
  throw serverOnly('A server function', 'Run your TanStack Start app locally, then preview the individual file with --server <dev-server-url>. Directory previews run standalone.')
} : undefined)
export const createMiddleware = () => chain(() => undefined)
export const createCsrfMiddleware = createMiddleware
export function createIsomorphicFn() {
  let client = () => undefined
  const fn = (...args) => client(...args)
  fn.client = (impl) => { client = impl; return fn }
  fn.server = () => fn
  return fn
}
export const createClientOnlyFn = (fn) => fn
export const createServerOnlyFn = (fn) => serverOnlyExport(fn?.name || 'createServerOnlyFn')
export const useServerFn = (fn) => fn
export const createStart = (getOptions) => ({ getOptions: async () => (await getOptions?.()) ?? {} })
export const Hydrate = ({ children }) => children
export const json = (data, init) => new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...init?.headers } })
`
const startKnown = new Set([...startRuntime.matchAll(/^export (?:const|function) (\w+)/gm)].map((match) => match[1]).filter((name) => name !== 'serverOnlyExport'))

/**
 * Standalone previews run no TanStack Start server or compiler, and Start's runtime needs Node APIs, so
 * imports of @tanstack/react-start from project files load stand-ins: server functions throw Element's
 * explained error when called, and isomorphic functions run their client implementation.
 */
export function tanstackStartPlugin(): Plugin {
  return {
    name: 'show-element:tanstack-start',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!/^@tanstack\/(?:react-)?start(?:\/|$)/.test(id) || !importer || importer.startsWith('\0') || importer.includes('/node_modules/')) return
      const file = importer.replace(/[?#].*$/, '')
      let names: string[] = []
      try {
        names = [...(importedNames(readFileSync(file, 'utf8'), file).get(id) ?? [])]
      } catch {
        /* An unreadable importer gets no named exports. */
      }
      return startPrefix + Buffer.from(JSON.stringify(names.sort())).toString('base64url')
    },
    load(id) {
      if (!id.startsWith(startPrefix)) return
      const names: string[] = JSON.parse(Buffer.from(id.slice(startPrefix.length), 'base64url').toString('utf8'))
      const lines = [startRuntime]
      names.forEach((name, index) => {
        if (startKnown.has(name)) return
        const local = 'serverOnly' + index
        lines.push('const ' + local + ' = serverOnlyExport(' + JSON.stringify(name) + ')')
        lines.push(name === 'default' ? 'export default ' + local : 'export { ' + local + ' as ' + name + ' }')
      })
      return lines.join('\n')
    },
  }
}
