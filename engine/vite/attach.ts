import { readFile, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { framePage, shellPage } from '../shell'
import { onExitSignals } from '../exit'
import { frameEntrySource } from '../frame-entry'
import { findFirst, findGlobalCss, findWrapperConfig, loadViteConfig, toPosix, viteConfigFiles } from '../project'
import { extractPropsFromFile } from '../props'
import type { FileStage } from '../stage'
import { startSession, type CompareOptions } from '../session'
import { tanstackFrameSource, tanstackProject } from '../tanstack'
import { escape } from '../tree'
import { proxiedFramePage, startPageProxy } from './proxy'
import { temporaryEntry } from './temporary-entry'

export async function isViteProject(dir: string) {
  if (findFirst(dir, viteConfigFiles)) return true
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const scripts = Object.values(pkg.scripts ?? {})
  return Boolean(pkg.devDependencies?.vite || pkg.dependencies?.vite || scripts.some((script) => typeof script === 'string' && /(?:^|\s)vite(?:\s|$)/.test(script)))
}

/** The port the project's dev script passes Vite (`vite dev --port 3000`, as TanStack scaffolds do). */
async function devScriptPort(project: string) {
  try {
    const pkg = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'))
    const port = String(pkg.scripts?.dev ?? '').match(/(?:^|\s)--port[=\s]+(\d+)\b/)?.[1]
    return port ? Number(port) : undefined
  } catch {
    return undefined
  }
}

function candidateBases(explicit: string | undefined, config: Awaited<ReturnType<typeof loadViteConfig>>, port?: number, scriptPort?: number) {
  const base = new URL(config.base || '/', 'http://localhost').pathname.replace(/\/?$/, '/')
  if (explicit) {
    const url = new URL(explicit)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('--server expects an HTTP(S) development server URL, optionally with its base path.')
    }
    url.pathname = url.pathname === '/' ? base : url.pathname.replace(/\/?$/, '/')
    return [url]
  }
  const start = port ?? config.server?.port ?? 5173
  const end = port ?? Math.min(start + 9, 65535)
  const ports = new Set<number>()
  if (port === undefined && scriptPort !== undefined) ports.add(scriptPort)
  for (let candidate = start; candidate <= end; candidate++) ports.add(candidate)
  const protocol = config.server?.https ? 'https:' : 'http:'
  const urls: URL[] = []
  const configuredHost = config.server?.host
  const hosts = new Set(['localhost', '127.0.0.1'])
  if (typeof configuredHost === 'string' && !['0.0.0.0', '::'].includes(configuredHost)) hosts.add(configuredHost)
  for (const port of ports) {
    for (const host of hosts) {
      const hostname = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
      urls.push(new URL(protocol + '//' + hostname + ':' + port + base))
    }
  }
  return urls
}

/**
 * Finds the dev server serving Element's entry. `direct` when it serves the entry's HTML pages; `proxied` when
 * it only serves the modules because a framework's server renderer answers HTML requests (TanStack Start).
 */
async function locatePreview(bases: URL[], name: string, id: string): Promise<{ url: string; base: URL; proxied: boolean }> {
  const controller = new AbortController()
  const signal = controller.signal
  // A timer rather than AbortSignal.any, which needs Node 20.3.
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    return await Promise.any(
      bases.map(async (base) => {
        const url = new URL(name + '/index.html', base)
        const res = await fetch(url, { signal, redirect: 'error' })
        if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
          const html = await res.text()
          const hasClient = /<script\b[^>]*src=["'][^"']*\/@vite\/client(?:\?[^"']*)?["']/.test(html)
          if (hasClient && html.includes('<!-- show-element:' + id + ' -->')) return { url: url.href, base, proxied: false }
        } else {
          await res.body?.cancel()
        }
        // The entry names this session's API, so only this project's server can return it. `?raw` keeps the
        // entry module itself untransformed until the browser asks: transformed before Vite's watcher reports
        // the new file, it would get an HMR timestamp and React Refresh would import a second copy.
        const entry = await fetch(new URL(name + '/entry.jsx?raw', base), { signal, redirect: 'error' })
        if (entry.ok && (await entry.text()).includes(id)) return { url: url.href, base, proxied: true }
        throw new Error('Different application')
      }),
    )
  } catch {
    throw new Error('Could not find a running Vite server serving this project. Start its dev command and pass --server with the printed URL.')
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}

function importPath(dir: string, file: string) {
  const path = toPosix(relative(dir, file))
  return JSON.stringify(path.startsWith('../') ? path : './' + path)
}

export async function attachVite(
  project: string, file: string, serverUrl: string | undefined, exportName: string | undefined, props: Record<string, unknown>,
  { stage, defaultLayout }: FileStage, options: { port?: number; comparison?: CompareOptions } = {},
) {
  const config = await loadViteConfig(project)
  const root = await realpath(resolve(project, config.root ?? '.'))
  const bases = candidateBases(serverUrl, config, options.port, await devScriptPort(project))
  const styles = await findGlobalCss(root)
  const propSchemas = await extractPropsFromFile(file)
  const wrapperFile = findWrapperConfig(project)
  const wrapper = wrapperFile ? join(project, wrapperFile) : null
  const tanstack = tanstackProject(project)
  const session = await startSession(relative(project, file), exportName, props, stage, options.comparison)
  try {
    const entry = temporaryEntry(root, session.id)
    const removeExitSignals = onExitSignals(() => process.exit(0))
    try {
      const source = await frameEntrySource({
        css: styles.map((css) => importPath(entry.dir, resolve(root, css))),
        wrapper: wrapper ? { specifier: importPath(entry.dir, wrapper), path: JSON.stringify(toPosix(relative(project, wrapper))) } : null,
        component: importPath(entry.dir, file),
        path: JSON.stringify(toPosix(relative(project, file))),
        root: JSON.stringify(toPosix(project)),
        initial: 'null',
        apiUrl: JSON.stringify(session.apiUrl),
        framework: tanstack ? await tanstackFrameSource(tanstack, (path) => importPath(entry.dir, path)) : undefined,
      })
      entry.write('entry.jsx', source)
      const title = escape(basename(file))
      const shell = await shellPage({
        file: basename(file),
        path: toPosix(relative(project, file)),
        stage,
        defaultLayout,
        apiUrl: session.apiUrl,
        frame: './component.html?show-element-frame=1',
        propSchemas,
        compare: Boolean(options.comparison),
      })
      entry.write('index.html', shell)
      entry.write('component.html', framePage(title, '', '<script type="module" src="./entry.jsx"></script>'))
      const found = await locatePreview(bases, entry.name, session.id)
      let previewUrl = found.url
      if (found.proxied) {
        const path = found.base.pathname + entry.name + '/'
        const proxy = await startPageProxy(found.base, new Map([
          [path + 'index.html', '<!doctype html>' + shell],
          [path + 'component.html', proxiedFramePage(found.base.pathname, title)],
        ]))
        process.once('exit', proxy.close)
        previewUrl = proxy.origin + path + 'index.html'
      }
      session.attach(previewUrl)
      console.log('Preview  ' + previewUrl + '\nAPI      ' + session.apiUrl)
      return { previewUrl, session }
    } catch (error) {
      entry.close()
      removeExitSignals()
      throw error
    }
  } catch (error) {
    session.close()
    throw error
  }
}
