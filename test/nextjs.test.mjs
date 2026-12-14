import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, freePort, linkDeps, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const transforms = await tsImport('../engine/next-transforms.ts', import.meta.url)
const { findGlobalCss } = await tsImport('../engine/project.ts', import.meta.url)
const { loadPostcssPlugins, nextDefines, rootFontsModule } = await tsImport('../engine/next-project.ts', import.meta.url)
const newPage = browserPages()

test('stripExports removes data fetching and the imports and helpers only it used', () => {
  const source = `import type { GetServerSideProps } from 'next'
import fs, { readFileSync } from 'fs'
import { db, formatDate } from '../lib/db'
import Nav from '../components/Nav'
import 'server-only'

const TABLE = 'posts'
function load() {
  return db.query(TABLE, readFileSync('x'))
}

export const getServerSideProps: GetServerSideProps = async () => {
  fs.existsSync('y')
  return { props: { posts: load() } }
}

export async function getStaticPaths() { return { paths: [], fallback: false } }

export default function Page({ posts }: { posts: string[] }) {
  return <Nav title={formatDate(posts[0])} />
}
`
  const output = transforms.stripExports(source, 'pages/index.tsx', transforms.pagesServerExports)
  assert.equal(output.split('\n').length, source.split('\n').length, 'line numbers are preserved')
  assert.doesNotMatch(output, /getServerSideProps =|getStaticPaths|readFileSync|from 'fs'|function load|TABLE/)
  assert.match(output, /import \{ formatDate \} from '\.\.\/lib\/db';/)
  assert.match(output, /import Nav from '\.\.\/components\/Nav'/)
  assert.match(output, /import 'server-only'/, 'side-effect imports are left alone')
  assert.match(output, /export default function Page/)

  const reexport = transforms.stripExports(
    `export { getStaticProps, helper } from '../lib/ssg'\nexport default function A() { return null }`,
    'pages/a.jsx',
    transforms.pagesServerExports,
  )
  assert.match(reexport, /export \{ helper \} from '\.\.\/lib\/ssg';/)

  const local = transforms.stripExports(
    `import { prisma } from '@/db'\nasync function getStaticProps() { return prisma.x() }\nexport { getStaticProps }\nexport default () => null`,
    'pages/b.js',
    transforms.pagesServerExports,
  )
  assert.doesNotMatch(local, /prisma|getStaticProps/)

  assert.equal(transforms.stripExports('export default () => null', 'pages/c.tsx', transforms.pagesServerExports), null)

  const app = transforms.stripExports(
    `import { getPost } from '@/lib/posts'\nimport { Card } from '@/components/Card'\nexport async function generateMetadata() { return { title: (await getPost()).title } }\nexport default function Page() { return <Card /> }`,
    'app/page.tsx',
    transforms.appServerExports,
  )
  assert.doesNotMatch(app, /getPost|generateMetadata/)
  assert.match(app, /import \{ Card \}/)
})

test('module analysis finds imported names, server action modules and root fonts', () => {
  const imports = transforms.importedNames(
    `import Link from 'next/link'
     import { Sora, Bricolage_Grotesque as Brico, type NextFont } from 'next/font/google'
     import type { Metadata } from 'next'
     import * as nav from 'next/navigation'
     export { cookies } from 'next/headers'`,
    'x.tsx',
  )
  assert.deepEqual([...imports.get('next/link')], ['default'])
  assert.deepEqual([...imports.get('next/font/google')], ['Sora', 'Bricolage_Grotesque'])
  assert.deepEqual([...imports.get('next')], [])
  assert.deepEqual([...imports.get('next/headers')], ['cookies'])

  assert.notEqual(transforms.serverActionExports(`'use strict'\n"use server"\nexport async function a() {}`, 'a.ts'), null)
  assert.equal(transforms.serverActionExports(`import x from 'y'\n'use server'`, 'a.ts'), null)
  assert.deepEqual(
    [...transforms.exportedNames(`'use server'\nexport async function save() {}\nexport const remove = async () => {}\nexport default async function () {}`, 'a.ts')],
    ['save', 'remove', 'default'],
  )

  const fonts = transforms.fontDeclarations(
    `import { Geist } from 'next/font/google'
     import localFont from 'next/font/local'
     const geist = Geist({ variable: '--font-geist', subsets: ['latin'] })
     const brand = localFont({ src: './Brand.woff2', display: 'swap' })
     export default function RootLayout({ children }) {
       return <html className={geist.variable}><body className={brand.className}>{children}</body></html>
     }`,
    'app/layout.tsx',
  )
  assert.deepEqual(fonts, [
    { font: 'Geist', options: { variable: '--font-geist', subsets: ['latin'] }, usesVariable: true, usesClassName: false },
    { font: 'local', options: { src: './Brand.woff2', display: 'swap' }, usesVariable: false, usesClassName: true },
  ])
})

test('findGlobalCss reads global CSS from pages/_app, route-group layouts, tsconfig paths and packages', async (t) => {
  const app = await makeTempDir(t, 'element-next-css-')
  await writeFiles(app, {
    'tsconfig.json': `{
      // Comments are allowed, as in real projects.
      "compilerOptions": { "paths": { "@/*": ["./*"], "#styles/*": ["./design/*"] } }
    }`,
    'pages/_app.tsx': `import '@/styles/brand.css'\nimport '#styles/tokens.scss'\nimport 'toasts/dist/toasts.css'\nimport 'missing-pkg/x.css'\nexport default function App({ Component, pageProps }) { return <Component {...pageProps} /> }`,
    'styles/brand.css': '.brand { color: red }',
    'design/tokens.scss': '$x: 1px;',
    'node_modules/toasts/package.json': '{"name":"toasts","version":"1.0.0"}',
    'node_modules/toasts/dist/toasts.css': '.toast {}',
    'src/app/(marketing)/layout.tsx': `import '../marketing.css'\nexport default function L({ children }) { return children }`,
    'src/app/marketing.css': '.m {}',
  })
  assert.deepEqual((await findGlobalCss(app)).sort(), [
    'design/tokens.scss',
    'node_modules/toasts/dist/toasts.css',
    'src/app/marketing.css',
    'styles/brand.css',
  ])
})

test('nextDefines inlines NEXT_PUBLIC_ env files and next.config env, not server secrets', async (t) => {
  const app = await makeTempDir(t, 'element-next-env-')
  await writeFiles(app, {
    '.env': 'NEXT_PUBLIC_A=from-env\nNEXT_PUBLIC_B=base\nDATABASE_URL=postgres://secret\n',
    '.env.local': 'NEXT_PUBLIC_B=local\n',
    '.env.production': 'NEXT_PUBLIC_C=prod-only\n',
    'next.config.mjs': `export default (phase) => ({ env: { BUILD_PHASE: phase } })`,
  })
  const define = await nextDefines(app)
  assert.equal(define['process.env.NEXT_PUBLIC_A'], '"from-env"')
  assert.equal(define['process.env.NEXT_PUBLIC_B'], '"local"')
  assert.equal(define['process.env.BUILD_PHASE'], '"phase-development-server"')
  assert.equal(define['process.env.NODE_ENV'], '"development"')
  assert.equal(define['process.env.DATABASE_URL'], undefined)
  assert.equal(define['process.env.NEXT_PUBLIC_C'], undefined)
})

test('nextDefines can use a TypeScript source when a package ESM build is missing', async (t) => {
  const app = await makeTempDir(t, 'element-next-ts-config-')
  await writeFiles(app, {
    'package.json': '{"type":"module"}',
    'next.config.ts': `import { limit } from './hints'
      export default { env: { BUILD_LIMIT: limit } }`,
    'hints.ts': "export { limit } from 'utils/concurrency'",
    'node_modules/utils/package.json': JSON.stringify({
      name: 'utils',
      exports: { './*': { import: './dist/*.js', require: './src/*.ts' } },
    }),
    'node_modules/utils/src/concurrency.ts': 'export const limit: number = 7',
  })
  assert.equal((await nextDefines(app))['process.env.BUILD_LIMIT'], '"7"')
})

test('Next preview resolves extensionless workspace sources in components and next.config.ts', { timeout: 60000 }, async (t) => {
  const root = await makeTempDir(t, 'element-next-workspace-')
  const app = join(root, 'apps/web')
  await writeFiles(root, {
    'pnpm-workspace.yaml': 'packages: ["apps/*", "packages/*"]',
    'packages/utils/package.json': '{"name":"@workspace/utils","type":"module"}',
    'packages/utils/src/concurrency.ts': 'export const limit: number = 4',
    'packages/constants/package.json': '{"name":"@workspace/constants"}',
    'packages/constants/url.ts': 'export const CLI_DOCS_URL = "/docs"',
    'packages/constants/url.js': "module.exports = require('./url.ts')",
  })
  await linkDeps(app)
  const scope = join(app, 'node_modules/@workspace')
  await mkdir(scope)
  for (const name of ['utils', 'constants']) await symlink(join(root, 'packages', name), join(scope, name), 'junction')
  await writeFiles(app, {
    'package.json': '{"name":"web","dependencies":{"next":"*","react":"*","react-dom":"*"}}',
    'tsconfig.json': '{}',
    'next.config.ts': `import { limit } from './helpers/hints'
      export default { env: { BUILD_LIMIT: limit } }`,
    'helpers/hints.ts': "export { limit } from '@workspace/utils/src/concurrency'",
    'Card.tsx': `import { CLI_DOCS_URL } from '@workspace/constants/url'
      export default function Card() { return <div data-testid="docs">{CLI_DOCS_URL}|{process.env.BUILD_LIMIT}</div> }`,
  })
  assert.equal((await nextDefines(app))['process.env.BUILD_LIMIT'], '"4"')
  const server = await startCli(t, app, ['Card.tsx', '--port', String(await freePort())])
  const page = await newPage(t)
  await page.goto(server.url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  assert.equal(await frame.getByTestId('docs').textContent(), '/docs|4')
})

test('loadPostcssPlugins pins Tailwind v4 scanning to the project root', async (t) => {
  const app = await makeTempDir(t, 'element-next-postcss-')
  await writeFiles(app, {
    'postcss.config.mjs': `export default { plugins: { '@tailwindcss/postcss': {}, 'other-plugin': { flag: true }, disabled: false } }`,
    'node_modules/@tailwindcss/postcss/package.json': '{"name":"@tailwindcss/postcss","main":"index.js"}',
    'node_modules/@tailwindcss/postcss/index.js': `module.exports = (options) => ({ postcssPlugin: 'tailwind', options })`,
    'node_modules/other-plugin/package.json': '{"name":"other-plugin","main":"index.js"}',
    'node_modules/other-plugin/index.js': `module.exports = (options) => ({ postcssPlugin: 'other', options })`,
  })
  const plugins = await loadPostcssPlugins(app)
  assert.deepEqual(plugins, [
    { postcssPlugin: 'tailwind', options: { base: app } },
    { postcssPlugin: 'other', options: { flag: true } },
  ])
  assert.equal(await loadPostcssPlugins(await makeTempDir(t, 'element-next-nopostcss-')), null)
})

const png3x2 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from('IHDR'),
  Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
])

test('standalone preview handles a realistic Next.js project', { timeout: 90000 }, async (t) => {
  const project = await makeTempDir(t, 'element-nextjs-')
  await linkDeps(project)
  await writeFiles(project, {
    'package.json': JSON.stringify({
      name: 'next-app',
      private: true,
      dependencies: { next: '16.0.0', react: '*', 'react-dom': '*' },
      devDependencies: { '@tailwindcss/turbopack': '*', tailwindcss: '*' },
    }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: { '@/*': ['./src/*'] } } }),
    '.env': 'NEXT_PUBLIC_GREETING=Hello from env\nSECRET_TOKEN=hunter2\n',
    'next.config.mjs': `export default { env: { BUILD_LABEL: 'from-next-config' } }`,
    // Stands in for the loader create-next-app configures when there is no PostCSS config.
    'node_modules/@tailwindcss/turbopack/package.json': '{"name":"@tailwindcss/turbopack","main":"index.js"}',
    'node_modules/@tailwindcss/turbopack/index.js': `module.exports = function (source) {
      const done = this.async()
      const { base } = this.getOptions()
      if (!source.includes('@import "tailwindcss"')) return done(null, source)
      done(null, source.replace('@import "tailwindcss";', '.tw-utility { color: rgb(1, 2, 3) } [data-base="' + base + '"] { color: rgb(4, 5, 6) }'))
    }`,
    'src/app/globals.css': '@import "tailwindcss";\n',
    'src/app/layout.tsx': `import { Geist } from 'next/font/google'
import './globals.css'
const geist = Geist({ variable: '--font-geist-sans', subsets: ['latin'] })
export const metadata = { title: 'App' }
export default function RootLayout({ children }) {
  return <html className={geist.variable}><body>{children}</body></html>
}`,
    'src/app/actions.ts': `'use server'
import { writeFileSync } from 'node:fs'
export async function save(value: string) { writeFileSync('/tmp/never', value) }`,
    'src/app/page.tsx': `import 'server-only'
import { cookies } from 'next/headers'
import { getPost } from './data'
export async function generateMetadata() { return { title: (await getPost()).title } }
export default function Page() { return <p data-testid="page">App page</p> }`,
    'src/app/data.ts': `import { readFileSync } from 'node:fs'\nexport async function getPost() { return JSON.parse(readFileSync('post.json', 'utf8')) }`,
    'src/assets/logo.png': png3x2,
    'src/assets/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"><rect width="24" height="16"/></svg>',
    'src/assets/Brand.woff2': 'not a real font',
    'src/components/Card.module.css': '.card { border: 3px solid rgb(37, 99, 235); }',
    'src/components/Showcase.tsx': `'use client'
import { useEffect, useState } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { usePathname, useRouter, notFound, useFutureHook } from 'next/navigation'
import { Bricolage_Grotesque, Sora } from 'next/font/google'
import localFont from 'next/font/local'
import { cookies } from 'next/headers'
import { unstable_cache, revalidatePath } from 'next/cache'
import { NextResponse } from 'next/server'
import 'server-only'
import styles from './Card.module.css'
import logo from '@/assets/logo.png'
import mark from '../assets/mark.svg'
import { save } from '@/app/actions'

const brico = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-brico' })
const sora = Sora({ subsets: ['latin'], weight: ['400', '700'] })
const brand = localFont({ src: '../assets/Brand.woff2', variable: '--font-brand' })
const cached = unstable_cache(async () => 'cached value')

function errorInfoOf(run) {
  try { run(); return null } catch (error) { return error.showElement }
}

export function Showcase() {
  const pathname = usePathname()
  useRouter().push('/ignored')
  const [action, setAction] = useState(null)
  const [cache, setCache] = useState('')
  useEffect(() => {
    save('x').catch((error) => setAction(error.showElement))
    cached().then(setCache)
  }, [])
  const errors = {
    cookies: errorInfoOf(() => cookies()),
    revalidate: errorInfoOf(() => revalidatePath('/')),
    notFound: errorInfoOf(() => notFound()),
    future: errorInfoOf(() => useFutureHook()),
  }
  return (
    <section className={[styles.card, brico.variable, brand.variable, sora.className, 'tw-utility'].join(' ')} data-testid="card">
      <p data-testid="env">{process.env.NEXT_PUBLIC_GREETING}|{process.env.BUILD_LABEL}|{String(process.env.SECRET_TOKEN)}</p>
      <p data-testid="path">{pathname}</p>
      <p data-testid="cache">{cache}</p>
      <pre data-testid="errors">{JSON.stringify(errors)}</pre>
      <pre data-testid="action">{JSON.stringify(action)}</pre>
      <p data-testid="mark">{typeof mark.src}:{mark.width}x{mark.height}</p>
      <p data-testid="response">{typeof NextResponse.json}</p>
      <Image src={logo} alt="Logo" />
      <Link href="/elsewhere" data-testid="link">Elsewhere</Link>
    </section>
  )
}
`,
    'src/lib/db.ts': `import { randomUUID } from 'node:crypto'\nexport const posts = () => [{ id: randomUUID(), title: 'From DB' }]`,
    'src/styles/pages.css': '.pages-global { color: rgb(220, 38, 38); }',
    'src/pages/_app.tsx': `import '@/styles/pages.css'
export default function App({ Component, pageProps }) { return <Component {...pageProps} /> }`,
    'src/pages/feed.tsx': `import { statSync } from 'fs'
import type { GetServerSideProps } from 'next'
import { useRouter } from 'next/router'
import { posts } from '../lib/db'

export const getServerSideProps: GetServerSideProps = async () => ({
  props: { items: posts(), size: statSync('package.json').size },
})

export default function Feed({ items = [{ id: '1', title: 'Default item' }] }) {
  const router = useRouter()
  return <ul className="pages-global" data-testid="feed">{items.map((item) => <li key={item.id}>{item.title} {router.pathname}</li>)}</ul>
}
`,
  })

  // Started from another directory: Tailwind and env loading must not depend on the working directory.
  const port = await freePort()
  const server = await startCli(t, tmpdir(), [join(project, 'src/components/Showcase.tsx'), '--port', String(port)])
  const page = await newPage(t)
  const fontRequests = []
  await page.route('https://fonts.googleapis.com/**', (route) => {
    fontRequests.push(route.request().url())
    return route.abort()
  })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (/externalized for browser compatibility/.test(message.text())) pageErrors.push(message.text())
  })
  await page.goto(server.url)

  const frame = page.frameLocator('iframe[title="Component preview"]')
  const card = frame.getByTestId('card')
  await card.waitFor()
  assert.equal(await frame.getByTestId('env').textContent(), 'Hello from env|from-next-config|undefined')
  assert.equal(await frame.getByTestId('path').textContent(), '/')
  await frame.getByTestId('cache').filter({ hasText: 'cached value' }).waitFor()
  assert.equal(await frame.getByTestId('mark').textContent(), 'string:24x16')
  assert.equal(await frame.getByTestId('response').textContent(), 'function')

  const errors = JSON.parse(await frame.getByTestId('errors').textContent())
  assert.equal(errors.cookies.kind, 'server-only')
  assert.match(errors.cookies.title, /cookies\(\)/)
  assert.ok(errors.cookies.hint.length > 20)
  assert.equal(errors.revalidate.kind, 'server-only')
  assert.equal(errors.notFound.kind, 'next-navigation')
  assert.equal(errors.future.kind, 'unsupported')
  assert.match(errors.future.title, /useFutureHook from next\/navigation/)
  await frame.getByTestId('action').filter({ hasText: 'server-only' }).waitFor()
  assert.match(await frame.getByTestId('action').textContent(), /Server Action save/)

  const styles = await card.evaluate((el) => {
    const style = getComputedStyle(el)
    const root = getComputedStyle(document.documentElement)
    return {
      border: style.borderTopColor,
      color: style.color,
      font: style.fontFamily,
      brico: style.getPropertyValue('--font-brico'),
      brand: style.getPropertyValue('--font-brand'),
      geist: root.getPropertyValue('--font-geist-sans'),
      tailwindBase: document.querySelector('[data-vite-dev-id$="globals.css"]')?.textContent.match(/data-base="([^"]+)"/)?.[1],
      faces: [...document.querySelectorAll('style[data-show-element-font]')].map((s) => s.textContent).join('\n'),
    }
  })
  assert.equal(styles.border, 'rgb(37, 99, 235)')
  assert.equal(styles.color, 'rgb(1, 2, 3)')
  assert.equal(styles.font, 'Sora, sans-serif')
  assert.equal(styles.brico.trim(), "'Bricolage Grotesque', sans-serif")
  assert.match(styles.brand, /__show_element_local_/)
  assert.equal(styles.geist.trim(), "'Geist', sans-serif", 'root layout font variables are applied to <html>')
  assert.equal(styles.tailwindBase, project)
  assert.match(
    styles.faces,
    new RegExp(String.raw`@font-face\{font-family:'__show_element_local_\w+';src:url\("http:\/\/127\.0\.0\.1:${port}\/src\/assets\/Brand\.woff2"\) format\("woff2"\)`),
  )
  assert.ok(fontRequests.some((url) => url.includes('family=Sora:wght@400;700')), fontRequests.join('\n'))
  assert.ok(fontRequests.some((url) => url.includes('family=Bricolage+Grotesque')), fontRequests.join('\n'))

  const image = frame.getByRole('img', { name: 'Logo' })
  assert.equal(await image.getAttribute('width'), '3')
  assert.equal(await image.getAttribute('height'), '2')
  assert.match(await image.getAttribute('src'), /\/src\/assets\/logo\.png/)

  const frameUrl = page.frames().find((f) => f.url().includes('show-element-frame')).url()
  await frame.getByTestId('link').click()
  await page.waitForTimeout(300)
  assert.equal(page.frames().find((f) => f.url().includes('show-element-frame'))?.url(), frameUrl, 'in-app links keep the preview')

  // A Pages Router page with getServerSideProps that imports fs and a DB module.
  await page.goto(server.url.replace(/\/$/, '') + '/__show_element__/?path=' + encodeURIComponent('src/pages/feed.tsx'))
  const feed = frame.getByTestId('feed')
  await feed.waitFor()
  assert.equal(await feed.textContent(), 'Default item /')
  assert.equal(await feed.evaluate((el) => getComputedStyle(el).color), 'rgb(220, 38, 38)', 'global CSS from pages/_app applies')

  // An App Router page: server-only and next/headers imports resolve, generateMetadata's fs import is dropped.
  await page.goto(server.url.replace(/\/$/, '') + '/__show_element__/?path=' + encodeURIComponent('src/app/page.tsx'))
  await frame.getByTestId('page').waitFor()

  assert.deepEqual(pageErrors, [])
  assert.doesNotMatch(server.output(), /Failed to resolve|Internal server error/)
})

test('rootFontsModule is empty without next/font in root layouts', async (t) => {
  const app = await makeTempDir(t, 'element-next-nofonts-')
  await writeFiles(app, { 'app/layout.tsx': `import './globals.css'\nexport default function L({ children }) { return children }` })
  assert.equal(await rootFontsModule(app), null)
})
