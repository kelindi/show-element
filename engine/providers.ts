import { discoverProviders } from './provider-discovery'
import { discoverRedux } from './redux'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { hasDep, readPackageJson, resolveFromProject } from './project'
import { readVariants } from './variants'

export type ProjectProvider = { promises?: string[]; name: string; binding: string; props?: Record<string, unknown> } &
  ({ file: string } | { package: string })

const providerName = /^[A-Z][\w$]*Provider$/
const source = /\.[jt]sx?$/
const excluded = /\.(?:d|test|spec|stories|config)\.[jt]sx?$/

// Discover a single conventional message directory. A dependency alone never
// mounts a provider. The browser imports the catalog on a missing-context error.
async function discoverIntl(root: string): Promise<ProjectProvider | undefined> {
  const pkg = readPackageJson(root)
  const libraries = ['next-intl', 'use-intl'].filter(id => hasDep(pkg, id))
  if (libraries.length !== 1) return
  const binding = libraries[0]
  try { resolveFromProject(root, binding) } catch { return }
  for (const dir of ['messages', 'src/messages']) {
    const folder = join(root, dir)
    if (await realpath(folder).catch(() => null) !== folder) continue
    const files = await readdir(folder, {withFileTypes: true}).catch(() => [])
    const locales = files.filter(entry => {
      if (!entry.isFile() || !/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*[.]json$/.test(entry.name)) return false
      try { Intl.getCanonicalLocales(entry.name.slice(0, -5)); return true } catch { return false }
    }).map(entry => entry.name.slice(0, -5)).sort()
    if (!locales.length) continue
    const english = locales.indexOf('en')
    if (english > 0) locales.unshift(...locales.splice(english, 1))
    const locale = locales[0]
    return { name: 'autoIntl', binding, file: join(folder, locale + '.json'), props: { locale, locales } }
  }
}

/** Don't evaluate app code in Node.
 * A provider can be selected by the name in a hook's diagnostic even when
 * the project's public export has a different name. */
export async function projectProviders(root: string, inputs: string[] = []) {
  const providers = new Map<string, ProjectProvider>()
  const explicit = new Map<string, ProjectProvider>()
  const duplicates = new Set<string>()
  const fixtures = new Map<string, Record<string, unknown>>()
  for (const input of inputs) {
    const fixture = /^([A-Z][\w$]*Provider)=(\{[\s\S]*)$/.exec(input)
    if (fixture) {
      const name = fixture[1]
      let props: Record<string, unknown>
      try { props = JSON.parse(fixture[2]) }
      catch { throw new Error('Invalid --providers JSON for ' + name) }
      if (['__proto__', 'key', 'ref', 'children'].some(key => Object.hasOwn(props, key))) {
        throw new Error('Reserved React or prototype prop in --providers for ' + name)
      }
      fixtures.set(name, props)
      continue
    }
    const pkg = /^([A-Z][\w$]*Provider|(?:component|context):[A-Z][\w$]*)=npm:((?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)#([\w$]+)$/.exec(input)
    if (pkg) {
      explicit.set(pkg[1], { name: pkg[1], package: pkg[2], binding: pkg[3] })
      continue
    }
    const alias = /^(redux|[A-Z][\w$]*Provider|(?:component|context):[A-Z][\w$]*)=(.+)#([\w$]+)$/.exec(input)
    const atoms = /^(jotai(?::[a-zA-Z][\w$]*)?)=(.+)$/.exec(input)
    const intl = /^(next-intl|use-intl|react-intl):([^=]+)=(.+)$/.exec(input)
    const file = await realpath(resolve(root, intl?.[3] ?? atoms?.[2] ?? alias?.[2] ?? input)).catch(() => null)
    if (!file || !file.startsWith(root + sep)) throw new Error('--providers expects an existing file or directory inside the project: ' + input)
    const info = await stat(file)
    if (intl) {
      const name = 'intl:' + intl[2]
      if (!info.isFile() || !file.endsWith('.json')) throw new Error('Use a JSON message catalog for ' + intl[2])
      try { Intl.getCanonicalLocales(intl[2]) }
      catch { throw new Error('Invalid preview locale ' + intl[2]) }
      if (explicit.has(name)) throw new Error('Duplicate preview locale ' + intl[2])
      if ([...explicit.values()].some(p => p.name.startsWith('intl:') && p.binding !== intl[1])) {
        throw new Error('Use one translation library per preview')
      }
      explicit.set(name, { name, file, binding: intl[1] })
      continue
    }
    if (atoms) {
      if (!info.isFile() || !source.test(file)) throw new Error('--providers jotai expects a JS or TS module')
      if (explicit.has(atoms[1])) throw new Error('Duplicate --providers atom module ' + atoms[1])
      explicit.set(atoms[1], { name: atoms[1], file, binding: '*' })
      continue
    }
    if (alias) {
      if (alias[1] === 'redux' && explicit.has('redux')) throw new Error('Choose one --providers redux store per preview')
      if (!info.isFile() || !source.test(file)) throw new Error('--providers expects a JS or TS module: ' + input)
      explicit.set(alias[1], { name: alias[1], file, binding: alias[3] })
      continue
    }
    const paths = info.isDirectory()
      ? (await readdir(file, {withFileTypes: true})).filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => join(file, entry.name))
      : info.isFile() ? [file] : []
    let found = false
    for (const path of paths) {
      if (!source.test(path) || excluded.test(path)) continue
      for (const { id } of await readVariants(path)) {
        if (!providerName.test(id)) continue
        found = true
        const previous = providers.get(id)
        if (previous && 'file' in previous && previous.file !== path) duplicates.add(id)
        providers.set(id, { name: id, file: path, binding: id })
      }
    }
    if (!found) throw new Error('No named *Provider exports in ' + relative(root, file) + '. Use --providers NameProvider=file.tsx#default for a default export.')
  }
  if (![...providers.keys(), ...explicit.keys()].some(name => name.startsWith('intl:') || name === 'NextIntlClientProvider' || name === 'IntlProvider')) {
    const catalog = await discoverIntl(root)
    if (catalog) providers.set(catalog.name, catalog)
  }
  for (const name of duplicates) {
    if (!explicit.has(name)) throw new Error('Multiple exports named ' + name + '. Select one with --providers ' + name + '=file.tsx#' + name)
  }
  for (const [name, entry] of explicit) providers.set(name, entry)
  for (const candidate of await discoverProviders(root).catch(() => [])) {
    if (!providers.has(candidate.name)) providers.set(candidate.name, candidate)
  }
  for (const [name, props] of fixtures) {
    const provider = providers.get(name)
    if (!provider) throw new Error('No --providers module configured for ' + name)
    provider.props = props
  }
  if (!providers.has('redux') && !providers.has('ReduxProvider')) {
    const store = await discoverRedux(root)
    if (store) providers.set('redux', store)
  }
  return [...providers.values()]
}
