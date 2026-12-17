// Project-level Next.js behaviour for the standalone preview server: env, next.config, PostCSS/Tailwind,
// static image imports and the fonts a root layout applies.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createJiti } from 'jiti'
import { register } from 'tsx/cjs/api'
import { tsImport } from 'tsx/esm/api'
import { loadEnv, transformWithEsbuild, type Plugin, type ViteDevServer } from 'vite'
import { backgroundTailwind } from './tailwind-worker'
import { fontModuleCode } from './next-shims'
import { fontDeclarations } from './next-transforms'
import { cleanId, configExtensions, findFirst, hasDep, importFrom, nextRootFiles, readPackageJson, resolveFromProject } from './project'

async function importTypeScriptConfig(file: string) {
  try {
    // A scoped tsImport cannot intercept createRequire() inside a CommonJS
    // config. Install the resolver for the synchronous evaluation only, so
    // workspace helpers work without running the config's side effects twice.
    if (basename(file) === 'next.config.ts' && readPackageJson(dirname(file))?.type !== 'module' &&
        (await readFile(file, 'utf8')).includes('createRequire')) {
      const unregister = register()
      try {
        return createRequire(file)(file)
      } finally {
        unregister()
      }
    }
    return await tsImport(pathToFileURL(file).href, import.meta.url)
  } catch (error) {
    // Retry missing imports with jiti's resolver for extensionless TypeScript workspace subpaths.
    const code = (error as NodeJS.ErrnoException)?.code
    if (basename(file) !== 'next.config.ts' || !['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX'].includes(code ?? '')) throw error
    // Native createRequire() inside the config bypasses jiti. Give those calls TS resolution
    // for the retry, including helpers with syntax Node's strip-only mode can't handle.
    const unregister = register()
    try {
      return await withTimeout(createJiti(file, { tryNative: false }).import(file), 10000, 'Retrying next.config')
    } finally {
      unregister()
    }
  }
}

async function importConfig(file: string): Promise<unknown> {
  // Node loads JavaScript configs itself, as `next dev` does; only TypeScript ones need tsx.
  const mod = (/\.[mc]?ts$/.test(file) ? await importTypeScriptConfig(file) : await import(pathToFileURL(file).href)) as { default?: unknown }
  let value: unknown = mod.default ?? mod
  // CommonJS compiled from TS can double-wrap the default export.
  if (value && typeof value === 'object' && 'default' in value && Object.keys(value).length === 1) {
    value = (value as { default: unknown }).default
  }
  return value
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string) {
  let timer: NodeJS.Timeout
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' took longer than ' + ms + 'ms')), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

interface NextConfigSubset {
  env?: Record<string, unknown>
}

/** Loads next.config.* the way `next dev` would, for the parts a client preview needs. */
async function loadNextConfig(root: string): Promise<NextConfigSubset | null> {
  const file = findFirst(root, configExtensions.map((ext) => 'next.config.' + ext))
  if (!file) return null
  try {
    let config = await withTimeout(importConfig(file), 10000, 'Loading next.config')
    if (typeof config === 'function') {
      const pending = config('phase-development-server', { defaultConfig: {} })
      config = await withTimeout(Promise.resolve(pending), 10000, 'Evaluating next.config')
    }
    return config && typeof config === 'object' ? (config as NextConfigSubset) : null
  } catch (error) {
    console.warn('element: could not load ' + file + ' (' + ((error as Error).message ?? error) + '). Its env values are not defined in the preview.')
    return null
  }
}

/** process.env values Next.js inlines into client code: NEXT_PUBLIC_* from .env files and the shell, plus next.config env. */
export async function nextDefines(root: string) {
  const define: Record<string, string> = { 'process.env.NODE_ENV': JSON.stringify('development') }
  const values: Record<string, unknown> = { ...loadEnv('development', root, 'NEXT_PUBLIC_') }
  for (const [key, value] of Object.entries((await loadNextConfig(root))?.env ?? {})) values[key] = value
  for (const [key, value] of Object.entries(values)) {
    if (/^[A-Za-z_$][\w$]*$/.test(key) && value !== undefined) define['process.env.' + key] = JSON.stringify(String(value))
  }
  return define
}

const postcssConfigFiles = [
  ...configExtensions.map((ext) => 'postcss.config.' + ext),
  ...configExtensions.map((ext) => '.postcssrc.' + ext),
  '.postcssrc.json',
  '.postcssrc',
]

/** A package's default export (or the module itself when it has none), resolved from `from`. */
async function importDefault(from: string, name: string) {
  const mod = await importFrom(from, name)
  return mod.default ?? mod
}

/**
 * Builds the project's PostCSS plugins with Tailwind's scan base pinned to the project root.
 * Tailwind v4 otherwise scans process.cwd(), which is wherever the CLI was started.
 */
export async function loadPostcssPlugins(root: string, file = findFirst(root, postcssConfigFiles), onClose?: (close: () => void) => void): Promise<unknown[] | null> {
  if (!file) return null
  let config: unknown
  if (file.endsWith('.json') || file.endsWith('.postcssrc')) {
    config = JSON.parse(await readFile(file, 'utf8'))
  } else {
    config = await importConfig(file)
    if (typeof config === 'function') config = await config({ env: 'development', cwd: root, file })
  }
  const plugins = (config as { plugins?: unknown } | null)?.plugins
  if (!plugins) return []
  const list: unknown[] = []
  const instantiate = async (name: string, options: unknown) => {
    if (options === false) return null
    let opts = options === true || options === undefined || options === null ? {} : options
    if (name === '@tailwindcss/postcss' && typeof opts === 'object' && !('base' in (opts as object))) {
      opts = { base: root, ...(opts as object) }
    }
    if (onClose && name === 'tailwindcss' && !list.length && typeof opts === 'object' && !Object.keys(opts as object).length) {
      const background = backgroundTailwind(file)
      if (background) {
        onClose(background.close)
        return background.transform
      }
    }
    const factory = await importDefault(file, name)
    return typeof factory === 'function' ? (factory as (options: unknown) => unknown)(opts) : factory
  }
  if (Array.isArray(plugins)) {
    for (const item of plugins) {
      if (typeof item === 'string') list.push(await instantiate(item, {}))
      else if (Array.isArray(item) && typeof item[0] === 'string') list.push(await instantiate(item[0], item[1]))
      else list.push(item)
    }
  } else if (typeof plugins === 'object') {
    for (const [name, options] of Object.entries(plugins as Record<string, unknown>)) list.push(await instantiate(name, options))
  }
  return list.filter(Boolean)
}

type Loader = (this: unknown, source: string) => unknown

/** The webpack/Turbopack loader create-next-app configures for Tailwind v4 when there is no PostCSS config. */
async function loadTailwindTurbopackLoader(root: string): Promise<Loader | null> {
  try {
    return (await importDefault(join(root, 'package.json'), '@tailwindcss/turbopack')) as Loader
  } catch {
    return null
  }
}

function imageSize(buffer: Buffer, ext: string): { width?: number; height?: number } {
  try {
    if (ext === '.svg') {
      const tag = buffer.toString('utf8').match(/<svg\b[^>]*>/i)?.[0] ?? ''
      const attr = (name: string) => tag.match(new RegExp('\\s' + name + '\\s*=\\s*["\']\\s*([\\d.]+)(px)?\\s*["\']'))?.[1]
      const viewBox = tag.match(/viewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim().split(/[\s,]+/).map(Number)
      const width = attr('width') ? Number(attr('width')) : viewBox?.[2]
      const height = attr('height') ? Number(attr('height')) : viewBox?.[3]
      return { width, height }
    }
    if (buffer.toString('ascii', 1, 4) === 'PNG') return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    if (buffer.toString('ascii', 0, 3) === 'GIF') return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
    if (buffer.toString('ascii', 0, 2) === 'BM') return { width: buffer.readInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) }
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buffer.toString('ascii', 12, 16)
      if (chunk === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff }
      if (chunk === 'VP8L') {
        const bits = buffer.readUInt32LE(21)
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
      }
      if (chunk === 'VP8X') return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 }
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2
      while (offset < buffer.length) {
        if (buffer[offset] !== 0xff) return {}
        const marker = buffer[offset + 1]
        const length = buffer.readUInt16BE(offset + 2)
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
        }
        offset += 2 + length
      }
    }
    if (ext === '.ico' && buffer.readUInt16LE(2) === 1) return { width: buffer[6] || 256, height: buffer[7] || 256 }
  } catch {
    /* Unknown or truncated image: Next.js would fail the build, the preview just omits the size. */
  }
  return {}
}

const staticImageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.svg'])

/** Files whose module-level next/font calls style the whole app (root layouts, the custom App and Document). */
function rootLayoutFiles(root: string) {
  return nextRootFiles(root, { document: true }).map((file) => join(root, file))
}

/** Could `file` be one of rootLayoutFiles (also when it was just added or removed)? */
const isRootLayoutName = (file: string) => /^(layout|_app|_document)\.[jt]sx?$/.test(basename(file))

const rootFontsId = 'show-element-next-root-fonts'
/** The standalone frame's entry module, defined in server.ts. */
const frameEntryId = '\0virtual:show-element-renderer'

export function nextProjectPlugins(): Plugin[] {
  let root = process.cwd()
  let tailwindLoader: Loader | null = null
  let svgr: ((code: string, file: string) => Promise<string>) | null = null

  let closeWorker: (() => void) | undefined
  let sessionFallback = false
  const configPlugin: Plugin = {
    closeBundle() { closeWorker?.() },
    name: 'show-element:next-config',
    configureServer(server) {
      // A project's own NextAuth v4 SessionProvider fetches this route on mount.
      // Its client expects an empty object for a signed-out session.
      try {
        const pkg = readPackageJson(dirname(resolveFromProject(root, 'next-auth')))
        if (pkg?.name !== 'next-auth' || !pkg.version?.startsWith('4.')) return
      } catch {
        return
      }
      sessionFallback = true
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' || req.url?.split('?')[0] !== '/api/auth/session') return next()
        res.writeHead(200, {
          'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Element-Session-Fallback': '1',
        })
        res.end('{}')
      })
    },
    transformIndexHtml(html) {
      if (sessionFallback && html.includes('data-element-preview')) {
        return [{ tag: 'meta', attrs: { name: 'element-session-fallback', content: '/api/auth/session' } }]
      }
    },
    async config(config) {
      root = resolve(config.root ?? process.cwd())
      const postcssConfig = findFirst(root, postcssConfigFiles)
      const loadPostcss = async () => {
        if (config.css?.postcss !== undefined) return undefined
        try {
          const plugins = await loadPostcssPlugins(root, postcssConfig, close => { closeWorker = close })
          return plugins ? { postcss: { plugins } } : undefined
        } catch (error) {
          console.warn('element: could not load the PostCSS config (' + ((error as Error).message ?? error) + '). Falling back to Vite’s loader.')
          return undefined
        }
      }
      const [define, css, loader, svgrTransform] = await Promise.all([
        nextDefines(root),
        loadPostcss(),
        postcssConfig ? null : loadTailwindTurbopackLoader(root),
        hasDep(readPackageJson(root), '@svgr/webpack') ? loadSvgr(root) : null,
      ])
      tailwindLoader = loader
      svgr = svgrTransform
      const result: Record<string, unknown> = { define }
      if (css) result.css = css
      return result
    },
  }

  const tailwindPlugin: Plugin = {
    name: 'show-element:next-tailwind',
    enforce: 'pre',
    async transform(code, id) {
      const file = cleanId(id)
      if (!tailwindLoader || !file.endsWith('.css') || /[?&](raw|url)\b/.test(id) || id.startsWith('\0')) return
      const loader = tailwindLoader
      const plugin = this
      const output = await new Promise<string | undefined>((resolvePromise, reject) => {
        const context = {
          async: () => (error: Error | null, result?: string | Buffer) => (error ? reject(error) : resolvePromise(result?.toString())),
          getOptions: () => ({ base: root, optimize: false }),
          resourcePath: file,
          resource: file,
          addDependency: (dependency: string) => plugin.addWatchFile(dependency),
          addContextDependency: () => {},
          addMissingDependency: () => {},
          emitWarning: (warning: Error) => plugin.warn(warning.message),
        }
        Promise.resolve(loader.call(context, code)).catch(reject)
      })
      return output === undefined || output === code ? undefined : { code: output, map: null }
    },
  }

  const imagePlugin: Plugin = {
    name: 'show-element:next-static-images',
    enforce: 'pre',
    async load(id) {
      if (id.startsWith('\0') || /[?#]/.test(id)) return
      const ext = extname(id).toLowerCase()
      if (!staticImageExtensions.has(ext) || !existsSync(id)) return
      const buffer = await readFile(id)
      if (ext === '.svg' && svgr) {
        const jsx = await svgr(buffer.toString('utf8'), id)
        return (await transformWithEsbuild(jsx, id + '.jsx', { loader: 'jsx', jsx: 'automatic' })).code
      }
      // Next.js imports images as StaticImageData objects rather than URL strings.
      const { width, height } = imageSize(buffer, ext)
      return [
        'import src from ' + JSON.stringify(id + '?url'),
        'export default { src, width: ' + (width ?? 'undefined') + ', height: ' + (height ?? 'undefined') + ', blurWidth: 0, blurHeight: 0 }',
      ].join('\n')
    },
  }

  // Built once per server and rebuilt only after a root layout changes.
  let rootFonts: Promise<string | null> | null = null
  const rootFontsPlugin: Plugin = {
    name: 'show-element:next-root-fonts',
    configureServer(server: ViteDevServer) {
      const invalidate = (file: string) => {
        if (!isRootLayoutName(file)) return
        rootFonts = null
        const mod = server.moduleGraph.getModuleById('\0' + rootFontsId)
        if (mod) server.moduleGraph.invalidateModule(mod)
      }
      for (const event of ['add', 'change', 'unlink']) server.watcher.on(event, invalidate)
    },
    resolveId(id) {
      if (id === rootFontsId) return '\0' + rootFontsId
    },
    async load(id) {
      if (id !== '\0' + rootFontsId) return
      for (const file of rootLayoutFiles(root)) this.addWatchFile(file)
      rootFonts ??= rootFontsModule(root)
      return (await rootFonts) ?? ''
    },
    transform(code, id) {
      // Only the component frame imports the root fonts; Element's own UI pages keep theirs.
      // Prepended on the first line, so the entry's line numbers stay the same.
      if (id === frameEntryId) return { code: 'import ' + JSON.stringify(rootFontsId) + ';' + code, map: null }
    },
  }

  return [configPlugin, tailwindPlugin, imagePlugin, rootFontsPlugin]
}

/** Applies the fonts root layouts put on <html>/<body>, so classes like `font-sans` resolve as in the app. */
export async function rootFontsModule(root: string) {
  const fonts = fontModuleCode(root)
  const lines: string[] = []
  let index = 0
  for (const file of rootLayoutFiles(root)) {
    let declarations
    try {
      declarations = fontDeclarations(await readFile(file, 'utf8'), file)
    } catch {
      continue
    }
    for (const declaration of declarations) {
      if (!declaration.options || typeof declaration.options !== 'object') continue
      if (!declaration.usesVariable && !declaration.usesClassName) continue
      const loader = declaration.font === 'local' ? fonts.local(dirname(file)) : fonts.google(declaration.font)
      const name = 'font' + index++
      lines.push('const ' + name + ' = ' + loader + '(' + JSON.stringify(declaration.options) + ')')
      if (declaration.usesVariable) lines.push('if (' + name + '.variable) document.documentElement.classList.add(' + name + '.variable)')
      if (declaration.usesClassName) lines.push('document.body.classList.add(' + name + '.className)')
    }
  }
  if (!lines.length) return null
  return ['import { googleFont, localFont } from "show-element-next-shim:runtime"', ...lines].join('\n')
}

async function loadSvgr(root: string) {
  try {
    const webpackEntry = resolveFromProject(root, '@svgr/webpack')
    const core = (await importDefault(webpackEntry, '@svgr/core')) as { transform: (code: string, config: object, state: object) => Promise<string> }
    const jsx = await importDefault(webpackEntry, '@svgr/plugin-jsx')
    return (code: string, file: string) =>
      core.transform(code, { plugins: [jsx], jsxRuntime: 'automatic', exportType: 'default' }, { filePath: file, caller: { name: 'show-element' } })
  } catch {
    return null
  }
}

