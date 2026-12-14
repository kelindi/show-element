import { spawn } from 'node:child_process'
import { existsSync, readFileSync, watch } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer, transformWithEsbuild, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { framePage, prepareShell, shellPage, treePage } from './engine/shell'
import { componentTree, escape, ignored } from './engine/tree'
import { extractPropsFromFile } from './engine/props'
import { startSession, type CompareOptions } from './engine/session'
import { parseStates, readVariants, type Variant } from './engine/variants'
import { defaultLayout, stageFromFlags, type FileStage } from './engine/stage'
import { onExitSignals } from './engine/exit'
import { frameEntrySource, providerPackages } from './engine/frame-entry'
import { attachVite, isViteProject } from './engine/vite/attach'
import paths from 'vite-tsconfig-paths'
import { inspectProject, toPosix } from './engine/project'
import { tanstackFrameSource, tanstackStartPlugin, type TanStackProject } from './engine/tanstack'
import { nextShimsPlugin } from './engine/next-shims'
import { projectReact, reactFallbackPlugin, reactSource } from './engine/react'

export const usage = `Usage: show-element [directory] [options]
       show-element <Component.tsx | Component.jsx> [options]
       show-element compare <Variants.tsx> [options]
       show-element mcp

Run it in your project and pick a component: with no arguments, or with a
directory, Element opens a tree of every component it can preview. With a file
it previews that component. In a Vite project a file preview attaches to your
running dev server; otherwise Element starts its own preview server. Each file
preview also gets a local session API (printed as API).

Options:
  --props <json>        Initial props, e.g. '{"label":"Save"}'
  --export <name>       Component export to preview (default: the default export)
  --theme <mode>        system, light or dark (default: system)
  --background <color>  auto or a hex color such as '#181818'
  --grid <px>           off or a grid size in pixels
  --layout <mode>       centered, padded or full (default: full for pages,
                        centered for components)
  --port <n>            Standalone: serve the preview on this port
                        Vite: look for your running dev server on this port
  --server <url>        Your Vite dev server URL, e.g. http://localhost:5173/app/
  --open                Open a file preview in your browser (the component tree
                        and show-element compare open without being asked)
  --no-open             Don't open the browser; open the printed URL yourself
  -v, --version         Print the Element version
  -h, --help            Show this help

show-element compare shows every component export of the file side by side and
waits for the person to pick.
It opens the page in your browser, prints their answer as JSON on stdout and exits;
everything else goes to stderr, including a line for each variant that fails to render.
  --question <text>     Shown above the variants
  --states <json>       Named prop sets, e.g. '{"Default":{},"Loading":{"loading":true}}'.
                        With --export, one tile per set; without, every variant
                        in every set, with a switch between the sets
  --keep                Keep running: print each answer as a line of JSON, and start
                        a new round whenever the file changes

show-element mcp runs an MCP server on stdio for chat apps that show MCP Apps views,
such as Claude desktop. Its show_compare tool takes the API URL of a running comparison
and shows the options in the chat as pictures to pick from, with a link to the live page.
The pictures are taken with your installed Chrome, Edge, Brave or Chromium
(SHOW_ELEMENT_BROWSER picks the executable).

Session API (the printed API URL; send JSON with Content-Type: application/json):
  GET   <api>           Current props, export and stage
  PATCH <api>           Merge {"props":{...}}, {"unsetProps":[...]}, {"export":"Name"}
                        or {"stage":{"theme":"dark","layout":"padded","background":null}}
  GET   <api>/render    Single preview: last browser result for this revision (pending, rendered or error)
  POST  <api>/reset     Remount the component with the current props
  GET   <api>/choice    element compare: the answer, or 204 before there is one;
                        ?wait=<seconds> holds the request until the person answers
  PATCH <api>           {"question":"..."} asks again; {"choice":null} clears the answer`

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
  theme:{type:'string'}, grid:{type:'string'}, layout:{type:'string'}, background:{type:'string'}, server:{type:'string'}, export:{type:'string'}, props:{type:'string'},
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

function projectPlugin(root: string, startPath: string, css: string[], wrapper: string | null, tanstack: TanStackProject | null, exportName: string | undefined, props: Record<string, unknown>, stageFor: (file: string) => Promise<FileStage>, apiUrl: string | undefined, compare: boolean): Plugin {
  const runtimeId = 'virtual:show-element-renderer'
  return {
    name: 'show-element',
    resolveId(id) {
      if (id === runtimeId) return '\0' + id
    },
    async load(id) {
      if (id !== '\0' + runtimeId) return
      // One module serves every file in the project; each frame names its component in #show-element-input.
      return frameEntrySource({
        prelude: "const input = JSON.parse(document.querySelector('#show-element-input').textContent)",
        css: css.map(path => JSON.stringify('/' + path)),
        wrapper: wrapper ? {specifier: JSON.stringify('/' + wrapper), path: JSON.stringify(toPosix(wrapper))} : null,
        // An absolute URL, so Vite doesn't add ?import: the file is then the same module instance that other
        // modules import statically (a TanStack route and the route tree that imports it).
        component: '/* @vite-ignore */ new URL(input.file, location.href).href',
        path: 'input.path',
        root,
        initial: '{export:input.exportName, props:input.props, stage:input.stage, revision:0, resetKey:0}',
        apiUrl: 'input.apiUrl',
        framework: tanstack ? await tanstackFrameSource(tanstack, (file) => JSON.stringify('/' + toPosix(relative(root, file)))) : undefined,
      })
    },
    configureServer(server) {
      // Every preview's file list asks for the tree, so it is read once per directory until a component changes.
      const trees = new Map<string, Promise<string>>()
      const tree = (dir: string) => {
        if (!trees.has(dir)) trees.set(dir, componentTree(root, dir).catch((error) => (trees.delete(dir), Promise.reject(error))))
        return trees.get(dir)!
      }
      for (const event of ['add', 'unlink', 'addDir', 'unlinkDir']) server.watcher.on(event, () => trees.clear())
      server.watcher.on('change', (file) => /\.[cm]?[jt]sx?$/.test(file) && trees.clear())
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (url.pathname === '/') {
          res.writeHead(302, {Location: projectRoute + '?path=' + encodeURIComponent(startPath)})
          return res.end()
        }
        if (url.pathname !== projectRoute) return next()
        try {
          const requested = url.searchParams.get('path') ?? ''
          const path = await realpath(resolve(root, requested))
          const rel = relative(root, path)
          const parts = rel.split(sep)
          if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || parts.some(part => ignored.has(part))) {
            res.statusCode = 404
            return res.end('Unknown project path')
          }
          const info = await stat(path)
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
            if (url.searchParams.has('rows')) return res.end(await tree(path))
            const name = [basename(root), ...(rel ? rel.split(sep) : [])].join('/')
            return res.end('<!doctype html>' + await treePage(name, await tree(path)))
          }
          if (!info.isFile() || !isComponentFile(rel)) {
            res.statusCode = 404
            return res.end('Select a .tsx, .jsx or .js file')
          }
          const selectedExport = url.searchParams.get('export') ?? (isStart ? exportName : undefined)
          // Only the file named on the command line is bound to the session API.
          const session = isStart ? apiUrl : undefined
          const {stage, defaultLayout} = await stageFor(path)
          if (!url.searchParams.has('show-element-frame')) {
            url.searchParams.set('show-element-frame', '1')
            const propSchemas = await extractPropsFromFile(path)
            res.end('<!doctype html>' + await shellPage({
              file: basename(rel), path: toPosix(rel), frame: url.pathname + url.search, stage, defaultLayout, exportName: selectedExport,
              props: isStart ? props : {}, propSchemas, apiUrl: session, compare: isStart && compare,
              // A comparison is one file's page; every other preview lists the project's components beside it,
              // open from the start when the run began on a directory.
              tree: isStart && compare ? undefined : {url: projectRoute, name: basename(root), open: startPath === ''},
            }))
            return
          }
          const config = {
            stage,
            // Vite decodes module URLs with decodeURI, which leaves reserved characters such as the $ in a
            // TanStack route file (posts.$postId.tsx) escaped, so only escape what a path can't contain.
            file: '/' + rel.split(sep).map((part) => encodeURI(part).replace(/[?#]/g, encodeURIComponent)).join('/'),
            path: toPosix(rel),
            exportName: selectedExport,
            props: isStart ? props : {},
            apiUrl: session,
          }
          const html = '<!doctype html>' + framePage(escape(rel), '', '<script type="application/json" id="show-element-input">' + scriptJson(config) + '</script>'
            + '<script type="module" src="/@id/virtual:show-element-renderer"></script>')
          res.end(await server.transformIndexHtml(url.pathname, html))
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
  const matrix = compare && states && !values.export && (await readVariants(input)).length > 1 ? states : null
  const stateVariants = states && !matrix ? states.map(({name, props}): Variant => ({id: name, export: values.export ?? null, props, caption: null})) : null
  let comparison: CompareOptions | undefined
  if (compare) {
    const variants = stateVariants ?? await readVariants(input)
    if (!variants.length) throw new Error('No component exports to compare in ' + basename(input) + '. Export each variant, e.g. export const A = () => <Button />.')
    comparison = {variants, states: matrix, question: values.question ?? null}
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
  const root = directory ? input : packageRoot(input)
  // Without --layout, each file starts in the layout that suits it.
  const stageFor = async (file: string): Promise<FileStage> => {
    const layout = defaultLayout(relative(root, file), await readFile(file, 'utf8'))
    return {stage: values.layout ? stage : {...stage, layout}, defaultLayout: layout}
  }
  const props = parseProps(values.props)
  // A comparison and the component tree are for a person to look at, so they open themselves; a single
  // preview opens on request.
  const open = !values['no-open'] && (compare || directory || values.open)
  if (!directory && (values.server || await isViteProject(root))) {
    // The project's own Vite serves its React; Element only needs to know it is new enough.
    projectReact(root)
    const {previewUrl, session} = await attachVite(root, input, values.server, values.export, props, await stageFor(input), {port, comparison})
    answerOn(session)
    if (open) openBrowser(previewUrl)
    return
  }
  const reactPackages = reactSource(root)
  // Every path above is absolute. Project configs (Tailwind v3 `content` globs, PostCSS, Next) resolve
  // relative paths against the working directory, so run the standalone server from the project root.
  process.chdir(root)
  // The shell pages are bundled once, alongside the project scan, so the first page isn't kept waiting;
  // a directory's components are read now too, since its tree is what opens.
  const [project] = await Promise.all([inspectProject(root), prepareShell(), directory ? componentTree(root, root) : null])
  const startPath = relative(root, input)
  const session = directory ? null : await startSession(startPath, values.export, props, (await stageFor(input)).stage, comparison)
  // Vite would default to node_modules/.vite, the cache the project's own dev server is using; pre-bundling
  // there replaces that server's dependencies under it (its next lazy import fails as "Outdated Optimize Dep").
  const packageDir = nearestPackage(root)
  const providers = providerPackages(root)
  const server = await createServer({
    root, configFile:false, appType:'custom',
    ...(packageDir ? {cacheDir: join(packageDir, 'node_modules/.vite/show-element')} : {}),
    resolve:{alias:project.alias, extensions:project.extensions}, css:project.css,
    server:{host:'127.0.0.1', ...(port === undefined ? {} : {port, strictPort:true})},
    plugins:[projectPlugin(root, startPath, project.globalCss, project.wrapperConfig, project.tanstack, values.export, props, stageFor, session?.apiUrl, compare),
      reactFallbackPlugin(reactPackages.fallback), jsxInJsPlugin(), ...(project.isNext ? [nextShimsPlugin()] : []),
      ...(project.tanstack?.start ? [tanstackStartPlugin()] : []), react(), paths({root}), ...project.extraPlugins],
    // @vitejs/plugin-react already dedupes and pre-bundles react, react-dom and the JSX runtimes; the
    // renderer also needs react-dom/client. reactFallbackPlugin drops whatever the project lacks from both.
    optimizeDeps:{include:['react-dom/client', ...providers, ...(project.tanstack ? ['@tanstack/react-router'] : [])]},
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
  if (session) answerOn(session)
  if (open) openBrowser(url)
}
