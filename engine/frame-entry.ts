import { readFile } from 'node:fs/promises'
import { hasDep, readPackageJson, resolveFromProject, toPosix } from './project'

/**
 * Every field except `prelude`, `framework` and `root` is a JavaScript expression spliced into the module:
 * pass literals through JSON.stringify.
 */
export interface FrameEntry {
  /** Statements that run before the imports, e.g. reading the frame's input. */
  prelude?: string
  localProviders?: { promises?: string[]; name: string; specifier: string; binding: string; props?: Record<string, unknown> }[]
  trpcContext?: string
  authContext?: string
  mocks?: boolean
  /** Import specifiers of the project's global stylesheets. */
  css: string[]
  /** element.config: its import specifier, and its project path, shown when it fails to load. */
  wrapper: { specifier: string; path: string } | null
  /** The component's import specifier, and its project path, which its error panels show. */
  component: string
  cycleRecovery?: boolean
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
  const packages = [
    '@apollo/client', '@apollo/client/react',
    'react-router', 'react-router-dom', 'next-auth/react', '@tanstack/react-query', 'platejs/react', '@platejs/link/react', '@platejs/markdown', 'sonner', '@dnd-kit/core', '@xyflow/react', '@chakra-ui/react', 'react-hook-form', 'cmdk',
    'framer-motion', 'motion/react', 'radix-ui', '@radix-ui/react-dialog', '@radix-ui/react-dropdown-menu', '@radix-ui/react-toast', '@radix-ui/react-popover',
    '@radix-ui/react-tabs', '@radix-ui/react-tooltip', '@radix-ui/react-select',
  ].filter(specifier => {
    try {
      resolveFromProject(root, specifier)
      return true
    } catch {
      return false
    }
  })
  // Only offer Clerk auth when both the SDK and its context export resolve.
  if (hasDep(readPackageJson(root), '@clerk/react')) {
    try {
      resolveFromProject(root, '@clerk/react')
      resolveFromProject(root, '@clerk/shared/react')
      packages.push('@clerk/react', '@clerk/shared/react')
    } catch { /* An incompatible SDK must not block unrelated previews. */ }
  }
  // npm can hoist react-router beside react-router-dom. Importing both makes
  // attached Vite optimize an extra entry and can reload an already open app.
  if (packages.includes('react-router') && packages.includes('react-router-dom')) {
    const pkg = readPackageJson(root)
    const declared = (name: string) => hasDep(pkg, name) || Boolean(pkg?.peerDependencies?.[name])
    const router = declared('react-router')
    const dom = declared('react-router-dom')
    if (router !== dom) return packages.filter(id => id !== (dom ? 'react-router' : 'react-router-dom'))
  }
  return packages
}

function providerLoaders(packages: string[], { trpcContext, localProviders }: FrameEntry) {
  const loaders = packages.filter(pkg => !pkg.startsWith('@radix-ui/') && pkg !== 'radix-ui').map(specifier => {
    const id = JSON.stringify(specifier)
    return `${id}: () => import(${id})`
  })
  for (const kind of ['Dialog', 'Toast', 'Popover', 'DropdownMenu', 'Tabs', 'Tooltip', 'Select']) {
    const pkg = '@radix-ui/react-' + (kind === 'DropdownMenu' ? 'dropdown-menu' : kind.toLowerCase())
    if (packages.includes(pkg)) loaders.push(`radix${kind}: () => import(${JSON.stringify(pkg)})`)
    else if (packages.includes('radix-ui')) loaders.push(`radix${kind}: async () => (await import('radix-ui')).${kind}`)
  }
  if (trpcContext) {
    loaders.push(`trpc: () => Promise.all([import(${JSON.stringify(trpcContext)}), import('@trpc/client'), import('@tanstack/react-query')])`)
  }
  for (const { name, binding, specifier, props, promises } of localProviders ?? []) {
    if (name === 'autoIntl' || name.startsWith('intl:')) {
      const provider = binding === 'next-intl' ? 'NextIntlClientProvider' : 'IntlProvider'
      loaders.push(`${JSON.stringify(name)}: async () => {
        const [library, catalog] = await Promise.all([import(${JSON.stringify(binding)}), import(${specifier})])
        if (!library.${provider}) throw new Error('Missing ${provider} in ${binding}.')
        return { Provider: library.${provider}, messages: catalog.default, selection: ${JSON.stringify(props)} }
      }`)
      continue
    }
    if (name === 'redux') {
      loaders.push(`redux: async () => {
        const [library, module] = await Promise.all([import('react-redux'), import(${specifier})])
        return { Provider: library.Provider, source: module[${JSON.stringify(binding)}] }
      }`)
      continue
    }
    if (name === 'jotai' || name.startsWith('jotai:')) {
      loaders.push(`${JSON.stringify(name)}: async () => {
        const [library, atoms] = await Promise.all([import('jotai'), import(${specifier})])
        return { ...library, atoms }
      }`)
      continue
    }
    const component = `(await import(${specifier}))[${JSON.stringify(binding)}]`
    const fixture = props ? `JSON.parse(${JSON.stringify(JSON.stringify(props))})` : 'null'
    // Create one stable promise per provider load. React.use must see
    // the same identity when the suspended subtree retries.
    const values = promises?.length
      ? `{ ...Object.fromEntries(${JSON.stringify(promises)}.map(key => [key, Promise.resolve(undefined)])), ...${fixture} }`
      : fixture
    loaders.push(`${JSON.stringify(name)}: async () => ({ component: ${component}, props: ${values} })`)
  }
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
  const mockRequests = entry.mocks
    ? await readFile(new URL('./mock-requests.js', import.meta.url), 'utf8')
    : ''
  // Dynamic imports keep a failing stylesheet, config or component inside Element's error panel.
  return [
    runtime,
    mockRequests,
    entry.prelude ?? '',
    'let mockAuth',
    // NextAuth reads process.env while importing, including on attached Vite servers. Only fill
    // a missing browser global inside the preview frame. Never copy the host's environment.
    packages.includes('next-auth/react') ? "globalThis.process ??= { env: { NODE_ENV: 'development' } }" : '',
    `let componentExports = {}, config = {}, loadError = null, where = 'load', failed = ${entry.path}`,
    'try {',
    mockRequests ? `  mockAuth = await installMockRequests(${entry.initial}, ${entry.apiUrl})` : '',
    ...entry.css.map((specifier) => `  await import(${specifier})`),
    ...(entry.wrapper
      ? [
          `  where = 'config'; failed = ${entry.wrapper.path}`,
          `  config = (await import(${entry.wrapper.specifier})).default ?? {}`,
          `  where = 'load'; failed = ${entry.path}`,
        ]
      : []),
    ...(entry.authContext ? [
      `  where = 'config'; failed = ${JSON.stringify(entry.authContext)}`,
      `  const { AuthContext } = await import(${JSON.stringify(entry.authContext)})`,
      "  if (!AuthContext?.Provider) throw new Error(failed + ' must export a React AuthContext.')",
      '  config = { ...config, auth: { ...config.auth, context: AuthContext } }',
      `  where = 'load'; failed = ${entry.path}`,
    ] : []),
    ...(entry.cycleRecovery ? [
      '  if (input.cycleEntry) await import(/* @vite-ignore */ new URL(input.cycleEntry, location.href).href)',
      '  try {',
      `    componentExports = await import(${entry.component})`,
      '  } catch (failure) {',
      '    const url = new URL(location.href)',
      '    if (!input.embedded && !input.cycleEntry && failure instanceof ReferenceError && /before initialization/.test(failure.message) && !url.searchParams.has("cycle-retry")) {',
      '      url.searchParams.set("show-element-cycle", "1")',
      '      const retry = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => null)',
      '      if (retry?.status === 204) {',
      '        url.searchParams.delete("show-element-cycle")',
      '        url.searchParams.set("cycle-retry", "1")',
      '        location.replace(url.href)',
      '        await new Promise(resolve => setTimeout(resolve, 2000))',
      '      }',
      '    }',
      '    throw failure',
      '  }',
    ] : [`  componentExports = await import(${entry.component})`]),
    '} catch (error) {',
    '  loadError = error',
    '}',
    entry.framework ?? '',
    `const framework = ${entry.framework ? 'previewFramework(config, previewLoaders)' : 'undefined'}`,
    `const providers = ${providerLoaders(packages, entry)}`,
    `mountPreview(componentExports, config?.wrapper, ${entry.initial}, ${entry.apiUrl}, { ${entry.cycleRecovery ? 'directoryDefaults: input.directoryDefaults,' : ''} loadError, where, path: failed, root: ${JSON.stringify(toPosix(entry.root))}, framework, providers, mockAuth, auth: config?.auth })`,
  ].join('\n')
}
