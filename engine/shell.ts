import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { PropSchemas } from './props'
import type { Layout, Stage } from './stage'
import { escape } from './tree'

/** Everything the shell page needs to know about one preview; read by ui/shell/main.ts. */
export interface ShellConfig {
  file: string
  /** Project-relative, so per-file settings remembered in the browser survive restarts. */
  path: string
  frame: string
  stage: Stage
  defaultLayout: Layout
  apiUrl?: string
  exportName?: string
  props?: Record<string, unknown>
  propSchemas?: PropSchemas
  propStream?: string
  propVersion?: string
  /** element compare: show the session's variants side by side and collect the person's choice. */
  compare?: boolean
  auth?: boolean
  fileAuth?: boolean
  sampleAuth?: Stage['auth']
  providerInputs?: string[]
  skipJestHooks?: boolean
  trpcContext?: string
  authContext?: string
  samples?: Record<string, unknown>
  presets?: Record<string, Record<string, unknown>>
  samplesFile?: string
  sampleStream?: string
  sampleVersion?: string
  autoFill?: boolean
  directoryDefaults?: boolean
  mocksFile?: string
  /**
   * The component tree, where the server has one (standalone previews): its URL, the project's name, and whether
   * the list of components beside the preview starts open (it does when the run began on a directory).
   */
  tree?: { url: string; name: string; open: boolean; authScope?: string; fileId?: string }
}

const source = fileURLToPath(new URL('../ui/shell/', import.meta.url))
let pages: Promise<{ shell: string; tree: string }> | undefined

/** Bundles ui/shell into its two HTML templates (the preview shell and the component tree), once per process. */
export function prepareShell() {
  return (pages ??= bundleShell())
}

async function bundleShell() {
  const read = (name: string) => readFile(source + name, 'utf8')
  const [shell, tree, mark, bundle] = await Promise.all([
    read('index.html'),
    read('tree.html'),
    read('mark.svg'),
    build({
      absWorkingDir: source,
      entryPoints: ['main.ts', 'tree.ts', 'styles/index.css', 'styles/tree.css'],
      outdir: 'out',
      bundle: true,
      minify: true,
      write: false,
      format: 'iife',
      target: 'es2022',
      charset: 'utf8',
      // Don't pick up whatever tsconfig.json sits above an installed copy of Element.
      tsconfigRaw: {},
      logLevel: 'silent',
    }),
  ])
  const output = (name: string) => bundle.outputFiles.find((file) => basename(file.path) === name)!.text
  const page = (html: string, script: string, style: string) =>
    html.replace('<!--shell-mark-->', () => mark).replace('/*shell-style*/', () => output(style)).replace('/*shell-script*/', () => output(script))
  return { shell: page(shell, 'main.js', 'index.css'), tree: page(tree, 'tree.js', 'tree.css') }
}

export async function shellPage(config: ShellConfig) {
  return (await prepareShell()).shell.replace('/*shell-config*/', () => JSON.stringify(config).replaceAll('<', '\\u003c'))
}

/** The page a preview frame loads, around `#root`; `head` and `body` add its scripts. */
export function framePage(title: string, head: string, body: string) {
  return '<html data-element-preview><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + ' · Element</title>'
    + head + '</head><body><div id="root"></div>' + body + '</body></html>'
}

/** The component tree page: `name` heads it and `rows` is the HTML from engine/tree.ts. */
export async function treePage(name: string, rows: string, version: string, scope: string) {
  return (await prepareShell()).tree.replace('<!--tree-scope-->', scope).replace('<!--tree-version-->', version).replaceAll('<!--tree-name-->', () => escape(name)).replace('<!--tree-rows-->', () => rows)
}
