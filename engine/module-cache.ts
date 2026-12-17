import { escape } from './tree'
import { rendererId } from './barrels'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { EnvironmentModuleNode, ViteDevServer } from 'vite'

// A warm preview can still revalidate hundreds of source modules per frame.
// Keep Vite's original module IDs on the server. Inside this document only,
// give known transforms a cache key derived from their actual response ETag.
const sourceScript = /^\/(?!@(?!fs\/))[^?#]+\.[cm]?[jt]sx?(?:\?element-names=[\w$,]+)?$/

// React Refresh imports the current module by its own URL. That self
// reference stays valid with a revision. Preserve other URL readers.
// Vite replaces the transform result on edits, so old decisions can be collected.
const cacheable = new WeakMap<object, boolean>()
function canVersion(result: { code: string }) {
  const known = cacheable.get(result)
  if (known !== undefined) return known
  const code = result.code
  const ok = !code.includes('import.meta.url') ||
    !code.replaceAll('RefreshRuntime.__hmr_import(import.meta.url)', '').includes('import.meta.url')
  cacheable.set(result, ok)
  return ok
}

export const moduleHint = (url: string) => '<link rel="modulepreload" href="' + escape(url) + '">'

export function withWorkspaceImports(server: ViteDevServer, html: string, entries: string[]) {
  if (!html.includes('<head>') || /<script\b[^>]*\btype=["']?importmap/i.test(html)) return html
  const imports: Record<string, string> = {}
  const nodes = new Set<EnvironmentModuleNode>()
  const forwards = new Map<string, string>()
  const graph = server.environments.client.moduleGraph
  for (const url of entries) {
    const node = graph.urlToModuleMap.get(url)
    if (node) nodes.add(node)
  }
  // Explicit providers are imported by the renderer, outside the component
  // graph. Include already loaded named selections without traversing every
  // optional loader or starting a request for an unused provider.
  const renderer = graph.idToModuleMap?.get('\0' + rendererId)
  if (renderer) {
    for (const dep of renderer.importedModules) {
      if (nodes.size >= 1500) break
      if (dep.transformResult && dep.url.includes('?element-names=')) nodes.add(dep)
    }
  }
  for (const node of nodes) {
    // An edit can invalidate a parent without changing its dependencies.
    // Keep walking those edges, but only version current transforms. A large
    // dependency barrel must not evict the rest of the queue in one step.
    if (nodes.size < 1500) {
      for (const dep of node.importedModules) {
        if (dep.url.includes('/node_modules/')) continue
        nodes.add(dep)
        if (nodes.size === 1500) break
      }
    }
    const result = node.transformResult
    if (!result) continue
    const url = node.url
    if (!sourceScript.test(url) || url.includes('/node_modules/') || !result.etag) continue
    // Vite timestamped HMR imports bypass the map because only exact specifiers match.
    if (!canVersion(result)) continue
    // Only Element's static named selections can bypass a forwarding
    // module. Namespace consumers (including the renderer) must see the
    // original export surface: export * never forwards a default export.
    if (url.includes('?element-names=') && !renderer?.importedModules.has(node) &&
        !url.split('=')[1].split(',').includes('default') && node.importedModules.size === 1) {
      const match = /^export \* from "([^"\\]+)";?\s*$/.exec(result.code)
      if (match && [...node.importedModules][0].url === match[1]) forwards.set(url, match[1])
    }
    const versioned = url + (url.includes('?') ? '&' : '?') + 'element-rev=' + encodeURIComponent(result.etag)
    if (entries.includes(url)) {
      // Preload links bypass import maps. Change both URLs together, or
      // leave the entry alone when an HTML plugin rewrote its hint.
      const hint = moduleHint(url)
      if (!html.includes(hint)) continue
      html = html.replaceAll(hint, () => moduleHint(versioned))
    }
    imports[url] = versioned
  }
  // Point both paths at the same cached module. Never redirect through
  // an invalidated transform, timestamped HMR request or unversioned URL.
  for (const [url, target] of forwards) {
    if (imports[target] && !forwards.has(target)) imports[url] = imports[target]
  }
  if (!Object.keys(imports).length) return html
  // The map must precede even the module scripts injected by transformIndexHtml.
  const map = JSON.stringify({ imports }).replaceAll('<', '\\u003c')
  return html.replace('<head>', () => '<head><script type="importmap">' + map + '</script>')
}

export function workspaceRequest(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' || !req.url?.includes('element-rev=')) return
  const match = /^(.+)[?&]element-rev=([^&]+)$/.exec(req.url)
  if (!match || !sourceScript.test(match[1]) || match[1].includes('/node_modules/')) return
  req.url = match[1]
  // A save can race the frame request. Only cache the matching representation.
  // Vite still handles access checks, transforms, invalidation and source maps.
  const original = res.setHeader
  res.setHeader = function (name, value) {
    if (name.toLowerCase() === 'etag' && typeof value === 'string' && encodeURIComponent(value) === match[2]) {
      original.call(this, 'Cache-Control', 'private, max-age=3600, immutable')
    }
    return original.call(this, name, value)
  }
}

// Bound the wait in case an app plugin needs the frame itself to load.
export async function initialWorkspaceGraph(server: ViteDevServer) {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      server.waitForRequestsIdle(),
      new Promise(resolve => { timer = setTimeout(resolve, 2500) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// A newly discovered dependency can replace React and trigger a full Vite
// reload. If optimization is already underway, let that batch publish before
// the frame starts importing. Never start a crawl or wait for future batches.
export function pendingOptimization(server: ViteDevServer) {
  const optimizer = server.environments.client.depsOptimizer
  if (!optimizer) return
  const batches = new Set<Promise<void>>()
  for (const dep of Object.values(optimizer.metadata.discovered)) {
    if (dep.processing) batches.add(dep.processing)
  }
  if (!batches.size) return
  // A plugin may need a browser request to make progress. Fall back to
  // normal Vite loading on timeout or error, preserving its diagnostics.
  let timer: NodeJS.Timeout
  return Promise.race([
    Promise.allSettled(batches),
    new Promise<void>(resolve => { timer = setTimeout(resolve, 1200) }),
  ]).finally(() => clearTimeout(timer))
}
