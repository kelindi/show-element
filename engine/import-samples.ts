import { resolve } from 'node:path'
import type { Plugin } from 'vite'

type Bindings = Record<string, unknown>
export type ImportSamples = Map<string, Map<string, Bindings>>

function marker(value: unknown) {
  if (value && typeof value === 'object' && Object.keys(value).length === 1 && '$showElement' in value) {
    const spec = value.$showElement
    if (spec && typeof spec === 'object' && Object.keys(spec).length === 1) return spec
  }
}

// Ordinary JSON stays literal. Only an explicit object marker interprets
// its properties as samples, and computed keys keep "__proto__" as data.
function expression(value: unknown): string {
  const spec = marker(value)
  if (spec && 'object' in spec && spec.object && typeof spec.object === 'object' && !Array.isArray(spec.object)) {
    return '{' + Object.entries(spec.object).map(([key, child]) =>
      '[' + JSON.stringify(key) + ']:' + expression(child)).join(',') + '}'
  }
  if (spec && 'returns' in spec) {
    const result = expression(spec.returns)
    // Changing hook callbacks can retrigger an effect on every render.
    const nested = marker(spec.returns)
    if (nested && 'object' in nested) return '((value) => () => value)(' + result + ')'
    return '() => (' + result + ')'
  }
  if (spec && 'resolves' in spec) return 'async () => (' + expression(spec.resolves) + ')'
  return 'JSON.parse(' + JSON.stringify(JSON.stringify(value)) + ')'
}

export function importSamplesPlugin(root: string, samples: ImportSamples): Plugin {
  const sources = new Map<string, string>()
  const replacements = new Map<string, Map<string, string>>()
  for (const [file, modules] of samples) {
    const ids = new Map<string, string>()
    replacements.set(resolve(root, file), ids)
    for (const [specifier, bindings] of modules) {
      const id = '\0show-element:sample-import/' + sources.size
      ids.set(specifier, id)
      // Apps often construct their router at module scope, before any preview
      // wrapper runs. Keep their route definitions and the package's other exports.
      const router = marker(bindings.createBrowserRouter)
      if (router && 'memoryRouter' in router) {
        if (!['react-router', 'react-router-dom'].includes(specifier) || Object.keys(bindings).length !== 1) {
          throw new Error('Use memoryRouter only as the sole createBrowserRouter replacement for react-router or react-router-dom.')
        }
        const location = router.memoryRouter
        if (typeof location !== 'string' || !location.startsWith('/') || /^\/[/\\]|[\u0000-\u001f\\]/.test(location)) {
          throw new Error('memoryRouter expects a local path starting with a single /, such as /notes/7.')
        }
        const pkg = JSON.stringify(specifier)
        sources.set(id, `
          export * from ${pkg}
          import { createMemoryRouter } from ${pkg}
          export function createBrowserRouter(routes, options) {
            return createMemoryRouter(routes, { ...options, initialEntries: [${JSON.stringify(location)}] })
          }
        `)
        continue
      }
      sources.set(id, Object.entries(bindings).map(([name, value], index) =>
        'const v' + index + ' = ' + expression(value) + '; export { v' + index + ' as ' + JSON.stringify(name) + ' };'
      ).join('\n'))
    }
  }
  return {
    name: 'show-element:sample-imports',
    enforce: 'pre',
    // Match what the caller wrote before Vite expands a configured alias.
    resolveId: {
      order: 'pre',
      handler(source, importer) {
        if (importer) return replacements.get(importer.split('?')[0])?.get(source)
      },
    },
    load(id) { return sources.get(id) },
  }
}
