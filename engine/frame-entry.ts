import { readFile } from 'node:fs/promises'

/**
 * Every field except `prelude` is a JavaScript expression spliced into the module, not a value:
 * pass literals through JSON.stringify.
 */
export interface FrameEntry {
  /** Statements that run before the imports, e.g. reading the frame's input. */
  prelude?: string
  /** Import specifiers of the project's global stylesheets. */
  css: string[]
  /** element.config: its import specifier and the file name shown when it fails to load. */
  wrapper: { specifier: string; fileName: string } | null
  /** The component's import specifier and the file name shown when it fails to load. */
  component: string
  fileName: string
  /** The state rendered when there is neither a parent frame nor a session API. */
  initial: string
  apiUrl: string
  /**
   * Framework code, as source rather than an expression, that defines `previewFramework(config, previewLoaders)`:
   * hooks mountPreview uses to adapt exports and wrap the component (engine/tanstack.ts).
   */
  framework?: string
}

/**
 * The frame's module: Element's renderer followed by code that loads the project's CSS, element.config
 * and the component, then calls `mountPreview`. The renderer is inlined rather than imported so the
 * target compiles it and the component and renderer share one React.
 */
export async function frameEntrySource(entry: FrameEntry) {
  const runtime = await readFile(new URL('./render.js', import.meta.url), 'utf8')
  // Dynamic imports keep a failing stylesheet, config or component inside Element's error panel.
  return [
    runtime,
    entry.prelude ?? '',
    `let componentExports = {}, config = {}, loadError = null, where = 'load', failed = ${entry.fileName}`,
    'try {',
    ...entry.css.map((specifier) => `  await import(${specifier})`),
    ...(entry.wrapper
      ? [
          `  where = 'config'; failed = ${entry.wrapper.fileName}`,
          `  config = (await import(${entry.wrapper.specifier})).default ?? {}`,
          `  where = 'load'; failed = ${entry.fileName}`,
        ]
      : []),
    `  componentExports = await import(${entry.component})`,
    '} catch (error) {',
    '  loadError = error',
    '}',
    entry.framework ?? '',
    `const framework = ${entry.framework ? 'previewFramework(config, previewLoaders)' : 'undefined'}`,
    `mountPreview(componentExports, config?.wrapper, ${entry.initial}, ${entry.apiUrl}, { loadError, where, file: failed, framework })`,
  ].join('\n')
}
