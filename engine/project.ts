import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { loadConfigFromFile, type AliasOptions, type CSSOptions, type PluginOption } from 'vite'
import { tanstackProject, tanstackRootFiles, type TanStackProject } from './tanstack'

export interface ProjectConfig {
  isNext: boolean
  tanstack: TanStackProject | null
  alias?: AliasOptions
  extensions?: string[]
  css?: CSSOptions
  extraPlugins: PluginOption[]
  globalCss: string[]
  wrapperConfig: string | null
}

/** Extensions a project config file (vite.config, next.config, postcss.config) may have, in lookup order. */
export const configExtensions = ['js', 'mjs', 'ts', 'mts', 'cjs', 'cts']
export const viteConfigFiles = configExtensions.map((ext) => 'vite.config.' + ext)
const wrapperConfigFiles = ['tsx', 'ts', 'jsx', 'js'].map((ext) => 'element.config.' + ext)

const safeTargetPlugins = [/^vite-plugin-svgr/, /^@tailwindcss\//, /^tailwindcss/, /^vite:svg/]

const ignoredScanDirs = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', '.next'])

const globalCssCandidates = [
  'src/index.css',
  'src/main.css',
  'src/styles.css',
  'src/globals.css',
  'src/global.css',
  'src/app/globals.css',
  'src/styles/globals.css',
  'app/globals.css',
  'styles/globals.css',
  'index.css',
]

const scriptExtensions = ['tsx', 'ts', 'jsx', 'js']

const entryCandidates = ['src/main', 'src/index'].flatMap((base) => scriptExtensions.map((ext) => base + '.' + ext))

/**
 * Existing Next.js files that apply to every page, relative to the root: App Router root layouts (including
 * ones in route groups such as app/(site)/layout.tsx) and the Pages Router custom App, plus the custom
 * Document when `document` is set. Element reads their stylesheet imports and fonts; it never renders them.
 */
export function nextRootFiles(root: string, { document = false } = {}) {
  const names = (dir: string, name: string) => scriptExtensions.map((ext) => dir + '/' + name + '.' + ext)
  const files = [
    ...['app', 'src/app'].flatMap((dir) => names(dir, 'layout')),
    ...['pages', 'src/pages'].flatMap((dir) => [...names(dir, '_app'), ...(document ? names(dir, '_document') : [])]),
  ]
  for (const dir of ['app', 'src/app']) {
    try {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (entry.isDirectory() && /^\(.+\)$/.test(entry.name)) files.push(...names(dir + '/' + entry.name, 'layout'))
      }
    } catch {
      /* No app directory. */
    }
  }
  return files.filter((file) => existsSync(join(root, file)))
}

// Side-effect imports, and `?url` imports that a TanStack Start root route links from its head.
const cssImportPattern = /\bimport\s+(?:['"]([^'"?]+\.(?:css|scss|sass|less))['"]|[\w$]+\s+from\s+['"]([^'"?]+\.(?:css|scss|sass|less))\?url['"])/g
const tailwindPattern = /@import\s+['"]tailwindcss|@tailwind\s|@theme\s/

interface PackageJson {
  type?: string
  version?: string
  name?: string
  sideEffects?: boolean | string[]
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

export function readPackageJson(dir: string): PackageJson | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson
  } catch {
    return null
  }
}

export function hasDep(pkg: PackageJson | null, name: string) {
  return Boolean(pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name])
}

export function toPosix(path: string) {
  return path.split(sep).join('/')
}

/** A module id without its ?query or #hash. */
export const cleanId = (id: string) => id.replace(/[?#].*$/, '')

/** The first of `names` that exists in `dir`, as an absolute path. */
export function findFirst(dir: string, names: string[]) {
  return names.map((name) => join(dir, name)).find(existsSync)
}

/** Resolves `specifier` from the project, so the project's own installed copy is used. Throws when it can't be resolved. */
export function resolveFromProject(root: string, specifier: string) {
  return createRequire(join(root, 'package.json')).resolve(specifier)
}

/** Imports `specifier` as Node would resolve it from `from`, a file path. Throws when it can't be resolved or loaded. */
export async function importFrom(from: string, specifier: string) {
  return (await import(pathToFileURL(createRequire(from).resolve(specifier)).href)) as Record<string, unknown>
}

/** Imports the project's own copy of `specifier`, or null when it isn't installed or fails to load. */
async function importFromProject(root: string, specifier: string) {
  try {
    return await importFrom(join(root, 'package.json'), specifier)
  } catch {
    return null
  }
}

function insideRoot(root: string, candidate: string) {
  const rel = relative(root, candidate)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null
  return existsSync(candidate) ? toPosix(rel) : null
}

interface PathAlias {
  pattern: string
  targets: string[]
  base: string
}

/** `compilerOptions.paths` from tsconfig.json or jsconfig.json, following `extends`. */
function pathAliases(root: string): { aliases: PathAlias[]; baseUrl?: string } {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    try {
      const { config, error } = ts.readConfigFile(file, ts.sys.readFile)
      if (error) continue
      // Only `paths` and `baseUrl` are needed, so skip expanding include/exclude globs (a whole-tree walk).
      const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] }
      const { options } = ts.parseJsonConfigFileContent(config, host, root, undefined, file)
      const base = options.baseUrl ?? (options as { pathsBasePath?: string }).pathsBasePath ?? root
      return {
        aliases: Object.entries(options.paths ?? {}).map(([pattern, targets]) => ({ pattern, targets, base })),
        baseUrl: options.baseUrl,
      }
    } catch {
      /* An unreadable config falls back to the conventional aliases. */
    }
  }
  return { aliases: [] }
}

function resolveCssImport(root: string, entryRel: string, specifier: string, paths: ReturnType<typeof pathAliases>): string | null {
  if (specifier.startsWith('.')) {
    const entryDir = entryRel.includes('/') ? entryRel.slice(0, entryRel.lastIndexOf('/')) : ''
    return insideRoot(root, resolve(root, entryDir, specifier))
  }
  for (const { pattern, targets, base } of paths.aliases) {
    const star = pattern.indexOf('*')
    const prefix = star === -1 ? pattern : pattern.slice(0, star)
    const suffix = star === -1 ? '' : pattern.slice(star + 1)
    if (star === -1 ? specifier !== pattern : !specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue
    const rest = star === -1 ? '' : specifier.slice(prefix.length, specifier.length - suffix.length)
    for (const target of targets) {
      const found = insideRoot(root, resolve(base, target.replace('*', rest)))
      if (found) return found
    }
  }
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const rest = specifier.slice(2)
    return insideRoot(root, resolve(root, 'src', rest)) ?? insideRoot(root, resolve(root, rest))
  }
  if (specifier.startsWith('/')) {
    return insideRoot(root, resolve(root, specifier.slice(1)))
  }
  if (paths.baseUrl) {
    const found = insideRoot(root, resolve(paths.baseUrl, specifier))
    if (found) return found
  }
  // A package stylesheet such as 'katex/dist/katex.min.css', when installed inside the project.
  try {
    return insideRoot(root, resolveFromProject(root, specifier))
  } catch {
    return null
  }
}

async function collectCssFiles(root: string, maxFiles: number, maxDepth: number): Promise<string[]> {
  const results: string[] = []

  async function walk(dir: string, depth: number) {
    if (results.length >= maxFiles || depth > maxDepth) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (results.length >= maxFiles) return
      if (entry.name.startsWith('.') || ignoredScanDirs.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.css')) {
        results.push(toPosix(relative(root, full)))
      }
    }
  }

  await walk(root, 0)
  return results
}

export function findWrapperConfig(projectDir: string): string | null {
  return wrapperConfigFiles.find((file) => existsSync(join(projectDir, file))) ?? null
}

export async function findGlobalCss(root: string): Promise<string[]> {
  const found = new Set<string>()
  for (const rel of globalCssCandidates) {
    if (existsSync(join(root, rel))) found.add(toPosix(normalize(rel)))
  }

  const paths = pathAliases(root)
  // Next.js root layouts, the custom App and TanStack root routes import the global CSS the way an entry file does.
  const entries = [
    ...entryCandidates.filter((file) => existsSync(join(root, file))),
    ...nextRootFiles(root),
    ...tanstackRootFiles(root).map((file) => toPosix(relative(root, file))),
  ]
  for (const entryRel of entries) {
    let source: string
    try {
      source = await readFile(join(root, entryRel), 'utf8')
    } catch {
      continue
    }
    for (const match of source.matchAll(cssImportPattern)) {
      const resolved = resolveCssImport(root, entryRel, match[1] ?? match[2], paths)
      if (resolved) found.add(resolved)
    }
  }

  if (found.size === 0) {
    const cssFiles = await collectCssFiles(root, 50, 5)
    for (const rel of cssFiles) {
      try {
        const content = await readFile(join(root, rel), 'utf8')
        if (tailwindPattern.test(content)) found.add(rel)
      } catch {
        /* Skip unreadable files. */
      }
    }
  }

  return [...found]
}

export async function loadViteConfig(projectDir: string, configFile?: string) {
  const targetVite = (await importFromProject(projectDir, 'vite')) as
    | { loadConfigFromFile?: typeof loadConfigFromFile; default?: { loadConfigFromFile?: typeof loadConfigFromFile } }
    | null
  const load = targetVite?.loadConfigFromFile ?? targetVite?.default?.loadConfigFromFile ?? loadConfigFromFile

  // Project configs commonly resolve paths relative to process.cwd().
  const previousCwd = process.cwd()
  try {
    process.chdir(projectDir)
    const result = await load({ command: 'serve', mode: 'development' }, configFile, projectDir)
    return result?.config ?? {}
  } finally {
    process.chdir(previousCwd)
  }
}

async function flattenPlugins(plugins: unknown): Promise<Array<{ name?: string }>> {
  const out: Array<{ name?: string }> = []
  const queue = [await plugins]
  while (queue.length > 0) {
    const item = await queue.shift()
    if (!item) continue
    if (Array.isArray(item)) queue.push(...item)
    else if (typeof item === 'object') out.push(item as { name?: string })
  }
  return out
}

export async function inspectProject(root: string): Promise<ProjectConfig> {
  const pkg = readPackageJson(root)
  const info: ProjectConfig = {
    isNext: hasDep(pkg, 'next'),
    // Workspace packages can ship CommonJS .js shims alongside their TypeScript sources.
    extensions: existsSync(join(root, 'tsconfig.json')) ? ['.mjs', '.mts', '.ts', '.tsx', '.js', '.jsx', '.json'] : undefined,
    tanstack: tanstackProject(root),
    extraPlugins: [],
    globalCss: await findGlobalCss(root),
    wrapperConfig: findWrapperConfig(root),
  }

  const configFile = findFirst(root, viteConfigFiles)
  if (configFile) {
    try {
      const config = await loadViteConfig(root, configFile)
      info.alias = config.resolve?.alias
      info.extensions = config.resolve?.extensions ?? info.extensions
      info.css = config.css
      for (const plugin of await flattenPlugins(config.plugins)) {
        if (plugin.name && safeTargetPlugins.some((pattern) => pattern.test(plugin.name!))) info.extraPlugins.push(plugin as PluginOption)
      }
    } catch {
      // Fall back to tsconfig paths and conventional styling if target config cannot load standalone.
    }
  }

  const hasTailwindPlugin = info.extraPlugins.some((plugin) => (plugin as { name: string }).name.includes('tailwind'))
  if (hasDep(pkg, '@tailwindcss/vite') && !hasTailwindPlugin) {
    const mod = (await importFromProject(root, '@tailwindcss/vite')) as
      | { default?: () => PluginOption }
      | null
    if (mod?.default) info.extraPlugins.push(mod.default())
  }

  return info
}
