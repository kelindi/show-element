import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, watch } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer, transformWithEsbuild, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { seedOptimizerCache } from './engine/optimizer-cache'
import { initialWorkspaceGraph, moduleHint, pendingOptimization, withWorkspaceImports, workspaceRequest } from './engine/module-cache'
import { loadSamples, type ProjectSamples } from './engine/sample-file'
import { projectProviders, type ProjectProvider } from './engine/providers'
import { importSamplesPlugin } from './engine/import-samples'
import { loadMocks } from './engine/mocks'
import { cycleEntry } from './engine/cycle-entry'
import { rendererId, workspaceBarrels } from './engine/barrels'
import { createEntryWatcher, trackEntryIds } from './engine/entry-watch'
import { framePage, prepareShell, shellPage, treePage, type ShellConfig } from './engine/shell'
import { createTreeIndex, escape, ignored } from './engine/tree'
import { propSnapshot, serveProps } from './engine/prop-stream'
import { createPropReader } from './engine/props'
import { startSession, type CompareOptions } from './engine/session'
import { parseStates, readVariants, variantsFromSource, type Variant } from './engine/variants'
import { defaultLayout, stageFromFlags, type FileStage } from './engine/stage'
import { onExitSignals } from './engine/exit'
import { frameEntrySource, providerPackages } from './engine/frame-entry'
import { previewHtml } from './engine/vite/temporary-entry'
import { attachVite, isViteProject } from './engine/vite/attach'
import paths from 'vite-tsconfig-paths'
import { inspectProject, resolveFromProject, toPosix } from './engine/project'
import { tanstackFrameSource, tanstackStartPlugin, type TanStackProject } from './engine/tanstack'
import { jestGlobalsPlugin } from './engine/test-globals'
import { nextShimsPlugin } from './engine/next-shims'
import { projectReact, reactFallbackPlugin, reactSource } from './engine/react'

export const usage = readFileSync(new URL('./bin/usage.txt', import.meta.url), 'utf8').trimEnd()

const componentExtensions = ['.tsx', '.jsx', '.js']
/** Where the standalone server serves the component tree (with no path) and each file's preview. */
const projectRoute = '/__show_element__/'
const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c')
const isComponentFile = (path: string) => componentExtensions.some(ext => path.endsWith(ext))
const help = '\nRun show-element --help for usage.'

export function version(): string {
  return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
}

/** The nearest directory at or above `dir` with a package.json. */
function nearestPackage(dir: string): string | null {
  while (!existsSync(join(dir, 'package.json'))) {
    if (dirname(dir) === dir) return null
    dir = dirname(dir)
  }
  return dir
}

function packageRoot(file: string) {
  const dir = nearestPackage(dirname(file))
  if (!dir) throw new Error('No package.json found above ' + file + '. Open a component inside a React project with installed dependencies.')
  return dir
}

const options = {
  'skip-jest-hooks':{type:'boolean'}, samples:{type:'string'}, providers:{type:'string', multiple:true}, mocks:{type:'string'}, auth:{type:'string'}, 'auth-context':{type:'string'}, 'trpc-context':{type:'string'}, theme:{type:'string'}, grid:{type:'string'}, layout:{type:'string'}, background:{type:'string'}, server:{type:'string'}, export:{type:'string'}, props:{type:'string'},
  states:{type:'string'}, question:{type:'string'}, keep:{type:'boolean'},
  port:{type:'string'}, open:{type:'boolean'}, 'no-open':{type:'boolean'}, help:{type:'boolean', short:'h'}, version:{type:'boolean', short:'v'},
} as const

function parseCli(args: string[]) {
  try {
    return parseArgs({args, allowPositionals:true, strict:true, options})
  } catch (error) {
    const {code, message} = error as NodeJS.ErrnoException
    const flag = message.match(/'(-{1,2}[^' ]+)/)?.[1] ?? 'option'
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new Error('Unknown option ' + flag + '.' + help)
    if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      throw new Error((/does not take an argument/.test(message) ? flag + ' does not take a value.' : flag + ' needs a value.') + help)
    }
    throw error
  }
}

function parsePort(value: string | undefined) {
  if (value === undefined) return undefined
  const port = Number(value)
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) throw new Error('--port expects a number from 1 to 65535.')
  return port
}

function parseProps(value: string | undefined) {
  let props: unknown
  try {
    props = JSON.parse(value ?? '{}')
  } catch (error) {
    throw new Error('--props expects a JSON object, e.g. \'{"label":"Save"}\'. ' + (error as Error).message)
  }
  if (!props || typeof props !== 'object' || Array.isArray(props)) throw new Error('--props expects a JSON object.')
  return props as Record<string, unknown>
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replaceAll('&', '^&')]]
    : ['xdg-open', [url]]
  const child = spawn(command, args as string[], {stdio:'ignore', detached:true})
  child.on('error', () => console.warn('element: could not open a browser with ' + command + '. Open ' + url + ' yourself.'))
  child.unref()
}

// Vite decodes with decodeURI, so preserve reserved characters like $ in route filenames.
const moduleUrl = (rel: string) => '/' + rel.split(sep).map((part) => encodeURI(part).replace(/[?#]/g, encodeURIComponent)).join('/')

function projectPlugin(root: string, startPath: string, css: string[], wrapper: string | null, tanstack: TanStackProject | null, exportName: string | undefined, props: Record<string, unknown>, stageFor: (file: string, source: string) => FileStage, apiUrl: string | undefined, compare: boolean, { samples, samplesFile, providerInputs, skipJestHooks, localProviders, authContext, trpcContext, mocksFile }: { samples?: ProjectSamples; samplesFile?: string; providerInputs?: string[]; skipJestHooks?: boolean; localProviders: ProjectProvider[]; authContext?: string; trpcContext?: string; mocksFile?: string }): Plugin {
  return {
    name: 'show-element',
    resolveId(id) {
      if (id === rendererId) return '\0' + id
    },
    async load(id) {
      if (id !== '\0' + rendererId) return
      // One module serves every file in the project; each frame names its component in #show-element-input.
      return frameEntrySource({
        authContext, trpcContext, mocks: Boolean(mocksFile),
        localProviders: localProviders.map(p => ({ ...p, specifier: 'package' in p ? JSON.stringify(p.package) : JSON.stringify(moduleUrl(relative(root, p.file))) })),
        // A large workspace can load far more than the default 250 resources.
        // Keep enough timing entries to detect a mixed React graph before mounting.
        prelude: "performance.setResourceTimingBufferSize?.(2048)\nconst input = JSON.parse(document.querySelector('#show-element-input').textContent)",
        css: css.map(path => JSON.stringify('/' + path)),
        wrapper: wrapper ? {specifier: JSON.stringify('/' + wrapper), path: JSON.stringify(toPosix(wrapper))} : null,
        // An absolute URL, so Vite doesn't add ?import: the file is then the same module instance that other
        // modules import statically (a TanStack route and the route tree that imports it).
        cycleRecovery: true,
        component: '/* @vite-ignore */ new URL(input.file, location.href).href',
        path: 'input.path',
        root,
        initial: '{embedded:input.embedded, fileId:input.fileId, export:input.exportName, props:input.props, stage:input.stage, revision:0, resetKey:0}',
        apiUrl: 'input.apiUrl',
        framework: tanstack ? await tanstackFrameSource(tanstack, (file) => JSON.stringify('/' + toPosix(relative(root, file)))) : undefined,
      })
    },
    configureServer(server) {
      const watchEntry = createEntryWatcher(server)
      const { snapshot, invalidate, stream, fileId, locate } = createTreeIndex(root, watchEntry)
      if (samples) server.httpServer?.once('close', samples.watch())
      const readProps = createPropReader()
      const auth = Boolean(samples?.auth.size || authContext || wrapper) || providerPackages(root).some(id => id === 'next-auth/react' || id === '@clerk/shared/react')
      const authScope = randomUUID()
      let firstGraph: Promise<void> | undefined
      const coldWorkspace = server.config.plugins.some(plugin => plugin.name === 'show-element:workspace-exports')
        && !existsSync(join(server.config.cacheDir, 'deps/_metadata.json'))
      const frameEntries = (target: string) => [moduleUrl(target), ...(wrapper ? [moduleUrl(wrapper)] : [])]
      trackEntryIds(server, root, fileId)
      for (const event of ['add', 'unlink', 'addDir', 'unlinkDir', 'change']) {
        server.watcher.on(event, file => invalidate(event, resolve(file)))
      }
      if (!startPath) void snapshot(root).catch(() => {}) // The first request shares this scan or retries it.
      server.middlewares.use(async (req, res, next) => {
        workspaceRequest(req, res)
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (url.pathname.startsWith('/@fs/')) return next()
        // A local embed uses the same root checks and renderer as a tree preview.
        // Never intercept modules, API requests or top-level navigation.
        const embed = req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe' &&
          req.headers['sec-fetch-site'] === 'same-origin' && url.pathname !== projectRoute
          ? samples?.embeds.get(url.pathname) : undefined
        if (embed) {
          url.pathname = projectRoute
          url.search = new URLSearchParams({ path: embed.file, export: embed.name, 'show-element-frame': '1' }).toString()
          res.setHeader('Content-Security-Policy', "frame-ancestors 'self'")
        }
        // A post-login effect may navigate to the project root or a
        // client route that does not exist on this standalone server.
        // A 204 keeps the preview alive. A recent click can also set
        // Sec-Fetch-User on a timer redirect. Keep clicks to the real
        // tree, registered embeds, public files and project HTML entries.
        if (req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe' &&
            req.headers['sec-fetch-site'] === 'same-origin' &&
            url.pathname !== projectRoute && !url.pathname.startsWith('/@') && !basename(url.pathname).includes('.')) {
          const from = req.headers.referer
          const referrer = from && URL.canParse(from) ? new URL(from) : undefined
          if (referrer?.pathname === projectRoute && referrer.searchParams.has('show-element-frame') &&
              (url.pathname === '/' ? !url.searchParams.has('show-element-root-link') : (!existsSync(join(root, url.pathname)) &&
                !existsSync(join(root, 'public', url.pathname)) && !existsSync(join(root, url.pathname + '.html'))))) {
            res.writeHead(204, { 'Cache-Control': 'no-store' })
            return res.end()
          }
        }
        if (url.pathname === '/') {
          res.writeHead(302, {Location: projectRoute + '?path=' + encodeURIComponent(startPath)})
          return res.end()
        }
        try {
          if (url.pathname !== projectRoute) {
            const preview = previewHtml(root, url.pathname)
            if (!preview) return next()
            res.setHeader('X-Element-Entry', 'static')
            const { html, target } = preview
            let entries: string[] | undefined
            if (typeof target === 'string' && isComponentFile(target) && url.pathname.endsWith('/component.html')) {
              const file = await realpath(resolve(root, target)).catch(() => null)
              if (file && file.startsWith(root + sep) && relative(root, file) === target) {
                watchEntry(file)
                entries = frameEntries(target)
              }
            }
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.setHeader('Cache-Control', 'no-store')
            const page = await server.transformIndexHtml(url.pathname, html)
            return res.end(entries ? withWorkspaceImports(server, page, entries) : page)
          }
          const requested = url.searchParams.get('path') ?? ''
          const check = req.method === 'GET' && url.searchParams.has('show-element-file')
          const target = resolve(root, requested)
          if (check) {
            const name = relative(root, target)
            if (isAbsolute(name) || !isComponentFile(name) || name.split(sep).some(part => part.startsWith('.') || ignored.has(part))) {
              res.statusCode = 404
              return res.end('Unknown project path')
            }
            const existing = await realpath(target).catch(error => {
              if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null
              throw error
            })
            res.setHeader('Cache-Control', 'no-store')
            if (existing === target && (await stat(target)).isFile()) {
              res.statusCode = 204
              return res.end()
            }
            const moved = await locate(url.searchParams.get('show-element-file') ?? '')
            res.setHeader('Content-Type', 'application/json')
            return res.end(JSON.stringify({ moved }))
          }
          const path = await realpath(target)
          const rel = relative(root, path)
          const parts = rel.split(sep)
          if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || parts.some(part => ignored.has(part))) {
            res.statusCode = 404
            return res.end('Unknown project path')
          }
          const info = await stat(path, { bigint: true })
          const isStart = rel === startPath
          // A CLI target may live in .element/scratch or another hidden folder. Keep its siblings and directories out of the browser.
          if (parts.some(part => part.startsWith('.')) && !(isStart && info.isFile())) {
            res.statusCode = 404
            return res.end('Unknown project path')
          }
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          if (info.isDirectory()) {
            // `rows` asks for the rows alone, for the file list beside a preview.
            if (req.method === 'GET' && url.searchParams.has('tree-events')) {
              const last = req.headers['last-event-id']
              return stream(res, path, typeof last === 'string' ? last : url.searchParams.get('tree-events'))
            }
            const { html, version } = await snapshot(path)
            if (url.searchParams.has('rows')) {
              res.setHeader('X-Element-Tree', version)
              if (url.searchParams.get('rows') === version) {
                res.statusCode = 204
                return res.end()
              }
              // Revalidate the sidebar on navigation. A cached list still
              // needs to pick up additions, removals and renamed exports.
              const etag = '"' + version + '"'
              res.setHeader('Cache-Control', 'private, no-cache')
              res.setHeader('ETag', etag)
              if (req.method === 'GET' && req.headers['if-none-match'] === etag) {
                res.statusCode = 304
                return res.end()
              }
              return res.end(html)
            }
            const name = [basename(root), ...(rel ? rel.split(sep) : [])].join('/')
            return res.end('<!doctype html>' + await treePage(name, html, version, authScope))
          }
          if (!info.isFile() || !isComponentFile(rel)) {
            res.statusCode = 404
            return res.end('Select a .tsx, .jsx or .js file')
          }
          if (req.method === 'GET' && samples && url.searchParams.has('show-element-samples')) {
            return samples.serve(toPosix(rel), res, url.searchParams)
          }
          if (req.method === 'GET' && url.searchParams.has('show-element-props')) {
            return await serveProps(res, path, url.searchParams, readProps)
          }
          watchEntry(path)
          const findCycle = (retry = false) => cycleEntry(root, server.environments.client.moduleGraph.getModuleById(toPosix(path)), retry)
          if (req.method === 'GET' && url.searchParams.has('show-element-cycle')) {
            res.setHeader('Cache-Control', 'no-store')
            res.statusCode = findCycle(true) ? 204 : 200
            return res.end()
          }
          const selectedExport = url.searchParams.get('export') ?? (isStart ? exportName : undefined)
          // Only the file named on the command line is bound to the session API.
          const session = isStart && !embed ? apiUrl : undefined
          const id = !session && !embed ? fileId(info) : undefined
          const source = await readFile(path, 'utf8')
          const {stage, defaultLayout} = stageFor(path, source)
          if (!url.searchParams.has('show-element-frame')) {
            url.searchParams.set('show-element-frame', '1')
            // Compile a newly selected file while extracting its controls and serving the shell.
            if (!isStart) void server.transformRequest(moduleUrl(rel)).catch(() => {})
            const autoFill = (!session || compare) && samples?.autoFill.has(toPosix(rel))
            const propSchemas = isStart && compare && !autoFill ? undefined : await readProps(path, source)
            const shell: ShellConfig = {
              sampleStream: samples && projectRoute + '?show-element-samples=1&path=' + encodeURIComponent(rel),
              ...samples?.view(toPosix(rel)), samplesFile, fileAuth: samples?.auth.has(toPosix(rel)),
              autoFill,
              directoryDefaults: !startPath && !samples && !embed,
              auth, providerInputs, skipJestHooks, authContext, trpcContext, mocksFile, file: basename(rel), path: toPosix(rel), frame: url.pathname + url.search, stage, defaultLayout, exportName: selectedExport,
              propVersion: propSchemas && propSnapshot(propSchemas).version,
              propStream: propSchemas && projectRoute + '?show-element-props=1&path=' + encodeURIComponent(rel),
              props: isStart ? props : {}, propSchemas, apiUrl: session, compare: isStart && compare,
              // A comparison is one file's page; every other preview lists the project's components beside it,
              // open from the start when the run began on a directory.
              tree: isStart && compare ? undefined : {url: projectRoute, name: basename(root), open: startPath === '', authScope, fileId: id},
            }
            if (req.headers.accept === 'application/vnd.element.preview+json') {
              res.setHeader('Content-Type', 'application/json; charset=utf-8')
              return res.end(JSON.stringify(shell))
            }
            return res.end('<!doctype html>' + await shellPage(shell))
          }
          const config = {
            stage,
            file: moduleUrl(rel),
            directoryDefaults: !startPath && !samples && !embed,
            cycleEntry: !embed ? findCycle() : undefined,
            fileId: id,
            path: toPosix(rel),
            exportName: selectedExport,
            embedded: Boolean(embed),
            props: embed ? samples?.presets.get(toPosix(rel))?.[embed.name] ?? {} : isStart ? props : {},
            apiUrl: session,
          }
          // Fetch in parallel, preserving CSS, wrapper and component evaluation order.
          const entries = frameEntries(rel)
          const hints = entries.map(moduleHint).join('')
          const html = '<!doctype html>' + framePage(escape(rel), hints, '<script type="application/json" id="show-element-input">' + scriptJson(config) + '</script>'
            + '<script type="module" src="/@id/virtual:show-element-renderer"></script>')
          // On a cold workspace Vite already holds React until its initial crawl
          // finishes. Use that graph for the very first frame's import map too.
          if (coldWorkspace) await (firstGraph ??= initialWorkspaceGraph(server))
          const pending = pendingOptimization(server)
          if (pending) await pending
          res.end(withWorkspaceImports(server, await server.transformIndexHtml(url.pathname, html), entries))
        } catch (error) {
          if (['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
            res.statusCode = 404
            return res.end('Project path no longer exists')
          }
          next(error as Error)
        }
      })
    },
  }
}

// Projects often write components as .js files with JSX (Create React App style); esbuild only enables JSX for .jsx/.tsx.
function jsxInJsPlugin(): Plugin {
  return {
    name: 'show-element:jsx-in-js',
    enforce: 'pre',
    async transform(code, id) {
      const file = id.split('?')[0]
      if (!file.endsWith('.js') || file.includes('/node_modules/') || !/<\/?[A-Za-z>]/.test(code)) return
      return transformWithEsbuild(code, file, {loader:'jsx', jsx:'automatic'})
    },
  }
}

/** Re-reads the compared file's variants when it changes; each change starts a new round. */
function watchComparison(file: string, revise: (variants: Variant[]) => void, states: Variant[] | null) {
  let timer: NodeJS.Timeout | undefined
  // The directory rather than the file, so editors that save by replacing the file are still seen.
  watch(dirname(file), (_, name) => {
    if (name !== basename(file)) return
    clearTimeout(timer)
    timer = setTimeout(async () => {
      try {
        const variants = states ?? await readVariants(file)
        if (variants.length) revise(variants)
      } catch {
        // Mid-save or deleted: the next change brings it back.
      }
    }, 150)
  }).unref()
}

export async function main(args: string[]) {
  const {values, positionals} = parseCli(args)
  if (values.help) return console.log(usage)
  if (values.version) return console.log(version())
  const compare = positionals[0] === 'compare'
  if (compare) {
    positionals.shift()
    // stdout carries only the person's answers.
    console.log = console.error
  } else if (values.states || values.question || values.keep) {
    throw new Error('--states, --question and --keep go with show-element compare.' + help)
  }
  if (positionals.length > 1) throw new Error('Expected one file or directory, got ' + positionals.length + '.' + help)
  const port = parsePort(values.port)
  if (port !== undefined && values.server) throw new Error('Use either --server or --port, not both.')
  const target = positionals[0]
  if (target === undefined && !existsSync('package.json')) {
    throw new Error('Pass a component file or a project directory.' + help)
  }
  let input: string
  try {
    input = await realpath(resolve(target ?? '.'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('No such file or directory: ' + target)
    throw error
  }
  const directory = (await stat(input)).isDirectory()
  if (!directory && !isComponentFile(input)) {
    throw new Error('Element previews .tsx, .jsx and .js component files or a directory, not ' + basename(input) + '.' + help)
  }
  if (directory && (compare || values.export || values.props || values.server)) throw new Error('show-element compare, --server, --export and --props require a component file.')
  const states = values.states ? parseStates(values.states) : null
  // With --export, or a file with one variant, the states are the variants. Without --export over several
  // variant exports, every variant renders in every state and the page switches between the states.
  const inputSource = directory ? '' : await readFile(input, 'utf8')
  const exports = compare && !(states && values.export) ? variantsFromSource(input, inputSource) : []
  const matrix = states && exports.length > 1 ? states : null
  const stateVariants = states && !matrix ? states.map(({name, props}): Variant => ({id: name, export: values.export ?? null, props, caption: null})) : null
  let comparison: CompareOptions | undefined
  if (compare) {
    const variants = stateVariants ?? exports
    if (!variants.length) throw new Error('No component exports to compare in ' + basename(input) + '. Export each variant, e.g. export const A = () => <Button />.')
    comparison = {variants, states: matrix, question: values.question ?? null, keep: values.keep ?? false}
  }
  /** Prints each answer as a JSON line; without --keep the first one ends the command. */
  const answerOn = (session: Pick<Awaited<ReturnType<typeof startSession>>, 'revise' | 'onChoice' | 'onError'>) => {
    if (!comparison) return
    watchComparison(input, session.revise, stateVariants)
    // The agent can't see the page, so a variant that fails is reported where it reads: one line per round.
    session.onError((variant, error) => {
      const message = (error.message || error.title).split('\n').map(line => line.trim()).filter(Boolean).join(' ')
      console.error('element compare: ' + variant + ' failed: ' + message)
    })
    session.onChoice((choice) => {
      process.stdout.write(JSON.stringify({file: toPosix(relative(root, input)), ...choice}) + '\n')
      // A moment for anyone else waiting on GET <api>/choice to receive the answer too.
      if (!values.keep) setTimeout(() => process.exit(0), 100)
    })
  }
  const stage = stageFromFlags(values)
  const authContext = values['auth-context']
  const trpcContext = values['trpc-context']
  const packageName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/
  if (trpcContext !== undefined && !packageName.test(trpcContext)) {
    throw new Error('--trpc-context expects a package exporting TRPCProvider, e.g. @my-app/api.')
  }
  if (authContext !== undefined && !packageName.test(authContext)) {
    throw new Error('--auth-context expects a package exporting AuthContext, e.g. @my-app/auth.')
  }
  const root = directory ? input : packageRoot(input)
  const localProviders = await projectProviders(root, values.providers)
  // Without --layout, each file starts in the layout that suits it.
  const stageFor = (file: string, source: string): FileStage => {
    const path = toPosix(relative(root, file))
    const layout = samples?.layouts.get(path) ?? defaultLayout(path, source)
    // A directory flag supplies the default. An explicit single-file
    // invocation (including a copied command) wins over the file fixture.
    const auth = !directory && file === input && values.auth ? undefined : samples?.auth.get(path)
    const initial = values.layout ? stage : { ...stage, layout }
    return { stage: auth ? { ...initial, auth } : initial, defaultLayout: layout }
  }
  const props = parseProps(values.props)
  const samples = values.samples === undefined ? undefined : await loadSamples(values.samples, directory ? { auth: stage.auth } : undefined).catch(error => {
    throw new Error('--samples ' + values.samples + ': ' + error.message)
  })
  const samplesFile = values.samples && toPosix(relative(root, resolve(values.samples)))
  const mocks = values.mocks === undefined ? undefined : await loadMocks(values.mocks).catch(error => {
    throw new Error('--mocks ' + values.mocks + ': ' + error.message)
  })
  const mocksFile = values.mocks && toPosix(relative(root, resolve(values.mocks)))
  if (mocks) console.error('Using local mock responses from ' + values.mocks)
  // A comparison and the component tree are for a person to look at, so they open themselves; a single
  // preview opens on request.
  const open = !values['no-open'] && (compare || directory || values.open)
  if (!directory && (values.server || await isViteProject(root))) {
    if (samples?.imports.size || samples?.embeds.size) throw new Error('Import and iframe samples require standalone Vite. Open the directory instead.')
    if (values['skip-jest-hooks']) throw new Error('--skip-jest-hooks requires standalone Vite. Open the directory instead.')
    // The project's own Vite serves its React; Element only needs to know it is new enough.
    projectReact(root)
    const {previewUrl, session} = await attachVite(root, input, values.server, values.export, props, stageFor(input, inputSource), {port, comparison, samples, samplesFile, providerInputs: values.providers, localProviders, authContext, trpcContext, mocks, mocksFile})
    answerOn(session)
    if (open) openBrowser(previewUrl)
    return
  }
  const reactPackages = reactSource(root)
  // Every path above is absolute. Project configs (Tailwind v3 `content` globs, PostCSS, Next) resolve
  // relative paths against the working directory, so run the standalone server from the project root.
  process.chdir(root)
  const packageDir = nearestPackage(root)
  const cacheDir = packageDir && join(packageDir, 'node_modules/.vite/show-element', port === undefined ? '' : 'port-' + port)
  const [project] = await Promise.all([
    inspectProject(root), prepareShell(),
    directory && cacheDir && port !== undefined ? seedOptimizerCache(cacheDir) : undefined,
  ])
  const startPath = relative(root, input)
  const session = directory ? null : await startSession(startPath, values.export, props, stageFor(input, inputSource).stage, comparison)
  // Vite would default to node_modules/.vite, the cache the project's own dev server is using; pre-bundling
  // there replaces that server's dependencies under it (its next lazy import fails as "Outdated Optimize Dep").
  const providers = new Set(providerPackages(root))
  // If a package also supplies a library namespace, the renderer needs
  // all of it. For explicit bindings, merge every use of the same module.
  const rendererImports = new Map<string, Set<string>>()
  function selectBinding(id: string, binding: string) {
    if (providers.has(id) || id === 'jotai' || id === '@trpc/client' || id === 'react' || id === 'react-dom' || id === '@tanstack/react-router') return
    if (!rendererImports.has(id)) rendererImports.set(id, new Set())
    rendererImports.get(id)!.add(binding)
  }
  if (authContext) selectBinding(authContext, 'AuthContext')
  if (trpcContext) {
    selectBinding(trpcContext, 'TRPCProvider')
    selectBinding(trpcContext, 'default')
  }
  for (const p of localProviders) if ('package' in p) selectBinding(p.package, p.binding)
  // Loading a provider for the first time after the user has interacted
  // can force Vite to rebuild React and discard the component state.
  // Include installed packages up front, leaving linked source to HMR.
  const configured = [
    authContext, trpcContext, trpcContext && '@trpc/client',
    // Lazy RTK Query discovery can otherwise reload the page twice as the
    // store and then its middleware import separate Toolkit entry points.
    ...(localProviders.some(p => p.name === 'redux')
      ? ['react-redux', '@reduxjs/toolkit', '@reduxjs/toolkit/query', '@reduxjs/toolkit/query/react'] : []),
    localProviders.some(p => p.name === 'jotai' || p.name.startsWith('jotai:')) && 'jotai',
    ...new Set(localProviders.filter(p => p.name === 'autoIntl' || p.name.startsWith('intl:')).map(p => p.binding)),
    ...localProviders.map(p => 'package' in p ? p.package : undefined),
  ]
  for (const id of configured) {
    if (!id) continue
    try {
      if (toPosix(resolveFromProject(root, id)).includes('/node_modules/')) providers.add(id)
    } catch {
      // Import-only exports may resolve through Vite instead of Node.
    }
  }
  const server = await createServer({
    root, configFile:false, appType:'custom',
    // Explicit ports often host concurrent previews with different dependency graphs.
    // Keep one optimizer from replacing the other's chunks during a lazy import.
    ...(cacheDir ? {cacheDir} : {}),
    resolve:{alias:project.alias, extensions:project.extensions}, css:project.css,
    server:{
      host:'127.0.0.1', ...(port === undefined ? {} : {port, strictPort:true}),
      // Generated files are immutable for the duration of an attached session.
      // Their creation/removal should never refresh a project tab.
      watch: { ignored: /[/\\]element-preview-[a-zA-Z0-9_-]{6}[/\\](?:index\.html|component\.html|entry\.jsx)$/ },
    },
    plugins:[
      samples?.imports.size ? importSamplesPlugin(root, samples.imports) : null,
      mocks && {
        name: 'show-element:mock-responses',
        configureServer(server) {
          server.httpServer?.once('close', mocks.watch())
          server.middlewares.use((req, res, next) => { if (!mocks(req, res)) next() })
        },
      },
      projectPlugin(root, startPath, project.globalCss, project.wrapperConfig, project.tanstack, values.export, props, stageFor, session?.apiUrl, compare, { samples, samplesFile, skipJestHooks: values['skip-jest-hooks'], providerInputs: values.providers, localProviders, authContext, trpcContext, mocksFile }),
      values['skip-jest-hooks'] && jestGlobalsPlugin(root), reactFallbackPlugin(reactPackages.fallback), jsxInJsPlugin(), ...(project.isNext ? [nextShimsPlugin()] : []),
      ...(project.tanstack?.start ? [tanstackStartPlugin()] : []), react(), paths({root}), workspaceBarrels(root, rendererImports), ...project.extraPlugins],
    // Element supplies its own HTML. Discover dependencies from the warmed module
    // graph, avoiding a scan of every unrelated HTML entry in the application.
    // @vitejs/plugin-react already dedupes and pre-bundles react, react-dom and the JSX runtimes; the
    // renderer also needs react-dom/client. reactFallbackPlugin drops whatever the project lacks from both.
    optimizeDeps:{entries:[], exclude: project.isNext ? ['next/navigation', 'next/link'] : [], include:['react-dom/client', ...providers, ...(project.tanstack ? ['@tanstack/react-router'] : [])]},
  })
  try {
    await server.listen()
  } catch (error) {
    session?.close()
    await server.close()
    if (port !== undefined && /already in use|EADDRINUSE/.test(String((error as Error).message ?? error))) {
      throw new Error('Port ' + port + ' is already in use. Pick another with --port, or leave it out to use the next free port.')
    }
    throw error
  }
  const url = server.resolvedUrls?.local[0] ?? 'http://127.0.0.1:' + server.config.server.port + '/'
  session?.attach(url)
  onExitSignals(() => {
    session?.close()
    process.exit(0)
  })
  console.log('Element    ' + url + (session ? '\nAPI        ' + session.apiUrl : ''))
  // Let compilation overlap the shell and iframe requests. A failed transform is retried
  // by the actual import, where Vite can deliver the diagnostic to the preview panel.
  if (session) answerOn(session)
  // Global styles don't contribute JS dependencies. Let Vite finish the JS crawl
  // while PostCSS runs. The frame still awaits the stylesheet before mounting.
  for (const css of project.globalCss) void server.waitForRequestsIdle(toPosix(resolve(root, css)))
  const preload = [
    ...project.globalCss.map(moduleUrl),
    '/@id/virtual:show-element-renderer',
    ...(project.wrapperConfig ? [moduleUrl(project.wrapperConfig)] : []),
    ...(session ? [moduleUrl(startPath)] : []),
  ]
  for (const url of preload) void server.transformRequest(url).catch(() => {})
  if (open) openBrowser(url)
}
