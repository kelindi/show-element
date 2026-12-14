import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, linkDeps, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const { findGlobalCss, findWrapperConfig, inspectProject } = await tsImport('../engine/project.ts', import.meta.url)
const { extractPropsFromSource, extractPropsFromFile } = await tsImport('../engine/props.ts', import.meta.url)
const { defaultLayout } = await tsImport('../engine/stage.ts', import.meta.url)
const newPage = browserPages()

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
