import { readFile } from 'node:fs/promises'
import { resolveFromProject, toPosix } from './project'

/**
 * Every field except `prelude`, `framework` and `root` is a JavaScript expression spliced into the module:
 * pass literals through JSON.stringify.
 */
export interface FrameEntry {
  /** Statements that run before the imports, e.g. reading the frame's input. */
  prelude?: string
  /** Import specifiers of the project's global stylesheets. */
  css: string[]
  /** element.config: its import specifier, and its project path, shown when it fails to load. */
  wrapper: { specifier: string; path: string } | null
  /** The component's import specifier, and its project path, which its error panels show. */
  component: string
  path: string
  /** The project's absolute directory, used for optional package resolution and relative paths in errors. */
  root: string
  /** The state rendered when there is neither a parent frame nor a session API. */
  initial: string
  apiUrl: string
  /**
   * Framework code, as source rather than an expression, that defines `previewFramework(config, previewLoaders)`:
   * hooks mountPreview uses to adapt exports and wrap the component (engine/tanstack.ts).
   */
  framework?: string
}

// Vite resolves even lazy imports during transformation. Emit only packages installed by the app,
// using the same bare specifiers as its hooks so both receive the same React contexts.
export function providerPackages(root: string) {
  return ['next-auth/react', '@tanstack/react-query'].filter(specifier => {
    try {
      resolveFromProject(root, specifier)
      return true
    } catch {
      return false
    }
  })
}

function providerLoaders(packages: string[]) {
  const loaders = packages.map(specifier => {
    const id = JSON.stringify(specifier)
    return `${id}: () => import(${id})`
  })
  return '{' + loaders.join(', ') + '}'
}

/**
 * The frame's module: Element's renderer followed by code that loads the project's CSS, element.config
 * and the component, then calls `mountPreview`. The renderer is inlined rather than imported so the
 * target compiles it and the component and renderer share one React.
 */
export async function frameEntrySource(entry: FrameEntry) {
  const runtime = await readFile(new URL('./render.js', import.meta.url), 'utf8')
  const packages = providerPackages(entry.root)
  // Dynamic imports keep a failing stylesheet, config or component inside Element's error panel.
  return [
    runtime,
    entry.prelude ?? '',
    // NextAuth reads process.env while importing, including on attached Vite servers. Only fill
    // a missing browser global inside the preview frame. Never copy the host's environment.
    packages.includes('next-auth/react') ? "globalThis.process ??= { env: { NODE_ENV: 'development' } }" : '',
    `let componentExports = {}, config = {}, loadError = null, where = 'load', failed = ${entry.path}`,
    'try {',
    ...entry.css.map((specifier) => `  await import(${specifier})`),
    ...(entry.wrapper
      ? [
          `  where = 'config'; failed = ${entry.wrapper.path}`,
          `  config = (await import(${entry.wrapper.specifier})).default ?? {}`,
          `  where = 'load'; failed = ${entry.path}`,
        ]
      : []),
    `  componentExports = await import(${entry.component})`,
    '} catch (error) {',
    '  loadError = error',
    '}',
    entry.framework ?? '',
    `const framework = ${entry.framework ? 'previewFramework(config, previewLoaders)' : 'undefined'}`,
    `const providers = ${providerLoaders(packages)}`,
    `mountPreview(componentExports, config?.wrapper, ${entry.initial}, ${entry.apiUrl}, { loadError, where, path: failed, root: ${JSON.stringify(toPosix(entry.root))}, framework, providers })`,
  ].join('\n')
}
