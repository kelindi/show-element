import test from 'node:test'
import assert from 'node:assert/strict'
import { link, rename, stat, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, linkDeps, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const { findGlobalCss, findWrapperConfig, inspectProject } = await tsImport('../engine/project.ts', import.meta.url)
const { createPropReader, extractPropsFromSource, extractPropsFromFile } = await tsImport('../engine/props.ts', import.meta.url)
const { defaultLayout } = await tsImport('../engine/stage.ts', import.meta.url)
const { createTreeIndex, treeVersion } = await tsImport('../engine/tree.ts', import.meta.url)
const newPage = browserPages()

test('the project index tracks edits, additions and removals across concurrent sidebar reads', async t => {
  const component = name => 'export function ' + name + '() { return null }'
  const root = await makeTempDir(t, 'element-index-')
  const { snapshot, invalidate } = createTreeIndex(root)
  const card = join(root, 'Card.tsx')
  await writeFiles(root, { 'Card.tsx': component('Card') })
  const first = await snapshot(root)
  assert.equal(first.version, treeVersion(first.html))
  assert.equal(await snapshot(root), first)
  await writeFiles(root, { 'Card.tsx': component('Card') + '// unchanged exports' })
  invalidate('change', card)
  assert.equal(await snapshot(root), first)
  await writeFiles(root, { 'Card.tsx': component('Card') + component('Detail') })
  invalidate('change', card)
  for (const {html} of await Promise.all([snapshot(root), snapshot(root)])) assert.match(html, /export=Detail/)
  await writeFiles(root, { 'Other.tsx': component('Other') })
  invalidate('add', join(root, 'Other.tsx'))
  const changed = await snapshot(root)
  assert.match(changed.html, /Other.tsx/)
  assert.notEqual(changed.version, first.version)
  assert.equal(changed.version, treeVersion(changed.html))
  await writeFiles(root, { 'Card.tsx': 'export const id = 1' })
  invalidate('change', card)
  assert.doesNotMatch((await snapshot(root)).html, /Card.tsx/)
})

test('move lookups share the project tree, reject stale matches and follow atomic replacements', async t => {
  const root = await makeTempDir(t,'element-move-lookup-')
  const card = join(root,'Card.tsx')
  const other = join(root,'Other.tsx')
  const temp = join(root,'replace.tmp')
  const {snapshot, fileId, locate, invalidate} = createTreeIndex(root)
  const id = async path => fileId(await stat(path,{bigint:true}))
  const source = 'export function Card(){return <p>Card</p>}'
  await writeFiles(root,{'Card.tsx':source,'Other.tsx':source})
  await snapshot(root)
  const first = await id(card)
  const second = await id(other)
  assert.ok(first && second && first !== second)
  assert.deepEqual(await Promise.all([locate(first),locate(second)]),['Card.tsx','Other.tsx'])
  await writeFiles(root,{'replace.tmp':source})
  await rename(temp,card)
  assert.equal(await locate(first),undefined)
  invalidate('change',card)
  const replacement = await id(card)
  assert.equal(await locate(replacement),'Card.tsx')
  await link(card,temp)
  assert.equal(await id(card),undefined)
  assert.equal(await locate(replacement),undefined)
  await unlink(temp)
  await unlink(other)
  await symlink(card,other)
  assert.equal(await locate(second),undefined)
  assert.equal(await locate(replacement),'Card.tsx')
})

test('overlapping trees reconcile renames, empty folders, fast replacements and symlinks', async t => {
  const root = await makeTempDir(t, 'element-overlap-')
  const child = join(root, 'src')
  const card = join(child, 'ui/Card.tsx')
  const alias = join(child, 'ui/Alias.tsx')
  const { snapshot, invalidate } = createTreeIndex(root)
  const read = () => Promise.all([root, child].map(async dir => (await snapshot(dir)).html))
  const component = name => 'export const ' + name + ' = () => <div/>'
  await writeFiles(root, { 'src/ui/Card.tsx': 'export const id = 1' })
  for (const html of await read()) assert.match(html, /No components/)
  await writeFiles(root, { 'src/ui/Card.tsx': component('Card') })
  invalidate('change', card)
  for (const html of await read()) assert.match(html, /Card.tsx/)
  await unlink(card)
  invalidate('unlink', card)
  await writeFiles(root, { 'src/ui/Card.tsx': component('Card') + ';' + component('Extra') })
  invalidate('add', card)
  await symlink(card, alias)
  invalidate('add', alias)
  for (const html of await read()) {
    assert.match(html, /export=Extra/)
    assert.doesNotMatch(html, /Alias.tsx/)
    assert.equal(html.match(/export=Card"/g).length, 1)
  }
  await unlink(card)
  invalidate('unlink', card)
  for (const html of await read()) assert.match(html, /No components/)
  await writeFiles(root, { 'src/ui/new/Renamed.tsx': component('Renamed') })
  invalidate('add', join(child, 'ui/new/Renamed.tsx'))
  for (const html of await read()) assert.match(html, /Renamed.tsx/)
})

test('component aliases follow replacements, skip competing stars and never expose a type-only export', async t => {
  const root = await makeTempDir(t, 'element-aliases-')
  await writeFiles(root, {
    'One.tsx': 'export const Card = () => <p>First</p>',
    'Two.tsx': 'export const Card = () => <p>Second</p>',
    'choices.ts': "export * from './One'; export * from './Two'",
    'public.ts': "export { Card as SharedCard } from './choices'; export {type Card as DataOnly} from './One'",
    'cycle.js': "export { Recursive as Recursive } from './cycle'",
    'models.d.ts': "export {Card as Declaration} from './One'",
    'consumer.js': "export {Card as PublicCard} from './One.js'",
    'unknown.ts': "export { Card as External } from '../outside'",
  })
  const { snapshot, invalidate } = createTreeIndex(root)
  const original = (await snapshot(root)).html
  assert.match(original, /PublicCard/)
  assert.doesNotMatch(original, /SharedCard|DataOnly|Recursive|Declaration|External/)
  await writeFiles(root, { 'choices.ts': "export * from './One'; export {Card} from './Two'" })
  invalidate('change', join(root, 'choices.ts'))
  const revised = (await snapshot(root)).html
  assert.match(revised, /path=Two.tsx[^>]+SharedCard/)
  await unlink(join(root, 'Two.tsx'))
  invalidate('unlink', join(root, 'Two.tsx'))
  assert.doesNotMatch((await snapshot(root)).html, /SharedCard|Two.tsx/)
})

test('extractPropsFromSource extracts typed props, defaults, JSDoc constraints, and skips callbacks', () => {
  const schemas = extractPropsFromSource(`
    import { memo, type PropsWithChildren } from 'react'
    const TONES = ['accent', 'neutral', 'danger'] as const
    enum Level { Low = 1, High = 2 }
    interface BaseProps {
      size?: 'sm' | 'md' | 'lg'
      onClick?: () => void
    }
    interface CardProps extends BaseProps {
      /** Heading text */
      title: string
      subtitle?: string
      accent?: string
      progress?: number
      /** @min 1 @max 10 @step 1 */
      rating?: number
      /** @min 1 */
      count?: number
      tone?: (typeof TONES)[number]
      level?: Level
      tags?: string[]
      disabled?: boolean
      meta?: { id: string }
    }
    export function Card({
      title = 'Hello',
      subtitle = 'Long supporting text',
      accent = '#2f6f44',
      progress = 50,
      count = 2,
      tags = ['React'],
      disabled = false,
      size = 'md',
    }: PropsWithChildren<CardProps>) {
      return null
    }
    export const Badge = memo(({ label = 'New', active = true }: { label?: string; active?: boolean }) => null)
  `)
  assert.deepEqual(schemas.Card, [
    { name: 'size', kind: 'enum', optional: true, options: ['sm', 'md', 'lg'], defaultValue: 'md' },
    { name: 'title', kind: 'string', optional: true, description: 'Heading text', defaultValue: 'Hello' },
    { name: 'subtitle', kind: 'text', optional: true, defaultValue: 'Long supporting text' },
    { name: 'accent', kind: 'color', optional: true, defaultValue: '#2f6f44' },
    { name: 'progress', kind: 'range', optional: true, min: 0, max: 100, step: 1, defaultValue: 50 },
    { name: 'rating', kind: 'range', optional: true, min: 1, max: 10, step: 1 },
    { name: 'count', kind: 'number', optional: true, min: 1, defaultValue: 2 },
    { name: 'tone', kind: 'enum', optional: true, options: ['accent', 'neutral', 'danger'] },
    { name: 'level', kind: 'enum', optional: true, options: [1, 2] },
    { name: 'tags', kind: 'array', optional: true, itemKind: 'string', defaultValue: ['React'] },
    { name: 'disabled', kind: 'boolean', optional: true, defaultValue: false },
    { name: 'meta', kind: 'json', optional: true },
    { name: 'children', kind: 'text', optional: true },
  ])
  assert.deepEqual(schemas.Badge, [
    { name: 'label', kind: 'string', optional: true, defaultValue: 'New' },
    { name: 'active', kind: 'boolean', optional: true, defaultValue: true },
  ])
})

test('extractPropsFromFile resolves relative imported prop types', async (t) => {
  const dir = await makeTempDir(t, 'element-props-import-')
  await writeFiles(dir, {
    'types.ts': `
      export type ButtonTone = 'solid' | 'ghost'
      export interface SharedProps {
        tone?: ButtonTone
        opacity?: number
      }
    `,
    'Widget.tsx': `
      import type { SharedProps } from './types'
      export function Widget({ tone = 'solid', opacity = 0.8 }: SharedProps) {
        return null
      }
    `,
  })
  const schemas = await extractPropsFromFile(join(dir, 'Widget.tsx'))
  assert.deepEqual(schemas.Widget, [
    { name: 'tone', kind: 'enum', optional: true, options: ['solid', 'ghost'], defaultValue: 'solid' },
    { name: 'opacity', kind: 'range', optional: true, min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  ])
})

test('prop types can come from a directory index or a TypeScript file imported as .js', async t => {
  const dir = await makeTempDir(t, 'element-prop-index-')
  await writeFiles(dir, {
    'shared/index.ts': 'export interface Shared { label: string }',
    'sizes.ts': 'export interface Sizes { size: number }',
    'Card.tsx': `
      import type { Shared } from './shared'
      import type { Sizes } from './sizes.js'
      export function Card(props: Shared & Sizes) { return null }
    `,
  })
  const { Card } = await extractPropsFromFile(join(dir, 'Card.tsx'))
  assert.deepEqual(Card.map(field => field.name).sort(), ['label', 'size'])
})

test('prop snapshots reflect same-size edits, missing files and resolution changes before watcher events', async t => {
  const dir = await makeTempDir(t, 'element-prop-snapshot-')
  const read = createPropReader()
  const file = join(dir, 'Widget.tsx')
  const component = "import type { Shared } from './types'; export function Widget(props: Shared) { return null }"
  const schema = () => read(file, component)
  await writeFiles(dir, { 'types/index.ts': 'export interface Shared { title: string }' })
  const first = await schema()
  assert.equal(first.Widget[0].name, 'title')
  assert.equal(await schema(), first)
  await writeFiles(dir, { 'types/index.ts': 'export interface Shared { label: string }' })
  assert.equal((await schema()).Widget[0].name, 'label')
  await writeFiles(dir, { 'types.ts': 'export interface Shared { width: number }' })
  assert.equal((await schema()).Widget[0].name, 'width')
  await unlink(join(dir, 'types.ts'))
  assert.equal((await schema()).Widget[0].name, 'label')
  await unlink(join(dir, 'types/index.ts'))
  assert.deepEqual((await schema()).Widget, [])
  await writeFiles(dir, { 'types.ts': 'export interface Shared { count: number }' })
  assert.equal((await schema()).Widget[0].name, 'count')
  assert.equal((await read(file, component.replace('Widget', 'Button'))).Button[0].name, 'count')
})

test('findGlobalCss discovers conventional, entry-imported, and Tailwind-marked stylesheets', async (t) => {
  // 1. Conventional + entry imports (relative + alias), ignoring traversal outside root
  const app = await makeTempDir(t, 'element-css-entry-')
  await writeFiles(app, {
    'src/index.css': 'body { margin: 0; }',
    'src/styles/theme.css': ':root { --x: 1; }',
    'src/styles/base.css': 'a { color: inherit; }',
    'src/main.tsx': `
      import './styles/theme.css'
      import '@/styles/base.css'
      import '../../../outside.css'
      import 'pkg/styles.css'
    `,
  })
  const fromEntry = await findGlobalCss(app)
  assert.deepEqual(fromEntry.sort(), ['src/index.css', 'src/styles/base.css', 'src/styles/theme.css'])

  // 2. Tailwind marker fallback scan (ignores node_modules and dist)
  const tw = await makeTempDir(t, 'element-css-tw-')
  await writeFiles(tw, {
    'styles/nested/design.css': '@import "tailwindcss";\n',
    'styles/nested/plain.css': 'body { color: red; }\n',
    'node_modules/pkg/tw.css': '@tailwind base;\n',
    'dist/out.css': '@theme { --color-brand: #000; }\n',
  })

  assert.deepEqual(await findGlobalCss(tw), ['styles/nested/design.css'])
})

test('inspectProject detects Next, element.config only, and cherry-picks safe Vite config', async (t) => {
  const dir = await makeTempDir(t, 'element-inspect-')
  await writeFiles(dir, {
    'package.json': JSON.stringify({ name: 'sample', type: 'module', dependencies: { next: '15.0.0' } }),
    'mitori.config.tsx': 'export default { wrapper: ({children}) => children }',
  })
  assert.equal(findWrapperConfig(dir), null)
  assert.equal((await inspectProject(dir)).extensions, undefined)

  await writeFiles(dir, {
    'tsconfig.json': '{}',
    'element.config.tsx': 'export default { wrapper: ({children}) => children }',
    'vite.config.mjs': `
      export default {
        resolve: { alias: { '@app': '/src' }, extensions: ['.js', '.ts'] },
        css: { devSourcemap: true },
        plugins: [
          { name: 'vite-plugin-svgr' },
          { name: '@tailwindcss/vite:generate' },
          { name: 'unsafe-custom-plugin' },
        ],
      }
    `,
  })

  const info = await inspectProject(dir)
  assert.equal(info.isNext, true)
  assert.equal(info.wrapperConfig, 'element.config.tsx')
  assert.deepEqual(info.alias, { '@app': '/src' })
  assert.deepEqual(info.extensions, ['.js', '.ts'])
  assert.deepEqual(info.css, { devSourcemap: true })
  assert.deepEqual(info.extraPlugins.map((p) => p.name), ['vite-plugin-svgr', '@tailwindcss/vite:generate'])
})

test('standalone server renders a Next.js component with Element native shims, wrapper, and global CSS', { timeout: 60000 }, async (t) => {
  const project = await makeTempDir(t, 'element-next-standalone-')
  await linkDeps(project)
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'next-fixture', private: true, type: 'module', dependencies: { next: '15.0.0', react: '*', 'react-dom': '*' } }),
    'app/globals.css': '.hero-link { color: rgb(22, 101, 52); }',
    'element.config.tsx': `
      export default {
        wrapper: ({ children, theme }) => <section data-wrapper-theme={theme}>{children}</section>,
      }
    `,
    'app/LazyBadge.tsx': `export default function LazyBadge() { return <span data-testid="lazy">Dynamic ready</span> }`,
    'app/Hero.tsx': `
      import Image from 'next/image'
      import Link from 'next/link'
      import Head from 'next/head'
      import dynamic from 'next/dynamic'
      import { usePathname } from 'next/navigation'
      import { Inter } from 'next/font/google'

      const inter = Inter({ subsets: ['latin'], variable: '--font-inter' })
      const LazyBadge = dynamic(() => import('./LazyBadge'))

      export function Hero({ title = 'Hello' }: { title?: string }) {
        const pathname = usePathname()
        return (
          <div className={inter.variable}>
            <Head><title>Ignored</title></Head>
            <h1>{title} at {pathname}</h1>
            <Link className="hero-link" href={{ pathname: '/docs', query: { tab: 'api' } }}>Read docs</Link>
            <Image src="/logo.png" alt="Logo" width={32} height={32} priority />
            <LazyBadge />
          </div>
        )
      }
    `,
  })

  const server = await startCli(t, project, ['app/Hero.tsx', '--theme', 'dark', '--props', '{"title":"Element"}'])
  const page = await newPage(t)
  await page.goto(server.url)

  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.locator('html.dark [data-wrapper-theme=dark]').waitFor()
  await frame.getByRole('heading', { name: 'Element at /' }).waitFor()
  await frame.getByTestId('lazy').waitFor()
  assert.equal(await frame.getByTestId('lazy').textContent(), 'Dynamic ready')

  const link = frame.getByRole('link', { name: 'Read docs' })
  assert.equal(await link.getAttribute('href'), '/docs?tab=api')
  assert.equal(await link.evaluate((el) => getComputedStyle(el).color), 'rgb(22, 101, 52)')

  const img = frame.getByRole('img', { name: 'Logo' })
  assert.equal(await img.getAttribute('src'), '/logo.png')
  assert.equal(await img.getAttribute('priority'), null)

  await page.close()
  await server.stop()
})

test('pages and route files fill the frame; components are centered', () => {
  const component = 'export function Button() { return <button /> }'
  for (const path of ['src/Button.tsx', 'app/components/Card.tsx', 'src/pageHeader.tsx']) {
    assert.equal(defaultLayout(path, component), 'centered', path)
  }
  for (const path of ['app/page.tsx', 'src/app/blog/[slug]/layout.tsx', 'pages/index.tsx', 'src/pages/_app.jsx', 'src/routes/About.tsx', 'src\\views\\Home.tsx']) {
    assert.equal(defaultLayout(path, component), 'full', path)
  }
  assert.equal(defaultLayout('src/Posts.tsx', "export const Route = createFileRoute('/posts')({ component: Posts })"), 'full')
  assert.equal(defaultLayout('src/root.tsx', 'export const Route = createRootRouteWithContext<Ctx>()({})'), 'full')
})

test('prop schemas follow paths, renamed types and linked package exports without mixing module scopes', async t => {
  const { symlink, mkdir } = await import('node:fs/promises')
  const root = await makeTempDir(t, 'element-prop-alias-')
  const app = join(root, 'web')
  const file = join(app, 'Widget.tsx')
  const source = `import type { Shared as Props } from '@ui/types'
    import { Mode as Choice, type Extras } from 'shared'
    type Tone = 'wrong'
    export function Widget(props: Props & Extras & { mode: Choice; own: Tone }) { return null }`
  await writeFiles(root, {
    'web/package.json': '{"dependencies":{"shared":"workspace:*"}}',
    'base.json': '{"compilerOptions":{"paths":{"@ui/*":["web/src/*"]}}}',
    'web/tsconfig.json': '{"extends":"../base.json"}',
    'web/src/types.ts': "type Tone = 'soft' | 'bold'; interface Shape { tone: Tone }; export type { Shape as Shared }",
    'shared/package.json': '{"name":"shared","main":"index.ts"}',
    'shared/index.ts': "export * from './states'; export type { Flags as Extras } from './flags'",
    'shared/states.ts': "export enum Mode { On = 'On', Off = 'Off' }; export type Extras = { wrong: number }",
    'shared/flags.ts': "export type Flags = { compact?: boolean }",
    'web/Widget.tsx': source,
  })
  await mkdir(join(app, 'node_modules'))
  await symlink(join(root, 'shared'), join(app, 'node_modules/shared'), 'junction')
  const read = createPropReader()
  const watched = new Set()
  const schema = async () => (await read(file, source, paths => paths.forEach(path => watched.add(path)))).Widget
  const fields = await schema()
  assert.deepEqual(fields.map(f => [f.name, f.options ?? f.kind]), [
    ['tone', ['soft', 'bold']], ['compact', 'boolean'], ['mode', ['On', 'Off']], ['own', ['wrong']],
  ])
  assert.ok(watched.has(join(root, 'shared/states.ts')))
  assert.ok(watched.has(join(app, 'src/types.ts')))
  await writeFiles(root, { 'shared/states.ts': "export enum Mode { On = 'Up', Off = 'Off' }" })
  assert.deepEqual((await schema()).find(f => f.name === 'mode').options, ['Up', 'Off'])
})

test('sample props bound recursive shapes and skip inferred fields, destinations and explicit values', async () => {
  const { sampleProps } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const schema = extractPropsFromSource(`
    type Node = { name: string; next: Node; children: Node[] }
    type Props = {
      node: Node; save: () => void; src: string; href: string; password: string;
      options: readonly number[]; total: number; volume: number; mode: 'open' | 'closed'
      isReady: true; summary?: string; flag: boolean; info: unknown; title: string
    }
    export function Example({ save, title = getDefault() }: Props) { return null }
  `)
  const result = sampleProps(schema.Example, { total: 0, mode: null, flag: false })
  const leaf = { name: 'Sam Rivera', children: [] }
  assert.deepEqual(result, { node: { ...leaf, next: { ...leaf, next: leaf } }, options: [1, 2], volume: 50, isReady: true })
})

test('sample objects follow nested export stars, renamed types, cycles and live edits', async t => {
  const { sampleProps } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const root = await makeTempDir(t, 'element-deep-exports-')
  const file = join(root, 'Library.tsx')
  const source = `import type { Shelf as Collection } from './public'
    export function Library(props: { books: Collection }) { return null }`
  await writeFiles(root, {
    'Library.tsx': source,
    'public.ts': "export * from './catalog'",
    'catalog.ts': "export * from './public'; export * from './internal'",
    'internal.ts': "export type { Inventory as Shelf } from './model'",
    'model.ts': "export type Inventory = { title: string; records: { id: string }[] }",
  })
  const read = createPropReader()
  const watched = new Set()
  const samples = async () => sampleProps((await read(file, source, paths => paths.forEach(path => watched.add(path)))).Library, {})
  assert.deepEqual(await samples(), { books: { title: 'Title', records: [] } })
  assert.ok(watched.has(join(root, 'model.ts')))
  await writeFiles(root, { 'model.ts': "export type Inventory = { count: number }" })
  assert.deepEqual(await samples(), { books: { count: 1 } })
})

test('samples show dialogs and choose one nullable object branch without overriding literals', async () => {
  const { sampleProps } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const schema = extractPropsFromSource(`
    type Item = null | { kind: 'book'; title: string; appendix: { label: string } | null } | { kind: 'person'; name: string }
    export function Picker(props: {
      isOpen: boolean; showModal: false; visible?: boolean; loading: boolean
      item: Item; detail: { label: string } | undefined
    }) { return null }
  `)
  assert.deepEqual(sampleProps(schema.Picker, {}), {
    isOpen: true, showModal: false, loading: false, item: {kind: 'book', title: 'Title'},
  })
  assert.equal(sampleProps(schema.Picker, { isOpen: false }).isOpen, undefined)
})

test('indexed props follow private imported types, nullable records and readonly array items', async t => {
  const { sampleProps } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const root = await makeTempDir(t, 'element-indexed-props-')
  const file = join(root, 'Shelf.tsx')
  const source = `import type { Library as Inventory } from './types'
    type Book = { wrong: string }
    type Selected = Inventory['books'][number]
    export function Shelf(props: {
      selected: Selected; format: Selected['format']; location: NonNullable<Inventory['location']>
      count: Inventory['totals'][0]; missing: Inventory['missing']
    }) { return null }
    export function Item(props: Inventory['books'][number]) { return null }`
  await writeFiles(root, {
    'Shelf.tsx': source,
    'types.ts': `type Book = { title: string; format: 'print' | 'audio'; url: string }
      export interface Library { books: readonly Book[]; location: { name: string } | null; totals: ReadonlyArray<number> }`,
  })
  const schema = await createPropReader()(file, source)
  assert.deepEqual(sampleProps(schema.Shelf, {}), {
    selected: {title:'Title', format:'print'}, format:'print', location:{name:'Sam Rivera'}, count:1,
  })
  assert.deepEqual(schema.Shelf.find(field => field.name === 'format').options, ['print','audio'])
  assert.deepEqual(sampleProps(schema.Item, {}), { title:'Title', format:'print' })
  const cycle = extractPropsFromSource(`
    type Loop = { value: Loop['value'] }
    export function Safe(props: { loop: Loop['value']; label: string }) { return null }
  `)
  assert.deepEqual(sampleProps(cycle.Safe, {}), {label:'Label'})
})

test('item examples skip required runtime values, unknown types and request destinations', () => {
  const schema = extractPropsFromSource(`
    interface Entry { title: string; preview(): void }
    export function Cards(props: {
      available: { title: string; preview?: () => void }[]
      callbacks: { name: string; render: () => string }[]
      methods: Entry[]
      selected: Pick<Entry, 'title' | 'preview'>[]
      plain: Omit<Entry, 'preview'>[]
      secrets: { name: string; token: string }[]
      targets: { name: string; url: string }[]
      nested: { profile: { name: string; icon: Unknown } }[]
    }) { return null }
  `)
  assert.deepEqual(schema.Cards.filter(field => field.itemSample).map(field => field.name), ['available', 'plain'])
  assert.deepEqual(schema.Cards[0].itemSample,{ title:'Title' })
})

test('usage samples follow opaque reads without supplying defaults or shadowed and sensitive fields', () => {
  const schema = extractPropsFromSource(`
    export function Product({record: item, optional, fallback = {}}: {record: External; optional?: External; fallback: External}) {
      const {title} = item
      const names = items.map(item => item.author.name)
      item.ownerId = 'write only'
      return [item.tags.map(render), item.profile?.name, item.__proto__.id, item.accessToken.id, item.baseUrl.trim(),
        item.sessionId, item.callback(), optional.id, fallback.id, title, names]
    }
    export function Other(props: {customer: unknown}) { return props.customer['address'].cityName }
    export function Untyped({entries}) { return entries.filter(Boolean) }
  `)
  const [record, optional, fallback] = schema.Product
  assert.deepEqual(record.usageSample, { title:'Title', tags:[], profile:{name:'Sam Rivera'} })
  assert.equal(record.sample, undefined)
  assert.equal(optional.usageSample, undefined)
  assert.equal(fallback.usageSample, undefined)
  assert.ok(schema.Other[0].usageSample.address.cityName)
  assert.deepEqual(schema.Untyped[0].usageSample, [])
})

test('sample files match exact project paths and reject malformed scopes', async t => {
  const {loadSamples} = await tsImport('../engine/sample-file.ts',import.meta.url)
  const root = await makeTempDir(t,'element-sample-data-')
  await writeFiles(root,{
    'examples.json':JSON.stringify({props:{book:{name:'Shared',id:1}},files:{'src/Book.tsx':{book:{name:'Local'}}}}),
    'invalid.json':'{"files":{"Book.tsx":[]}}',
    'invalid-role.json':'{"auth":{"Book.tsx":"session:"}}',
    'flat.json':'{"title":"Wrong shape"}',
  })
  const lookup = await loadSamples(join(root,'examples.json'))
  assert.deepEqual(lookup('src/Book.tsx'),{book:{name:'Local'}})
  assert.deepEqual(lookup('other/Book.tsx'),{book:{name:'Shared',id:1}})
  await assert.rejects(loadSamples(join(root,'invalid.json')), /files.Book.tsx must be/)
  await assert.rejects(loadSamples(join(root,'invalid-role.json')), /auth must be/)
  await assert.rejects(loadSamples(join(root,'flat.json')), /Expected "props", "files"/)
})

test('ComponentProps resolves local, default and named children without sharing private aliases or stale types', async t => {
  const root = await makeTempDir(t,'element-child-props-')
  const source = `
    import Card from './Card'
    import { Details as Info } from './Details'
    type Props = Omit<React.ComponentProps<typeof Card>, 'internal'> &
      Pick<ComponentPropsWithoutRef<typeof Info>, 'subtitle'> &
      ComponentPropsWithRef<typeof Local> & { count: number }
    export default function Parent(props: Props) { return null }
    function Local(props: {hint?: string}) { return null }
  `
  await writeFiles(root,{
    'Parent.tsx':source,
    'Card.tsx':"type Props = { title:string; internal:string }; const View = (p:Props) => null; export default View",
    'Details.tsx':"type Props = { subtitle:string; unrelated:boolean }; export function Details(p:Props) { return null }",
  })
  const read = createPropReader()
  const parent = join(root,'Parent.tsx')
  let watched = []
  const first = (await read(parent,source,paths => watched = paths)).default
  assert.deepEqual(first.map(field => field.name),['title','subtitle','hint','count'])
  assert.equal(first[2].optional,true)
  assert.ok(watched.includes(join(root,'Card.tsx')))
  await writeFiles(root,{'Card.tsx':'export default function Card(p:{edited:boolean}) { return null }'})
  assert.deepEqual((await read(parent,source)).default.map(field => field.name),['edited','subtitle','hint','count'])
  const cycle = extractPropsFromSource('export function Self(p:React.ComponentProps<typeof Self> & {id:string}) {return null}')
  assert.deepEqual(cycle.Self.map(field => field.name),['id'])
})

test('named render functions retain their props through nested memo, forwardRef and default exports', () => {
  const result = extractPropsFromSource(`
    const Inner = React.forwardRef(Render) as React.FC<Props>
    export const Card = memo(Inner, compare)
    export default React.memo(Card)
    type Props = { title: string; mode: 'open' | 'closed' }
    function Render({ title, mode = 'closed' }: Props, ref: unknown) { return null }
    const A = memo(B)
    export const B = memo(A)
  `)
  assert.deepEqual(result.default.map(f => f.name),['title','mode'])
  assert.equal(result.default[1].defaultValue,'closed')
  assert.deepEqual(result.Card,result.default)
  assert.equal(result.B,undefined)
})

test('lazy and dynamic wrappers read literal imports, keep child defaults and track edits without executing code', async t => {
  const root = await makeTempDir(t,'element-deferred-')
  const source = `
    export const Card = React.lazy(() => import('./Child'))
    const Another = dynamic(() => import('./Child'), { ssr: false })
    export default Another
    export const Ignored = dynamic(() => import('./Other').then(m => m.Unknown))
  `
  await writeFiles(root,{
    'Parent.tsx':source,
    'Child.tsx':`
      throw Error('must not execute')
      type Props = { label: string; enabled: boolean }
      const Child = ({label='Open', enabled}: Props) => null
      export default memo(Child)
    `,
    'Other.tsx':'export default function Other(props: {wrong:number}) {return null}',
  })
  const read = createPropReader()
  const parent = join(root,'Parent.tsx')
  let watched
  const schemas = await read(parent,source,paths => watched=paths)
  assert.ok(watched.includes(join(root,'Child.tsx')))
  assert.ok(!watched.includes(join(root,'Other.tsx')))
  assert.equal(schemas.Ignored,undefined)
  assert.deepEqual(schemas.Card,schemas.default)
  assert.equal(schemas.default[0].defaultValue,'Open')
  assert.equal(schemas.default[1].kind,'boolean')
  await writeFiles(root,{'Child.tsx':'export default function New(props:{updated:number}) {return null}'})
  assert.equal((await read(parent,source)).default[0].name,'updated')
})

test('sample fields for a union of props come from one variant', async () => {
  const {sampleProps} = await tsImport('../engine/prop-samples.ts',import.meta.url)
  const schema = extractPropsFromSource(`
    type Props = ({ mode: 'open'; title: string } | { mode: 'closed'; count: number }) & { label: string }
    export function Card(props: Props) { return null }
  `)
  assert.deepEqual(sampleProps(schema.Card,{}),{mode:'open',title:'Title',label:'Label'})
})

test('callable wrappers use the parameter binding and leave unrelated generic arguments alone', async t => {
  const root = await makeTempDir(t,'element-callable-')
  await writeFiles(root,{
    'views.ts':`
      export type View<Layout, P> = { (props:P): ReactNode; layout?: Layout }
      export interface Panel<P> { (props:P): JSX.Element }
    `,
    'Page.tsx':`
      import type { View, Panel } from './views'
      interface Props { rows: { id: number }[]; title: string }
      export const Page: View<{wrong: number}, Props> = ({rows,title}) => null
      export const Child: Panel<Props> = props => null
      type NotProps<P> = { other: P }
      export const Other: NotProps<Props> = ({untyped}) => null
    `,
  })
  const fields = await extractPropsFromFile(join(root,'Page.tsx'))
  assert.deepEqual(fields.Page.map(f=>f.name),['rows','title'])
  assert.deepEqual(fields.Child,fields.Page)
  assert.deepEqual(fields.Other.map(f=>f.name),['untyped'])
})

test('package samples require a matching import and compatible prop type', () => {
  const {Card} = extractPropsFromSource(`
    import type {MotionValue} from 'motion/react'
    import type {DropdownMenu} from 'radix-ui'
    export function Card(props:{progress:MotionValue<number>; label:MotionValue<string>; as:typeof DropdownMenu; other?:MotionValue<number>}) {return null}
  `)
  assert.deepEqual(Card.map(f=>f.sample?.$showElement),['sample:motion',undefined,'sample:dropdown',undefined])
  const {Local} = extractPropsFromSource(`
    import type { MotionValue, DropdownMenu } from './unrelated'
    export function Local(props:{progress:MotionValue<number>; as:typeof DropdownMenu}) {return null}
  `)
  assert.ok(Local.every(f=>!f.sample))
})

test('explicit presets are scoped, reject reserved keys and leave user values intact', async t => {
  const {loadSamples} = await tsImport('../engine/sample-file.ts',import.meta.url)
  const {sampleProps,presetFor} = await tsImport('../engine/prop-samples.ts',import.meta.url)
  const root = await makeTempDir(t,'element-presets-')
  await writeFiles(root,{
    'examples.json':JSON.stringify({presets:{'src/Book.tsx':{default:{title:'Sample',open:true}}}}),
    'invalid.json':'{"presets":{"Book.tsx":{"default":[]}}}',
    'reserved.json':'{"presets":{"Book.tsx":{"default":{"__proto__":true}}}}',
  })
  const examples = await loadSamples(join(root,'examples.json'))
  const presets = examples.presets.get('src/Book.tsx')
  assert.equal(presetFor(presets,'toString'),undefined)
  assert.equal(presetFor(presets,'Other'),undefined)
  assert.deepEqual(sampleProps([],{title:'Edited'},undefined,presetFor(presets,'default')),{open:true})
  await assert.rejects(loadSamples(join(root,'invalid.json')),/must be a JSON object/)
  await assert.rejects(loadSamples(join(root,'reserved.json')),/Reserved prop/)
})

test('tree omits context aliases and Next server defaults while retaining adjacent UI and comparison exports', async () => {
  const {variantsFromSource} = await tsImport('../engine/variants.ts',import.meta.url)
  const ids = (file,source,tree=true) => variantsFromSource(file,source,tree).map(x=>x.id)
  const source = `
    import * as R from 'react'
    import {createContext as make} from 'react'
    const Local = make<string>('one')
    const Second = R.createContext(null)
    export { Local as Selection, Second }
    export default Local
    export const Theme = createContext(null)
    export const Visible = memo(() => <p>Hello</p>)
    export {Widget as Local} from './widget'
  `
  assert.deepEqual(ids('Context.tsx',source),['Visible','Local'])
  assert.ok(ids('Context.tsx',source,false).includes('Selection'))
  const api = "import type {NextApiRequest as Req} from 'next'; export default function handler(req: Req) {}; export const Header = () => <header />"
  assert.deepEqual(ids('src/pages/api/data.tsx',api),['Header'])
  assert.deepEqual(ids('src/pages/api/data.tsx',api,false),['default','Header'])
  assert.deepEqual(ids('src/pages/api/data.tsx','export default function Page(){return <main/>}'),['default'])
  assert.deepEqual(ids('src/views/data.tsx',api),['default','Header'])
  assert.deepEqual(ids('pages/_document.tsx',"import Document from 'next/document'; export default class Layout extends Document {}"),[])
})

test('presets can opt into inferred objects and list items without mutating the preset', async () => {
  const {sampleProps,presetFor} = await tsImport('../engine/prop-samples.ts',import.meta.url)
  const inferred = {$showElement:'sample:inferred'}
  const item = {$showElement:'sample:item'}
  const literal = {...item,other:true}
  const presets = {Card:{user:inferred,rows:item,unknown:item,literal}}
  const schemas = {Card:[
    {name:'user',usageSample:{name:'Ada'}},
    {name:'rows',itemSample:{id:1}},
  ]}
  const resolved = presetFor(presets,'Card',schemas)
  assert.deepEqual(resolved,{user:{name:'Ada'},rows:[{id:1}],literal})
  assert.deepEqual(sampleProps(schemas.Card,{rows:[]},undefined,resolved),{user:{name:'Ada'},literal})
  assert.deepEqual(presetFor(presets,'Card',{}),{literal})
  assert.deepEqual(presets.Card,{user:inferred,rows:item,unknown:item,literal})
})

test('tree omits only inert server page defaults and leaves named UI and effects available', async () => {
  const {variantsFromSource} = await tsImport('../engine/variants.ts',import.meta.url)
  const ids = (source,path='src/pages/export.tsx',tree=true) => variantsFromSource(path,source,tree).map(x=>x.id)
  const server = 'export const getServerSideProps = async () => ({props:{}});'
  const page = 'const Download = () => null; export default Download; export function Button(){return <button/>}'
  assert.deepEqual(ids(server+page),['Button'])
  assert.deepEqual(ids(server+'export default function Redirect(){ return null }'),[])
  assert.deepEqual(ids(server+'export default () => null'),[])
  assert.deepEqual(ids(server+'export default function Effect(){ useSync(); return null }'),['default'])
  assert.deepEqual(ids(server+'export default ({ready}) => ready ? <div/> : null'),['default'])
  assert.deepEqual(ids(page),['default','Button'])
  assert.deepEqual(ids(server+page,'src/Download.tsx'),['default','Button'])
  assert.deepEqual(ids(server+page,undefined,false),['default','Button'])
})

test('sample dimensions are visible while preserving constraints, supplied sizes and nonvisual numbers', async () => {
  const { sampleProps } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const field = (name, options = {}) => ({ name, optional: false, kind: 'number', ...options })
  const fields = ['width', 'height', 'size', 'iconSize', 'avatarSize', 'count', 'pageSize'].map(name => field(name))
  assert.deepEqual(sampleProps(fields, {}), {
    width: 240, height: 120, size: 32, iconSize: 32, avatarSize: 32, count: 1, pageSize: 1,
  })
  assert.deepEqual(sampleProps([
    field('width', { defaultValue: 10 }), field('height', { optional: true }),
    field('iconSize', { min: 4, max: 12, step: 2 }), field('size', { max: 0.5 }),
  ], {}), { iconSize: 8, size: 0.5 })
  assert.deepEqual(sampleProps([field('size')], {}, { size: 0 }), { size: 0 })
  assert.deepEqual(sampleProps([field('size')], { size: 1 }), {})
})

test('router providers avoid extra optimizer entries for hoisted dependencies', async t => {
  const { providerPackages } = await tsImport('../engine/frame-entry.ts', import.meta.url)
  const root = await makeTempDir(t, 'element-router-deps-')
  const both = ['react-router', 'react-router-dom']
  await writeFiles(root, Object.fromEntries(both.map(id => ['node_modules/' + id + '/index.js', 'export {}'])))
  for (const [pkg, expected] of [
    [{ dependencies: { 'react-router-dom': '*' } }, ['react-router-dom']],
    [{ devDependencies: { 'react-router': '*' } }, ['react-router']],
    [{ dependencies: { 'react-router': '*' }, peerDependencies: { 'react-router-dom': '*' } }, both],
    [{}, both],
  ]) {
    await writeFiles(root, { 'package.json': JSON.stringify(pkg) })
    assert.deepEqual(providerPackages(root).filter(id => both.includes(id)), expected)
  }
})

test('directory examples use parseable dates and skip opaque, sensitive and runtime values', async () => {
  const { directorySamples } = await tsImport('../engine/prop-samples.ts', import.meta.url)
  const fields = extractPropsFromSource(`
    export default function Story(props: {
      dateString:string; publishedAt:string; author:{name:string; picture:string; secret:string}
      title:string; src:string; headers:string[]; userToken:string; route:unknown
      rows:{ label:string; isAdmin:boolean }[]; render:()=>React.ReactNode
    }) { return null }
  `).default
  const result = directorySamples(fields, { title:'Existing' })
  assert.deepEqual(result, {
    dateString:'2026-01-15T12:00:00Z', publishedAt:'2026-01-15T12:00:00Z',
    author:{name:'Sam Rivera'}, rows:[{label:'Label'}],
  })
})
