// TanStack Router and TanStack Start: route files preview as pages through the app's router, plain components
// get a memory router, Start dev servers that answer every HTML request are proxied, and standalone previews
// explain server functions instead of running them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, linkDeps, makeTempDir, sendJson, startAttached, startCli, startVite, writeFiles } from './helpers.mjs'

const { extractPropsFromSource } = await tsImport('../engine/props.ts', import.meta.url)
const { tanstackProject } = await tsImport('../engine/tanstack.ts', import.meta.url)
const newPage = browserPages()
const frameOf = (page) => page.frameLocator('iframe[title="Component preview"]')
const viteDeps = ['vite', 'react', 'react-dom', '@vitejs/plugin-react', '@tanstack/react-router']

/** A small file-routed app, with the route tree @tanstack/router-generator would write for it. */
const appFiles = {
  'src/styles.css': 'h1 { color: rgb(10, 20, 30) }',
  'src/data.ts': `
    const posts = { '1': 'First post', '2': 'Second post' }
    export async function fetchPost(id: string) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (!posts[id]) throw new Error('No post ' + id)
      return { id, title: posts[id] }
    }
  `,
  'src/router.tsx': `
    import { createRouter } from '@tanstack/react-router'
    import { routeTree } from './routeTree.gen'
    export function getRouter() {
      return createRouter({ routeTree, context: { site: 'Field Notes' } })
    }
  `,
  'src/routes/__root.tsx': `
    import { Outlet, createRootRouteWithContext } from '@tanstack/react-router'
    import '../styles.css'
    export const Route = createRootRouteWithContext<{ site: string }>()({ component: Root })
    function Root() {
      const { site } = Route.useRouteContext()
      return <div><header data-testid="site">{site}</header><Outlet /></div>
    }
  `,
  'src/routes/index.tsx': `
    import { createFileRoute } from '@tanstack/react-router'
    export const Route = createFileRoute('/')({ component: () => <h1>Home</h1> })
  `,
  'src/routes/posts.tsx': `
    import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
    export const Route = createFileRoute('/posts')({ component: Posts })
    function Posts() {
      return (
        <section data-testid="posts-layout">
          <Link to="/posts/$postId" params={{ postId: '1' }}>One</Link>
          <Outlet />
        </section>
      )
    }
  `,
  'src/routes/posts.$postId.tsx': `
    import { createFileRoute } from '@tanstack/react-router'
    import { fetchPost } from '../data'
    export const Route = createFileRoute('/posts/$postId')({
      loader: ({ params }) => fetchPost(params.postId),
      component: Post,
    })
    function Post() {
      const post = Route.useLoaderData()
      const { postId } = Route.useParams()
      return <h1 data-post={postId}>{post.title}</h1>
    }
    // @tanstack/router-plugin adds this export for Fast Refresh; it must not be picked as the component.
    export function TSRFastRefreshAnchor() { return null }
  `,
  'src/routeTree.gen.ts': `
    import { Route as rootRouteImport } from './routes/__root'
    import { Route as IndexRouteImport } from './routes/index'
    import { Route as PostsRouteImport } from './routes/posts'
    import { Route as PostsPostIdRouteImport } from './routes/posts.$postId'
    const IndexRoute = IndexRouteImport.update({ id: '/', path: '/', getParentRoute: () => rootRouteImport } as any)
    const PostsRoute = PostsRouteImport.update({ id: '/posts', path: '/posts', getParentRoute: () => rootRouteImport } as any)
    const PostsPostIdRoute = PostsPostIdRouteImport.update({ id: '/$postId', path: '/$postId', getParentRoute: () => PostsRoute } as any)
    const PostsRouteWithChildren = PostsRoute._addFileChildren({ PostsPostIdRoute })
    export const routeTree = rootRouteImport._addFileChildren({ IndexRoute, PostsRoute: PostsRouteWithChildren })
  `,
  'src/components/Nav.tsx': `
    import { Link, useLocation } from '@tanstack/react-router'
    export function Nav() {
      const { pathname } = useLocation()
      return (
        <nav data-path={pathname}>
          <Link to="/" activeProps={{ 'data-active': 'yes' }}>Home</Link>
          <Link to="/posts/$postId" params={{ postId: '2' }}>Second</Link>
        </nav>
      )
    }
  `,
}

test('route files expose their path params as props', () => {
  const schemas = (source) => extractPropsFromSource(source, 'route.tsx')
  assert.deepEqual(schemas(`export const Route = createFileRoute('/posts/$postId')({ component: Post })`), {
    Route: [{ name: 'postId', kind: 'string', optional: false }],
  })
  assert.deepEqual(schemas(`export const Route = createFileRoute('/{-$lang}/files/$')({})`), {
    Route: [
      { name: 'lang', kind: 'string', optional: true },
      { name: '_splat', kind: 'string', optional: true },
    ],
  })
  assert.deepEqual(schemas(`export const Route = createRootRouteWithContext<Ctx>()({ component: Root })`), { Route: [] })
  assert.deepEqual(schemas(`export const Route = createLazyFileRoute('/about')({ component: About })`), { Route: [] })
  assert.deepEqual(schemas(`export const postRoute = createRoute({ getParentRoute: () => root, path: 'p/$id' })`), {
    postRoute: [{ name: 'id', kind: 'string', optional: false }],
  })
  // Component exports beside the route keep their own props.
  assert.deepEqual(
    Object.keys(schemas(`export const Route = createFileRoute('/')({}); export function Card({ title = 'x' }) { return null }`)),
    ['Route', 'Card'],
  )
})

test('tanstackProject finds the route tree and the router factory', async (t) => {
  const project = await makeTempDir(t, 'element-tanstack-detect-')
  await writeFiles(project, { 'package.json': '{"name":"plain","dependencies":{"react":"*"}}' })
  assert.equal(tanstackProject(project), null)
  await writeFiles(project, {
    'package.json': '{"name":"app","dependencies":{"@tanstack/react-start":"*"}}',
    'tsr.config.json': '{"routesDirectory":"./app/pages","generatedRouteTree":"./app/tree.gen.ts"}',
    'app/tree.gen.ts': 'export const routeTree = null',
    'app/router.tsx': 'export const getRouter = () => null',
  })
  assert.deepEqual(tanstackProject(project), {
    start: true,
    routesDirectory: join(project, 'app/pages'),
    routeTree: join(project, 'app/tree.gen.ts'),
    router: join(project, 'app/router.tsx'),
  })
})

test('previews TanStack route files as pages and gives components a router', { timeout: 90000 }, async (t) => {
  const project = await makeTempDir(t, 'element-tanstack-router-')
  await linkDeps(project, viteDeps)
  await writeFiles(project, {
    ...appFiles,
    'package.json': '{"name":"router-app","private":true,"type":"module","devDependencies":{"vite":"*","@tanstack/react-router":"*"}}',
    'index.html': '<div id="app">Original app</div>',
    'vite.config.mjs': `
      import react from '@vitejs/plugin-react'
      export default { plugins: [react()], server: { host: '127.0.0.1' }, logLevel: 'error' }
    `,
  })
  const { app, origin } = await startVite(t, project, { root: project, server: { port: 0 } })

  // A dynamic route renders inside its layouts, with its loader, params and the app's router context.
  const post = await startAttached(t, project, ['src/routes/posts.$postId.tsx', '--server', origin, '--props', '{"postId":"1"}'])
  const page = await newPage(t)
  await page.goto(post.url)
  const frame = frameOf(page)
  await frame.locator('h1[data-post="1"]', { hasText: 'First post' }).waitFor()
  await frame.getByTestId('posts-layout').waitFor()
  assert.equal(await frame.getByTestId('site').textContent(), 'Field Notes')
  assert.equal(await frame.locator('h1').evaluate((el) => getComputedStyle(el).color), 'rgb(10, 20, 30)')
  // The Props tab offers the path param, not the route object's internals.
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('tab', { name: /Props/ }).click()
  const param = page.getByRole('textbox', { name: 'postId', exact: true })
  assert.equal(await param.inputValue(), '1')
  await param.fill('2')
  await frame.locator('h1[data-post="2"]', { hasText: 'Second post' }).waitFor()
  // The session API changes the URL the same way, and in-page links navigate the preview's router.
  await sendJson(post.api, { props: { postId: '1' } })
  await frame.locator('h1[data-post="1"]').waitFor()
  // Without a value for the param, Element explains how to choose one.
  await sendJson(post.api, { unsetProps: ['postId'] })
  await frame.getByRole('heading', { name: 'Choose a value for postId' }).waitFor()
  // Leave the old Vite client before removing its entry triggers a full reload.
  await page.goto('about:blank')
  await post.stop()

  // A plain component that uses <Link> and router hooks gets a memory router at '/'.
  const nav = await startAttached(t, project, ['src/components/Nav.tsx', '--server', origin])
  await page.goto(nav.url)
  await frame.locator('nav[data-path="/"]').waitFor()
  assert.equal(await frame.getByRole('link', { name: 'Home' }).getAttribute('data-active'), 'yes')
  assert.equal(await frame.getByRole('link', { name: 'Second' }).getAttribute('href'), '/posts/2')
  await frame.getByRole('link', { name: 'Second' }).click()
  await frame.locator('nav[data-path="/posts/2"]').waitFor()
  await page.goto('about:blank')
  await nav.stop()

  // The layout route renders at its own URL.
  const layout = await startAttached(t, project, ['src/routes/posts.tsx', '--server', origin])
  await page.goto(layout.url)
  await frame.getByTestId('posts-layout').waitFor()
  await frame.getByRole('link', { name: 'One' }).click()
  await frame.locator('h1[data-post="1"]').waitFor()
  await page.goto('about:blank')
  await layout.stop()
  await app.close()
  assert.deepEqual((await readdir(project)).filter((name) => name.startsWith('element-preview-')), [])
})

test('proxies a dev server whose server renderer answers every HTML request', { timeout: 60000 }, async (t) => {
  const project = await makeTempDir(t, 'element-tanstack-proxy-')
  await linkDeps(project, viteDeps)
  await writeFiles(project, {
    ...appFiles,
    'package.json': '{"name":"start-app","private":true,"type":"module","devDependencies":{"vite":"*","@tanstack/react-router":"*"}}',
    // Like TanStack Start: appType custom, and a final middleware that renders the app for every request
    // Vite itself doesn't serve, plus a same-origin endpoint standing in for server functions.
    'vite.config.mjs': `
      import react from '@vitejs/plugin-react'
      export default {
        appType: 'custom', logLevel: 'error', server: { host: '127.0.0.1' },
        plugins: [react(), { name: 'ssr', configureServer(server) {
          return () => server.middlewares.use((req, res) => {
            if (req.url === '/_serverFn/time') return res.end(JSON.stringify({ from: 'server' }))
            res.setHeader('Content-Type', 'text/html')
            res.statusCode = 404
            res.end('<!doctype html><p>Not Found</p>')
          })
        } }],
      }
    `,
    'src/components/ServerValue.tsx': `
      import { useEffect, useState } from 'react'
      export function ServerValue() {
        const [value, setValue] = useState('loading')
        useEffect(() => { fetch('/_serverFn/time').then((r) => r.json()).then((data) => setValue(data.from)) }, [])
        return <output data-value={value}>{value}</output>
      }
    `,
  })
  const { app, origin } = await startVite(t, project, { root: project, server: { port: 0 } })

  const preview = await startAttached(t, project, ['src/components/ServerValue.tsx', '--server', origin])
  assert.notEqual(new URL(preview.url).origin, origin)
  const page = await newPage(t)
  const connected = page.waitForEvent('console', { predicate: (message) => message.text().includes('[vite] connected') })
  await page.goto(preview.url)
  const frame = frameOf(page)
  await frame.locator('output[data-value="server"]').waitFor()
  // Vite's HMR WebSocket goes through the proxy too.
  await connected

  const route = await startAttached(t, project, ['src/routes/posts.$postId.tsx', '--server', origin, '--props', '{"postId":"2"}'])
  await page.goto(route.url)
  await frame.locator('h1[data-post="2"]', { hasText: 'Second post' }).waitFor()
  await route.stop()
  await app.close()
})

test('standalone previews of TanStack Start files explain server functions', { timeout: 60000 }, async (t) => {
  const project = await makeTempDir(t, 'show-element-tanstack-start-')
  await linkDeps(project, ['react', 'react-dom', '@tanstack/react-router'])
  // @tanstack/react-start isn't installed: standalone previews never load its server runtime.
  await writeFiles(project, {
    ...appFiles,
    'package.json': '{"name":"start-app","private":true,"type":"module","dependencies":{"@tanstack/react-start":"*","@tanstack/react-router":"*"}}',
    'src/server.ts': `
      import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'
      export const getGreeting = createServerFn({ method: 'GET' }).validator((name: string) => name).handler(async () => 'hi')
      export const where = createIsomorphicFn().client(() => 'client').server(() => 'server')
    `,
    'src/routes/index.tsx': `
      import { createFileRoute } from '@tanstack/react-router'
      import { getGreeting, where } from '../server'
      export const Route = createFileRoute('/')({ loader: () => getGreeting({ data: 'x' }), component: Home })
      function Home() { return <h1>{Route.useLoaderData()} from {where()}</h1> }
    `,
  })
  const preview = await startCli(t, project, ['src/routes/index.tsx'])
  const page = await newPage(t)
  await page.goto(preview.url)
  const frame = frameOf(page)
  await frame.getByRole('heading', { name: 'A server function only runs on the server' }).waitFor()
  await frame.getByText(/Attached previews call real server functions/).waitFor()
  assert.match(await frame.locator('[data-show-element-error-message]').innerText(), /TanStack Start.*--server <dev-server-url>/)
})
