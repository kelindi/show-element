import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { hasDep, readPackageJson } from './project'

const packages = ['react', 'react-dom'] as const
type ReactPackage = (typeof packages)[number]

// Resolving from Element's own package.json finds the copy Element depends on, wherever npm placed it.
const packageAnchor = fileURLToPath(new URL('../package.json', import.meta.url))

function installedVersion(from: string, name: ReactPackage): string | null {
  try {
    const manifest = createRequire(from).resolve(name + '/package.json')
    return (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version ?? null
  } catch {
    return null
  }
}

export interface ReactSource {
  /** The project's react/react-dom versions, or null when the project cannot resolve that package. */
  project: Record<ReactPackage, string | null>
  /** Packages served from Element's own dependencies because the project has none. */
  fallback: ReactPackage[]
}

/** The project's react/react-dom versions (null when it cannot resolve one). Throws for React older than 18. */
export function projectReact(root: string): ReactSource['project'] {
  const from = join(root, 'package.json')
  const project = { react: installedVersion(from, 'react'), 'react-dom': installedVersion(from, 'react-dom') }
  if (project.react && Number(project.react.split('.')[0]) < 18) {
    throw new Error(
      'Element needs React 18 or newer; this project has react@' + project.react + '. Upgrade react and react-dom to preview its components.',
    )
  }
  return project
}

/**
 * Element renders with the project's react and react-dom whenever the project can resolve them, so the
 * component, its libraries and Element's renderer share one React. Element's own copy is only used for a
 * package the project does not have at all.
 */
export function reactSource(root: string): ReactSource {
  const project = projectReact(root)
  const fallback = packages.filter((name) => project[name] === null)
  if (fallback.length === 1) {
    const bundled = installedVersion(packageAnchor, fallback[0])
    const other = fallback[0] === 'react' ? 'react-dom' : 'react'
    if (bundled !== project[other]) {
      console.warn(
        'element: this project has ' + other + '@' + project[other] + ' but no ' + fallback[0] + '. React needs matching versions; install ' +
          fallback[0] + '@' + project[other] + ' in the project.',
      )
    }
  }
  if (fallback.length && declares(root, fallback)) {
    console.warn(
      "element: this project's package.json lists " + fallback.join(' and ') + " but its dependencies aren't installed. " +
        'Run your install (npm install, pnpm install…) first; until then Element uses its own React and other imports can fail.',
    )
  }
  return { project, fallback }
}

/** Whether the project's package.json asks for any of these packages, so their absence means no install yet. */
function declares(root: string, names: ReactPackage[]): boolean {
  const pkg = readPackageJson(root)
  return names.some((name) => hasDep(pkg, name) || Boolean(pkg?.peerDependencies?.[name]))
}

/** Resolves bare react/react-dom imports from Element's own dependencies, for projects that have none. */
export function reactFallbackPlugin(fallback: ReactPackage[]): Plugin | null {
  if (!fallback.length) return null
  const pattern = new RegExp('^(?:' + fallback.join('|') + ')(?:/|$)')
  return {
    name: 'show-element:react-fallback',
    enforce: 'pre',
    config() {
      // Scanning these imports lets Vite pre-bundle the fallback copy before the first page load.
      return { optimizeDeps: { entries: [fileURLToPath(new URL('./react-deps.js', import.meta.url))] } }
    },
    configResolved(config) {
      // @vitejs/plugin-react dedupes react to the project root and pre-bundles it from there, where
      // these packages do not exist. Drop them from both lists; this plugin resolves them instead.
      const lists = [config.resolve.dedupe, config.optimizeDeps.include]
      for (const env of Object.values(config.environments)) lists.push(env.resolve.dedupe, env.optimizeDeps.include)
      for (const list of lists) {
        if (!list) continue
        for (let i = list.length - 1; i >= 0; i--) if (pattern.test(list[i])) list.splice(i, 1)
      }
    },
    resolveId(id, _importer, options) {
      if (!pattern.test(id)) return
      return this.resolve(id, packageAnchor, { ...options, skipSelf: true })
    },
  }
}
