import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, freePort, makeReactProject, sendJson, startAttached, startCli, startVite, writeFiles } from './helpers.mjs'

const newPage = browserPages()

// Small project-owned contexts exercise Vite module identity without installing NextAuth or React Query.
const files = {
  'node_modules/next-auth/package.json': '{"name":"next-auth","exports":{"./react":"./react.js"}}',
  'node_modules/next-auth/react.js': `
    import { createContext, useContext } from 'react'
    // NextAuth reads environment settings before a component can call useSession.
    export const baseUrl = process.env.NEXTAUTH_URL
    export const SessionContext = createContext()
    export function useSession() {
      const value = useContext(SessionContext)
      if (!value) throw Error('[next-auth]: \`useSession\` must be wrapped in a <SessionProvider />')
      return value
    }
  `,
  'node_modules/@tanstack/react-query/package.json': '{"name":"@tanstack/react-query","main":"index.js"}',
  'node_modules/@tanstack/react-query/index.js': `
    import { createContext, createElement, useContext } from 'react'
    const context = createContext()
    export class QueryClient {
      constructor(options) { this.queries = options.defaultOptions.queries }
      data = new Map()
      setQueryData(key, value) { this.data.set(JSON.stringify(key), value) }
      defaults = new Map()
      setQueryDefaults(key, value) { this.defaults.set(JSON.stringify(key), value) }
    }
    export const QueryClientProvider = ({client, children}) => createElement(context.Provider, {value: client}, children)
    export function useQueryClient() {
      const client = useContext(context)
      if (!client) throw Error('No QueryClient set, use QueryClientProvider to set one')
      return client
    }
  `,
  'Card.tsx': `
    import { useSession } from 'next-auth/react'
    import { useQueryClient } from '@tanstack/react-query'
    export default function Card({fail}) {
      const { status } = useSession()
      const client = useQueryClient()
      if (fail) throw Error('No QueryClient set, use QueryClientProvider to set one')
      return <div data-testid="card">{status}|{String(client.queries.enabled)}</div>
    }
  `,
}

async function report(api, status) {
  for (let i = 0; i < 100; i++) {
    const result = await (await fetch(api + '/render')).json()
    if (result.status === status) return result
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('Expected ' + status + ', received ' + await (await fetch(api + '/render')).text())
}

test('a browser recovers both missing providers and reports only the current revision', { timeout: 60000 }, async t => {
  const app = await makeReactProject(t, 'element-providers-', 'providers', files)
  const { api, url } = await startCli(t, app, ['Card.tsx', '--port', String(await freePort())], { withApi: true })
  assert.equal((await (await fetch(api + '/render')).json()).status, 'pending')
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  assert.equal(await frame.getByTestId('card').textContent(), 'unauthenticated|false')
  assert.deepEqual(await report(api, 'rendered'), {
    revision: 0, status: 'rendered', error: null, providers: ['SessionProvider', 'QueryClientProvider'],
  })

  // A repeated diagnostic after the provider was added must surface instead of retrying forever.
  await sendJson(api, { props: { fail: true } })
  await frame.getByRole('alert').waitFor()
  const failed = await report(api, 'error')
  assert.match(failed.error.message, /No QueryClient/)
  assert.equal(failed.revision, 1)
  await sendJson(api + '/render', { revision: 0, error: null }, 'POST')
  assert.deepEqual(await (await fetch(api + '/render')).json(), failed)

  await sendJson(api, { props: { fail: false } })
  assert.equal((await report(api, 'rendered')).revision, 2)
})

test('attached Vite previews preserve a configured session while supplying the query client', { timeout: 60000 }, async t => {
  const app = await makeReactProject(t, 'element-wrapper-', 'providers', {
    ...files,
    'vite.config.mjs': `export default { esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: ${await freePort()} } }`,
    'element.config.tsx': `
      import { SessionContext } from 'next-auth/react'
      export default { wrapper: ({children}) =>
        <SessionContext.Provider value={{status: 'authenticated'}}>{children}</SessionContext.Provider> }
    `,
  })
  const { origin } = await startVite(t, app, { root: app, logLevel: 'error' })
  const { api, url } = await startAttached(t, app, ['Card.tsx', '--server', origin])
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  assert.equal(await frame.getByTestId('card').textContent(), 'authenticated|false')
  assert.deepEqual((await report(api, 'rendered')).providers, ['QueryClientProvider'])
})

test('standalone NextAuth v4 wrappers can load a signed-out session without an app server', async t => {
  const app = await makeReactProject(t, 'element-next-session-', 'next-session', {
    'package.json': '{"name":"web","dependencies":{"next":"*","react":"*","react-dom":"*","next-auth":"^4"}}',
    'node_modules/next-auth/package.json': '{"name":"next-auth","version":"4.24.15","main":"index.js"}',
    'node_modules/next-auth/index.js': 'module.exports = {}',
    'Card.tsx': 'export default function Card() { return null }',
  })
  const { url } = await startCli(t, app, ['Card.tsx', '--port', String(await freePort())])
  const endpoint = new URL('/api/auth/session', url)
  const response = await fetch(endpoint)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), {})
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 404)
  assert.equal((await fetch(new URL('/api/auth/signin', url))).status, 404)
})

test('auth can be mocked from the CLI, Stage and session API, then restored to the project', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-auth-', 'auth', {
    ...files,
    'auth.ts': "import {createContext} from 'react'; export const AuthContext = createContext(null)",
    'element.config.tsx': `
      import { AuthContext } from './auth'
      import { SessionContext } from 'next-auth/react'
      const project = { status: 'project', data: null }
      export default {
        auth: {
          context: AuthContext,
          session: { user: { name: 'Casey', role: 'admin' } },
          sessions: { 'Workspace guest': { user: { name: 'Jesse', role: 'guest' } } },
        },
        wrapper: ({children, auth}) => <div data-mode={auth?.status ?? 'project'}>
          <SessionContext.Provider value={project}>
            <AuthContext.Provider value={project}>{children}</AuthContext.Provider>
          </SessionContext.Provider>
        </div>
      }
    `,
    'User.tsx': `
      import { useContext, useState } from 'react'
      import { useSession } from 'next-auth/react'
      import { AuthContext } from './auth'
      export default function User() {
        const app = useContext(AuthContext)
        const session = useSession()
        const [count,set] = useState(0)
        return <button onClick={()=>set(count+1)}>{app.status}|{session.status}|{session.data?.user.name ?? '-'}|{app.data?.user.role ?? '-'}|{count}</button>
      }
    `,
  })
  const { api, url } = await startCli(t, app, ['User.tsx', '--auth', 'signed-in', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  const expect = label => frame.getByRole('button', { name: label, exact: true }).waitFor({ timeout: 5000 })
  await expect('authenticated|authenticated|Casey|admin|0')
  await frame.getByRole('button').click()
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('button', { name: 'Auth: Signed in' }).click()
  await page.getByRole('menuitemradio', { name: 'Workspace guest' }).click()
  await expect('authenticated|authenticated|Jesse|guest|1')
  const snapshot = await (await fetch(api)).json()
  assert.equal(snapshot.stage.auth, 'session:Workspace guest')
  assert.ok(!JSON.stringify(snapshot).includes('Jesse'))
  await page.getByRole('button', { name: 'Auth: Workspace guest' }).click()
  await page.getByRole('menuitemradio', { name: 'Loading' }).click()
  await expect('loading|loading|-|-|1')
  assert.equal((await (await fetch(api)).json()).stage.auth, 'loading')
  await sendJson(api, { stage: { auth: 'signed-out' } })
  await expect('unauthenticated|unauthenticated|-|-|1')
  assert.equal((await sendJson(api, { stage: { auth: 'bad' } })).status, 400)
  await page.getByRole('button', { name: 'Reset stage', exact: true }).click()
  await expect('project|project|-|-|0')
  await sendJson(api, { stage: { auth: 'session:missing' } })
  await frame.getByRole('alert').getByText('No session fixture for “missing”').waitFor({ timeout: 5000 })
  await sendJson(api, { stage: { auth: 'session:Workspace guest' } })
  await expect('authenticated|authenticated|Jesse|guest|0')
  assert.equal((await sendJson(api, { stage: { auth: 'session:' } })).status, 400)
})

test('compare changes the auth package and NextAuth together across variants', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-compare-auth-', 'auth', {
    ...files,
    'node_modules/@example/auth/package.json': '{"name":"@example/auth","main":"index.js"}',
    'node_modules/@example/auth/index.js': `import {createContext} from 'react'
      export const AuthContext = createContext(null)`,
    'element.config.tsx': `export default { auth: { sessions: { Admin: { user: { email: 'admin@example.com' } } } } }`,
    'Users.tsx': `import {useContext} from 'react'
      import {AuthContext} from '@example/auth'
      import {useSession} from 'next-auth/react'
      function User(){const a=useContext(AuthContext); const b=useSession()
        return <p>{a.status}|{b.status}|{b.data?.user?.email ?? '-'}</p>}
      export const First = () => <User />
      export const Second = () => <User />`,
  })
  const run = await startCli(t, app, ['compare', 'Users.tsx', '--auth-context', '@example/auth', '--auth', 'signed-out', '--port', String(await freePort())], { withApi: true, stream: 'stderr' })
  const page = await newPage(t)
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto(run.url)
  const frame = name => page.frameLocator('iframe[title="Variant ' + name + '"]')
  const check = async text => {
    for (const name of ['First', 'Second']) await frame(name).getByText(text, { exact: true }).waitFor({ timeout: 5000 })
  }
  await check('unauthenticated|unauthenticated|-')
  await page.getByRole('combobox', { name: 'Mock auth' }).selectOption('signed-in')
  await check('authenticated|authenticated|sam@example.com')
  await page.getByRole('combobox', { name: 'Mock auth' }).selectOption('session:Admin')
  await check('authenticated|authenticated|admin@example.com')
  await writeFiles(app, {
    'element.config.tsx': `export default {auth: {sessions: {
      Admin: {user: {email: 'updated@example.com'}}, Reviewer: {user: {email: 'review@example.com'}}
    }}}`,
  })
  await check('authenticated|authenticated|updated@example.com')
  for (const control of ['.cmp-head', '.cmp-view']) {
    await page.locator(control + ' option[value="session:Reviewer"]').waitFor({ state: 'attached', timeout: 5000 })
  }
  await page.locator('.cmp-board[data-id="First"] .cmp-cover').click()
  const auth = page.getByRole('combobox', { name: 'Mock auth' })
  assert.equal(await auth.inputValue(), 'session:Admin')
  await page.locator('.cmp-view .cmp-auth span').filter({ hasText: 'Admin' }).waitFor({ timeout: 3000 })
  await auth.selectOption('loading')
  await frame('First').getByText('loading|loading|-').waitFor({ timeout: 5000 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await auth.selectOption('session:Admin')
  await frame('First').getByText('authenticated|authenticated|updated@example.com').waitFor({ timeout: 5000 })
  const waiting = fetch(run.api + '/choice?wait=10').then(r => r.json())
  await page.getByRole('radio', { name: 'First' }).click()
  await page.locator('.cmp-submit').click()
  const answer = await waiting
  assert.equal(answer.viewing.auth, 'session:Admin')
  assert.doesNotMatch(JSON.stringify(answer), /@example.com/)
})

test('an old session load cannot restore a signed-in user after switching back to the project', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-auth-late-', 'auth', {
    ...files,
    'element.config.tsx': `export default {
      auth: { sessions: { Admin: { user: { name: 'Alex' } } } },
      wrapper: ({children, auth}) => <div data-testid="identity">{auth?.data?.user?.name ?? auth?.status ?? 'Project'}{children}</div>
    }`,
    'Empty.tsx': 'export default function Empty(){return null}',
  })
  const { api, url } = await startCli(t, app, ['Empty.tsx', '--auth', 'session:Admin', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(/next-auth.*react.*\.js/, async route => {
    started.resolve()
    await release.promise
    await route.continue()
  })
  await page.goto(url, { waitUntil: 'commit' })
  await started.promise
  const loaded = page.waitForResponse(/next-auth.*react.*\.js/, { timeout: 5000 })
  const identity = page.frameLocator('iframe[title="Component preview"]').getByTestId('identity')
  try {
    await sendJson(api, { stage: { auth: 'auto' } })
    await identity.filter({ hasText: 'Project' }).waitFor({ timeout: 5000 })
  } finally {
    release.resolve()
  }
  await (await loaded).finished()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await identity.textContent(), 'Project')
  await sendJson(api, { stage: { auth: 'session:Admin' } })
  await identity.filter({ hasText: 'Alex' }).waitFor({ timeout: 5000 })
})

test('a mock follows tree navigation and reloads within one tab and one server lifetime', { timeout: 35000 }, async t => {
  const app = await makeReactProject(t, 'element-auth-tree-', 'tree-users', {
    'element.config.tsx': `export default {
      auth: { sessions: { Reviewer: { user: { name: 'Private fixture name' } } } },
      wrapper: ({children, auth}) => <div>{children} | {auth?.data?.user?.name ?? auth?.status ?? 'Project'}</div>
    }`,
    'First.tsx': 'export default function First(){return <span>First</span>}',
    'Second.tsx': 'export default function Second(){return <span>Second</span>}',
  })
  const port = String(await freePort())
  const start = () => startCli(t, app, ['.', '--port', port, '--auth', 'signed-out'])
  const server = await start()
  const page = await newPage(t)
  const at = (tab, file, user) => tab.frameLocator('iframe[title="Component preview"]').getByText(file + ' | ' + user, { exact: true }).waitFor({ timeout: 4000 })
  const controls = page.getByRole('button', { name: 'Element controls', exact: true })
  await page.goto(server.url)
  await page.getByRole('link', { name: 'First.tsx' }).click()
  await at(page, 'First', 'unauthenticated')
  await controls.click()
  await page.getByRole('button', { name: 'Auth: Signed out' }).click()
  await page.getByRole('menuitemradio', { name: 'Reviewer' }).click()
  await at(page, 'First', 'Private fixture name')
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Second.tsx' }).click()
  await at(page, 'Second', 'Private fixture name')
  await page.reload()
  await at(page, 'Second', 'Private fixture name')
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])), /Private fixture name/)
  const second = await page.context().newPage()
  await second.goto(page.url())
  await at(second, 'Second', 'unauthenticated')
  await second.close()
  await controls.click()
  await page.getByRole('button', { name: 'Reset stage', exact: true }).click()
  await at(page, 'Second', 'Project')
  await page.reload()
  await at(page, 'Second', 'Project')
  const url = page.url()
  await page.goto('about:blank')
  await server.stop()
  await start()
  await page.goto(url)
  await at(page, 'Second', 'unauthenticated')
})

test('auth.remountOnChange isolates late account responses without reloading the frame', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-auth-reset-', 'auth', {
    ...files,
    'element.config.tsx': `
      import { useState } from 'react'
      export default {
        auth: { remountOnChange: true, sessions: { Guest: { user: { name: 'Guest' } } } },
        wrapper: function Wrapper({children, auth}) {
          const [owner] = useState(auth.data.user.name)
          return <section data-testid="owner">{owner}{children}</section>
        }
      }
    `,
    'Profile.tsx': `
      import { useState, useEffect } from 'react'
      import { useSession } from 'next-auth/react'
      import { useQueryClient } from '@tanstack/react-query'
      export default function Profile() {
        const name = useSession().data.user.name
        const client = useQueryClient()
        client.owner ??= name
        const [result, setResult] = useState('pending')
        const [clicks, count] = useState(0)
        useEffect(() => {
          fetch('/account/' + name).then(r => r.text()).then(text => {
            setResult(text)
            window.lastResult = text
          })
        }, [name])
        return <button data-client={client.owner} onClick={() => count(clicks + 1)}>{result}:{clicks}</button>
      }
    `,
  })
  const { api, url } = await startCli(t, app, ['Profile.tsx', '--auth', 'signed-in'], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const old = Promise.withResolvers()
  await page.route('**/account/*', route => {
    if (route.request().url().endsWith('/Guest')) return route.fulfill({ body: 'guest' })
    old.resolve(route)
  })
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', { name: 'pending:0' }).click()
  assert.equal(await frame.getByRole('button').getAttribute('data-client'), 'Sam Rivera')
  const delayed = await old.promise
  await sendJson(api, { stage: { auth: 'session:Guest' } })
  await frame.getByRole('button', { name: /^guest:/ }).waitFor()
  await delayed.fulfill({ body: 'private' })
  await page.waitForFunction(() => document.querySelector('iframe').contentWindow.lastResult === 'private')
  await frame.getByRole('button').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  assert.equal(await frame.getByTestId('owner').textContent(), 'Guestguest:0')
  assert.equal(await frame.getByRole('button').getAttribute('data-client'), 'Guest')
  await frame.getByRole('button').click()
  await sendJson(api, { stage: { theme: 'dark' } })
  await frame.locator('html.dark').waitFor()
  assert.equal(await frame.getByRole('button').textContent(), 'guest:1')
})

test('an open Auth menu follows live edits to named sessions', { timeout: 30000 }, async t => {
  const config = (role, user) => ({
    'element.config.tsx': `export default {auth: {sessions: {
      Member: {user: {name: '${user}'}}, ${role}: {user: {name: '${role}'}}
    }}}`,
  })
  const app = await makeReactProject(t, 'element-auth-edit-', 'auth', {
    ...files,
    ...config('Guest', 'First'),
    'Profile.tsx': `import {useSession} from 'next-auth/react'
      export default function Profile() { return <p>{useSession().data?.user.name}</p> }`,
  })
  const { url, api } = await startCli(t, app, ['Profile.tsx', '--auth', 'session:Member'], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('First').waitFor()
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('button', { name: 'Auth: Member' }).click()
  const option = name => page.getByRole('menuitemradio', { name, exact: true })
  await option('Guest').waitFor()
  await page.keyboard.press('ArrowUp')
  assert.equal(await option('Loading').evaluate(el => el === document.activeElement), true)
  await writeFiles(app, config('Editor', 'Second'))
  await frame.getByText('Second').waitFor()
  await option('Editor').waitFor()
  assert.equal(await option('Guest').count(), 0)
  assert.equal(await option('Loading').evaluate(el => el === document.activeElement), true)
  assert.equal(await option('Member').getAttribute('aria-checked'), 'true')
  await sendJson(api, { stage: { auth: 'session:Editor' } })
  await frame.getByText('Editor').waitFor()
  assert.equal(await option('Editor').getAttribute('aria-checked'), 'true')
  assert.equal(await option('Member').getAttribute('aria-checked'), 'false')
  assert.equal(await option('Loading').evaluate(el => el === document.activeElement), true)
  await option('Member').click()
  await frame.getByText('Second').waitFor()
})

test('Remount retries pending and rejected lazy auth imports and reuses successful ones', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-session-retry-', 'auth', {
    ...files,
    'Profile.tsx': `export default function Profile({label}) {
      return <p>{label}</p>
    }`,
  })
  const { url, api } = await startCli(t, app, ['Profile.tsx', '--auth', 'signed-in'], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  let attempts = 0
  const started = Promise.withResolvers()
  await page.route(/next-auth.*react.*\.js/, route => {
    attempts++
    if (attempts === 1) return started.resolve()
    if (attempts === 2 || attempts === 3) return route.fulfill({ contentType: 'text/javascript', body: `throw new Error('Temporary session import failure ${attempts}')` })
    return route.continue()
  })
  await page.goto(url, { waitUntil: 'commit' })
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await started.promise
  await sendJson(api, { props: { label: 'Kept' } })
  await frame.getByRole('status').getByText('Waiting for next-auth/react…').waitFor()
  assert.equal((await (await fetch(api + '/render')).json()).status, 'pending')
  await page.keyboard.press('r')
  await frame.getByText(/Temporary session import failure/).first().waitFor()
  const retry = frame.getByRole('button', { name: 'Retry session' })
  await retry.click()
  await frame.getByText(/Temporary session import failure 3/).first().waitFor()
  await retry.press('r')
  await frame.getByText('Kept').waitFor()
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('button', { name: 'Remount', exact: true }).click()
  await sendJson(api, { props: { label: 'Updated' } })
  await frame.getByText('Updated').waitFor()
  assert.equal(attempts, 4)
})

test('opt-in tRPC fallback isolates auth caches, shares the query client and rejects network calls', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-trpc-', 'rpc', {
    ...files,
    'node_modules/@example/api/package.json': '{"name":"@example/api","main":"index.js"}',
    'node_modules/@example/api/index.js': `
      import { createContext, createElement, useContext } from 'react'
      const context = createContext(null)
      export const TRPCProvider = ({ queryClient, trpcClient, children }) =>
        createElement(context.Provider, {value:{queryClient,trpcClient}}, children)
      export function useTRPCClient() {
        const value = useContext(context)
        if (!value) throw Error('useTRPCClient() can only be used inside of a <TRPCProvider>')
        return value
      }`,
    'node_modules/@trpc/client/package.json': '{"name":"@trpc/client","main":"index.js"}',
    'node_modules/@trpc/client/index.js': `
      export const httpLink = ({url, fetch: request = fetch}) => (path,method) => request(url+'/'+path+'?input=1',{method})
      export const createTRPCClient = ({links}) => ({
        save: () => links[0]('book.get','POST'),
        read: async path => (await (await links[0](path,'GET')).json()).result.data,
      })`,
    'Widget.tsx': `
      import {useState} from 'react'
      import {useQueryClient} from '@tanstack/react-query'
      import {useSession} from 'next-auth/react'
      import {useTRPCClient} from '@example/api'
      export default function Widget({label}) {
        const query = useQueryClient()
        const {queryClient,trpcClient} = useTRPCClient()
        const {status} = useSession()
        const [message, set] = useState('idle')
        window.client = trpcClient
        window.defaults = type => query.defaults.get(JSON.stringify([['book','get'],{type}]))?.initialData()
        query.owner ??= status
        if (query !== queryClient || query.queries.enabled !== false) throw Error('wrong query cache')
        return <button onClick={()=>trpcClient.save().catch(e=>set(e.message))}>{label} {query.owner} {message}</button>
      }`,
  })
  const { api, url } = await startCli(t, app, ['Widget.tsx', '--auth', 'signed-in', '--trpc-context', '@example/api'], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  let requests = 0
  let documents = 0
  page.on('request', request => {
    if (request.url().includes('/api/trpc')) requests++
    if (request.isNavigationRequest() && request.url().includes('show-element-frame')) documents++
  })
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', { name: 'authenticated idle' }).click()
  await frame.getByText(/preview tRPC client is offline/).waitFor()
  assert.equal(requests, 0)
  assert.deepEqual((await report(api, 'rendered')).providers, ['QueryClientProvider', 'TRPCProvider'])
  await sendJson(api, { props: { label: 'Widget' } })
  await frame.getByText(/Widget authenticated .*offline/).waitFor()
  await sendJson(api, { stage: { auth: 'signed-out' } })
  await frame.getByRole('button', { name: 'Widget unauthenticated idle' }).waitFor()
  await sendJson(api,{props:{$showElementQueries:{'book.get':{title:'Dune'}}}})
  const body = frame.locator('body')
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.defaults?.('query')?.title==='Dune')
  assert.deepEqual(await body.evaluate(async () => {
    const data = window.defaults('query')
    data.title = 'Changed'
    return [
      window.defaults('query'),window.defaults('infinite'),await window.client.read('book.get'),
      await window.client.read('book.other').catch(()=>false),
      await window.client.save().catch(()=>false),
    ]
  }),[{title:'Dune'},{pages:[{title:'Dune'}],pageParams:[null]},{title:'Dune'},false,false])
  const stamp = '2026-01-15T12:00:00.000Z'
  await sendJson(api,{props:{$showElementQueries:{'book.get':{dates:[{$showElement:{date:stamp}},stamp]}}}})
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.defaults('query')?.dates)
  assert.deepEqual(await body.evaluate(async () => {
    const [date, text] = window.defaults('query').dates
    date.setTime(0)
    return [text,window.defaults('infinite').pages[0].dates[0].toISOString(),(await window.client.read('book.get')).dates[0]]
  }),[stamp,stamp,stamp])
  await sendJson(api,{props:{
    $showElementQueries:{$showElement:{byAuth:{'signed-in':{'book.get':{title:'Private'}}}}},
    $showElementMutations:{$showElement:{byAuth:{'signed-in':{'book.get':{saved:true}}}}},
  }})
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.defaults('query')===undefined)
  await sendJson(api,{stage:{auth:'signed-in'}})
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.defaults('query')?.title==='Private')
  assert.deepEqual(await body.evaluate(async () => (await window.client.save()).json()), {result:{data:{saved:true}}})
  assert.deepEqual(await body.evaluate(()=>window.client.read('book.get')), {title:'Private'})
  await sendJson(api,{stage:{auth:'signed-out'}})
  await frame.getByRole('button', { name: 'Widget unauthenticated idle' }).waitFor()
  assert.equal(await body.evaluate(()=>window.client.read('book.get').catch(()=>false)), false)
  assert.equal(await body.evaluate(()=>window.client.save().catch(()=>false)), false)
  assert.equal(requests,0)
  assert.equal(documents,1, 'loading the provider must preserve the live frame')
})

for (const attached of [false, true]) {
  test('local providers load on demand inside the wrapper and recover nested hooks ' + (attached ? 'on attached Vite' : 'standalone'), {timeout: 45000}, async t => {
    const app = await makeReactProject(t, 'element-local-context-', 'local-context', {
      ...(attached ? { 'vite.config.mjs': `export default { esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: ${await freePort()} } }`, } : {}),
      'contexts.ts': `
        import { createContext } from 'react'
        export const Theme = createContext('missing')
        export const Shelf = createContext(null)
        export const Library = createContext(null)
      `,
      'element.config.tsx': `
        import React from 'react'
        import { Theme } from './contexts'
        export default { wrapper: ({ children }) => <Theme.Provider value="blue">{children}</Theme.Provider> }
      `,
      'providers/shelf.tsx': `
        import React, { useContext } from 'react'
        import { Library, Shelf } from '../contexts'
        export function ShelfProvider({children}) {
          const library = useContext(Library)
          if (!library) throw Error('Could not find LibraryProvider context; You need to wrap the part of your app that calls useLibrary() in a <LibraryProvider> provider.')
          return <Shelf.Provider value={library + ' shelf'}>{children}</Shelf.Provider>
        }
      `,
      'providers/unused.tsx': `
        window.unusedLoaded = true
        export function UnusedProvider({children}) { return children }
      `,
      'library.tsx': `
        import React, { useContext } from 'react'
        import { Library, Theme } from './contexts'
        export default function Root({children, suffix}) {
          return <Library.Provider value={useContext(Theme) + suffix}>{children}</Library.Provider>
        }
      `,
      'Book.tsx': `
        import React, { useContext } from 'react'
        import { Shelf } from './contexts'
        export default function Book({fail}) {
          const shelf = useContext(Shelf)
          if (fail === 'other') throw Error('UnusedProvider must be repaired')
          if (!shelf || fail) throw Error('useShelf must be used within <ShelfProvider>')
          return <p>{shelf}</p>
        }
      `,
    })
    const args = ['Book.tsx', '--providers', 'providers', '--providers', 'LibraryProvider=library.tsx#default', '--providers', 'LibraryProvider={"suffix":" oak"}']
    const { api, url } = attached
      ? await startAttached(t, app, [...args, '--server', (await startVite(t, app, {root:app,logLevel:'error'})).origin])
      : await startCli(t, app, args, {withApi:true})
    const page = await newPage(t)
    page.setDefaultTimeout(8000)
    await page.goto(url)
    const frame = page.frameLocator('iframe')
    await frame.getByText('blue oak shelf').waitFor()
    assert.deepEqual((await report(api,'rendered')).providers, ['ShelfProvider','LibraryProvider'])
    await sendJson(api,{props:{fail:true}})
    assert.match((await report(api,'error')).error.message,/useShelf/)
    await sendJson(api,{props:{fail:'other'}})
    assert.match((await report(api,'error')).error.message,/repaired/)
    assert.equal(await frame.locator('body').evaluate(() => window.unusedLoaded),undefined)
  })
}

test('provider discovery rejects ambiguous bindings and paths outside the project', async t => {
  const { tsImport } = await import('tsx/esm/api')
  const { projectProviders } = await tsImport('../engine/providers.ts', import.meta.url)
  const app = await makeReactProject(t, 'element-discovery-', 'provider-discovery', {
    'ui/one.tsx': 'export function AreaProvider() {}',
    'ui/two.tsx': 'export function AreaProvider() {}',
    'ui/types.d.ts': 'export function TypeProvider(): void',
    'ui/two.test.ts': 'export function TestProvider() {}',
  })
  await assert.rejects(projectProviders(app, ['ui']), /Multiple exports named AreaProvider/)
  await assert.rejects(projectProviders(app, ['..']), /inside the project/)
  const entries = await projectProviders(app, ['ui','AreaProvider=ui/two.tsx#AreaProvider'])
  assert.deepEqual(entries.map(entry => entry.name), ['AreaProvider'])
  assert.ok(entries[0].file.endsWith('two.tsx'))
  await assert.rejects(projectProviders(app,['AreaProvider={}']), /No --providers module/)
  await assert.rejects(projectProviders(app,['AreaProvider={"children":1}']), /Reserved/)
  await assert.rejects(projectProviders(app,['AreaProvider={oops}']), /Invalid/)
  const [pkg] = await projectProviders(app,['AreaProvider={"value":{"items":[]}}','AreaProvider=npm:@app/ui/context#Region'])
  assert.deepEqual(pkg,{name:'AreaProvider',package:'@app/ui/context',binding:'Region',props:{value:{items:[]}}})
})

test('editor, drag, form and primitive fallbacks use the project hook contexts and keep edits', {timeout:45000}, async t => {
  const packages = {}
  const fixture = (id, code, subpath = '.') => {
    packages['node_modules/' + id + '/package.json'] = JSON.stringify({name:id, type:'module', exports:{[subpath]:'./index.js'}})
    packages['node_modules/' + id + '/index.js'] = `
      import { createContext, useContext, useState } from 'react'
      const context = createContext(null)
      export const useValue = () => useContext(context)
      ${code}
    `
  }
  fixture('platejs', `
    export const usePlateEditor = options => useState(() => ({ name: options?.value[0].children[0].text ?? 'draft',
      tf:{ select: range => document.body.dataset.selection = String(range.focus.offset) } }))[0]
    export const PlateContent = () => React.createElement('span',null,useValue().name)
    export const Plate = ({editor, children}) => React.createElement(context.Provider, {value:editor}, children)
    import React from 'react'
  `, './react')
  fixture('sonner', `
    export function toast(text) {
      const el = document.createElement('aside')
      el.textContent = text
      document.body.append(el)
      return el
    }
    toast.dismiss = el => el.remove()
  `)
  fixture('@dnd-kit/core', `
    import React from 'react'
    export const DndContext = ({children}) => React.createElement(context.Provider, {value:true}, children)
  `)
  fixture('react-hook-form', `
    import React from 'react'
    export const useForm = () => ({control:useState('initial')})
    export const FormProvider = ({control,children}) => React.createElement(context.Provider,{value:control},children)
  `)
  fixture('radix-ui', `
    import React from 'react'
    export const Dialog = {Root: ({defaultOpen,children}) => React.createElement(context.Provider,{value:defaultOpen},children)}
  `)
  const app = await makeReactProject(t, 'element-library-fallbacks-', 'library-fallbacks', {
    ...packages,
    'Supplied.tsx': `
      import { useValue as useEditor } from 'platejs/react'
      import { useValue as useControl } from 'react-hook-form'
      export default function Supplied({form,editor,suffix=''}) {
        const context = useEditor()
        const control = useControl()
        if (!editor || !form) return <p>Waiting</p>
        if (editor !== context || form.control !== control) throw Error('Mismatched context')
        return <button onClick={()=>form.control[1]('edited')}>{editor.name} {control[0]}{suffix}</button>
      }
    `,
    'Demo.tsx': `
      import { useValue as editor } from 'platejs/react'
      import { useValue as drag } from '@dnd-kit/core'
      import { useValue as form } from 'react-hook-form'
      import { useValue as dialog } from 'radix-ui'
      export default function Demo({suffix = ''}) {
        const e = editor(), d = drag(), f = form(), open = dialog()
        if (!e) throw Error('Plate hooks must be used inside a Plate or PlateController')
        if (!d) throw Error('useDndMonitor must be used within a children of <DndContext>')
        if (!f) throw TypeError("Cannot destructure property 'control' of 'useFormContext(...)' as it is null.")
        if (!open) throw Error('\`DialogTitle\` must be used within \`Dialog\`')
        return <button onClick={() => f[1]('edited')}>{e.name} {f[0]}{suffix}</button>
      }
    `,
  })
  const {api,url} = await startCli(t,app,['Demo.tsx'],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('draft initial').click({timeout:8000})
  await frame.getByText('draft edited').waitFor()
  assert.deepEqual((await report(api,'rendered')).providers,['Plate','DndContext','FormProvider','Dialog'])
  await sendJson(api,{props:{suffix:'!'}})
  await frame.getByText('draft edited!').waitFor()
  await sendJson(api,{props:{$showElementPlate:{text:'Hello',containerId:'doc'},$showElementToast:'Saved'}})
  await frame.locator('body[data-selection="5"] #doc').getByText('Hello').waitFor()
  await frame.locator('aside').getByText('Saved').waitFor()
  await sendJson(api,{props:{$showElementToast:'Updated'}})
  await frame.locator('aside').getByText('Updated').waitFor()
  assert.equal(await frame.locator('aside').count(),1)
  const supplied = await startCli(t,app,['Supplied.tsx','--props',JSON.stringify({
    form:{$showElement:'sample:form'}, editor:{$showElement:'sample:editor'},
  })],{withApi:true})
  await page.goto(supplied.url)
  await frame.getByText('draft initial').click({timeout:8000})
  await frame.getByText('draft edited').waitFor()
  await sendJson(supplied.api,{props:{suffix:'!'}})
  await frame.getByText('draft edited!').waitFor()
  await sendJson(supplied.api+'/reset',{},'POST')
  await frame.getByText('draft initial!').waitFor()
  const document = text => ({$showElement:{plate:[{type:'p',children:[{text}]}]}})
  await sendJson(supplied.api,{props:{editor:document('Notes')}})
  await frame.getByText('Notes initial!').click()
  await sendJson(supplied.api,{props:{suffix:'?'}})
  await frame.getByText('Notes edited?').waitFor()
  await sendJson(supplied.api,{props:{editor:document('Review')}})
  await frame.getByText('Review initial?').waitFor()
  await sendJson(supplied.api,{props:{editor:{$showElement:{plate:[]}}}})
  assert.equal((await report(supplied.api,'error')).error.title,'Invalid Plate document')
})

test('a new provider can depend on a previously installed one, while cycles stop', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-context-order-', 'context-order', {
    'layers.tsx': `
      import {createContext, useContext} from 'react'
      const A = createContext(false), B = createContext(false)
      export function useA() {
        if (!useContext(A)) throw Error('useA must be used inside AProvider')
      }
      export function useB() {
        if (!useContext(B)) throw Error('useB must be used inside BProvider')
      }
      export function AProvider({children}) {
        if (window.cycle) useB()
        return <A.Provider value={true}>{children}</A.Provider>
      }
      export function BProvider({children}) {
        useA()
        return <B.Provider value={true}>{children}</B.Provider>
      }
    `,
    'Example.tsx': `
      import {useA, useB} from './layers'
      export default function Example() {
        useA()
        useB()
        return <span>Both layers</span>
      }
    `,
  })
  const {api,url} = await startCli(t,app,['Example.tsx','--providers','layers.tsx'],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Both layers').waitFor({timeout:7000})
  assert.deepEqual((await report(api,'rendered')).providers,['BProvider','AProvider'])
  await page.addInitScript(() => { window.cycle = true })
  await page.reload()
  await frame.getByRole('alert').waitFor({timeout:7000})
  assert.match((await report(api,'error')).error.message,/use[AB] must be used/)
})

test('command parts recover only when cmdk itself reads a missing subscription', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-command-', 'command', {
    'node_modules/cmdk/package.json':'{"name":"cmdk","type":"module","main":"index.js"}',
    'node_modules/cmdk/index.js':`
      import {createElement, createContext, useContext} from 'react'
      const ctx = createContext(undefined)
      export const Command = ({children}) => createElement(ctx.Provider, {value:{subscribe:'Ready'}}, children)
      export const Item = () => createElement('p',null,useContext(ctx).subscribe)
    `,
    'Example.tsx': `
      import { Item } from 'cmdk'
      export default function Example({unrelated}) {
        if (unrelated) { const store = undefined; return store.subscribe }
        return <Item />
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Example.tsx','--props','{"unrelated":true}'],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('alert').waitFor({timeout:6000})
  assert.deepEqual((await report(api,'error')).providers,[])
  await sendJson(api,{props:{unrelated:false}})
  await frame.getByText('Ready').waitFor({timeout:6000})
  assert.deepEqual((await report(api,'rendered')).providers,['Command'])
})

test('explicit nested samples preserve identity and leave unwrapped data alone', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-nested-', 'nested', {
    'Example.tsx': `
      import {useRef} from 'react'
      export default function Example({data, lookup, plain, suffix = ''}) {
        const initial = useRef(data.byId)
        const items = lookup()
        return <p>{String(initial.current === data.byId && data.byId instanceof Map)}
          {String(data.tests[0]())}{items.label}{plain.byId.$showElement}{suffix}</p>
      }
    `,
  })
  const plain = {byId:{$showElement:'sample:map'},tests:[{$showElement:'sample:predicate'}]}
  const {url,api} = await startCli(t,app,['Example.tsx','--props',JSON.stringify({
    plain,data:{$showElement:{object:plain}},lookup:{$showElement:{returns:{label:'one'}}},
  })],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('truefalseonesample:map').waitFor({timeout:8000})
  await sendJson(api,{props:{suffix:'!',lookup:{$showElement:{returns:{label:'two'}}}}})
  await frame.getByText('truefalsetwosample:map!').waitFor({timeout:8000})
})

test('same-module parents wrap the selected export and recover from an invalid selection', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-parents-', 'parents', {
    'Menu.tsx': `
      import {createContext, useContext} from 'react'
      const Context = createContext(null)
      export function Menu({children, enabled}) {
        return <Context.Provider value={enabled()}>{children}</Context.Provider>
      }
      export function List({children}) {
        return <section>{String(useContext(Context))}{children}</section>
      }
      export default function Item(props) {
        return '$showElementWrap' in props ? 'leaked' : props.children
      }
    `,
  })
  const parents = [{export:'Menu',props:{enabled:{$showElement:'sample:predicate'}}},{export:'List'}]
  const {url,api} = await startCli(t,app,['Menu.tsx','--props',JSON.stringify({
    children:'Saved', $showElementWrap:parents,
  })],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('falseSaved').waitFor({timeout:8000})
  await sendJson(api,{props:{$showElementWrap:[{export:'Missing'}]}})
  await frame.getByText('Invalid preview wrapper at position 1').waitFor({timeout:8000})
  await sendJson(api,{props:{$showElementWrap:parents,children:'Edited'}})
  await frame.getByText('falseEdited').waitFor({timeout:8000})
})

test('standalone previews skip Jest lifecycle registration only when requested', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-hooks-', 'hooks', {
    'node_modules/@jest/globals/package.json': '{"name":"@jest/globals","main":"index.js"}',
    'node_modules/@jest/globals/index.js': "export const beforeEach = null, afterEach = null; throw Error('Jest environment missing')",
    'helpers.ts': `
      import {beforeEach, afterEach} from '@jest/globals'
      beforeEach(() => { throw Error('should never run') })
      afterEach(() => { throw Error('should never run') })
    `,
    'Card.tsx': `
      import './helpers'
      export default function Card() { return <p>Preview mounted</p> }
    `,
  })
  const original = await startCli(t,app,['Card.tsx'],{withApi:true})
  const page = await newPage(t)
  await page.goto(original.url)
  assert.match((await report(original.api,'error')).error.message,/Jest environment missing/)
  const preview = await startCli(t,app,['Card.tsx','--skip-jest-hooks'],{withApi:true})
  const warnings = []
  page.on('console', msg => { if (msg.text().includes('skipping Jest')) warnings.push(msg.text()) })
  await page.goto(preview.url)
  await page.frameLocator('iframe').getByText('Preview mounted').waitFor({timeout:8000})
  assert.equal(warnings.length,1)
})

test('atom fixtures use a fresh store on reset and reject custom writes', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-atom-', 'atom-fixture', {
    'node_modules/jotai/package.json':'{"name":"jotai","type":"module","exports":"./index.js"}',
    'node_modules/jotai/index.js':`
      import {createContext,useContext} from 'react'
      export const createStore = () => new Map()
      const context = createContext(createStore())
      export const Provider = ({store,children}) => ReactElement(context.Provider,{value:store},children)
      import {createElement as ReactElement} from 'react'
      export const useStore = () => useContext(context)
      const read = () => {}, write = () => {}
      export const atom = (init, custom = write) => ({init, read, write:custom})
    `,
    'atoms.ts':`
      import {atom} from 'jotai'
      export const count = atom(1)
      export const action = atom(0, () => { throw Error('action invoked') })
    `,
    'Counter.tsx':`
      import {useStore} from 'jotai'
      import {count} from './atoms'
      export default function Counter({label,...props}) {
        const store = useStore()
        const value = store.get(count) ?? count.init
        return <button onClick={()=>store.set(count,value+1)}>{label} {value} {Object.keys(props).length}</button>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Counter.tsx','--providers','jotai=atoms.ts','--props',
    JSON.stringify({label:'Count',$showElementAtoms:{count:7}})],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Count 7 0').click()
  await sendJson(api,{props:{label:'Next'}})
  await frame.getByText('Next 8 0').waitFor()
  await sendJson(api+'/reset',{},'POST')
  await frame.getByText('Next 7 0').waitFor()
  await sendJson(api,{props:{$showElementAtoms:{action:1}}})
  assert.match((await report(api,'error')).error.message,/primitive Jotai atom/)
  await sendJson(api,{unsetProps:['$showElementAtoms']})
  await frame.getByText('Next 1 0').waitFor()
})

test('registered companions mount inside a shared wrapper without reaching component props', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-companions-', 'companions', {
    'Context.ts':'import {createContext} from "react"; export const Context=createContext("missing")',
    'Extras.tsx':`
      import {useContext} from 'react'
      import {Context} from './Context'
      export function Group({children,title}) { return <Context.Provider value={title}>{children}</Context.Provider> }
      export function Target({children}) { return <p>{useContext(Context)} {children}</p> }
    `,
    'Widget.tsx':`
      import {useContext} from 'react'
      import {Context} from './Context'
      export default function Widget(props) {return <p>{useContext(Context)} {Object.keys(props).length}</p>}
    `,
  })
  const props = {
    $showElementWrap:[{component:'Wrapper',props:{title:'Shared'}}],
    $showElementSiblings:[{component:'Side',props:{children:'target'}}],
  }
  const {url,api} = await startCli(t,app,['Widget.tsx','--providers','component:Wrapper=Extras.tsx#Group',
    '--providers','component:Side=Extras.tsx#Target','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Shared 0').waitFor()
  await frame.getByText('Shared target').waitFor()
  await sendJson(api,{props:{
    $showElementWrap:[...props.$showElementWrap,{tag:'section'},{component:'Wrapper',props:{title:'Inner'}}],
    $showElementSiblings:[...props.$showElementSiblings,
      {component:'Side',depth:1,props:{children:'anchor'}},
      {component:'Side',depth:0,props:{children:'outside'}},
    ],
  }})
  await frame.locator('section').getByText('Inner 0').waitFor()
  await frame.locator('section').getByText('Inner target').waitFor()
  await frame.getByText('Shared anchor').waitFor()
  assert.equal(await frame.locator('section').getByText('Shared anchor').count(),0)
  await frame.getByText('missing outside').waitFor()
  await sendJson(api,{props:{$showElementSiblings:[{component:'Side',depth:4}]}})
  assert.match((await report(api,'error')).error.message,/whole number from 0 to 3/)
})

test('registered context fixtures follow mock auth and fall back to project defaults', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-contexts-', 'contexts', {
    ...files,
    'node_modules/@example/account/package.json':'{"name":"@example/account","main":"index.js"}',
    'node_modules/@example/account/index.js':'import {createContext} from "react"; export const Account=createContext({name:"Default"})',
    'Profile.tsx': `
      import {useContext} from 'react'
      import {Account} from '@example/account'
      export default function Profile(props) {
        const user = useContext(Account)
        return <p>{user?.name ?? "Guest"} {Object.keys(props).length}</p>
      }
    `,
  })
  const props = {$showElementContexts:{$showElement:{byAuth:{
    'signed-in':{User:{name:'Sam'}}, 'signed-out':{User:null},
  }}}}
  const {url,api} = await startCli(t,app,['Profile.tsx','--providers','context:User=npm:@example/account#Account',
    '--auth','signed-in','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Sam 0').waitFor()
  await sendJson(api,{stage:{auth:'signed-out'}})
  await frame.getByText('Guest 0').waitFor()
  await sendJson(api,{stage:{auth:'auto'}})
  await frame.getByText('Default 0').waitFor()
  await sendJson(api,{props:{$showElementContexts:{Missing:true}}})
  assert.match((await report(api,'error')).error.message,/Register Missing/)
})

test('query cache fixtures seed exact keys and clear on sign out', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-cache-', 'cache', {
    ...files,
    'Account.tsx': `
      import {useQueryClient} from '@tanstack/react-query'
      export default function Account(props) {
        const name = useQueryClient().data.get(JSON.stringify(['account',1]))?.name
        return <p>{name ?? "Empty"} {Object.keys(props).length}</p>
      }
    `,
  })
  const props = {$showElementQueryCache:{$showElement:{byAuth:{
    'signed-in':[{key:['account',1],data:{name:'Sam'}}],
  }}}}
  const {url,api} = await startCli(t,app,['Account.tsx','--auth','signed-in','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Sam 0').waitFor()
  await sendJson(api,{stage:{auth:'signed-out'}})
  await frame.getByText('Empty 0').waitFor()
  await sendJson(api,{props:{$showElementQueryCache:[{key:'broken'}]}})
  assert.match((await report(api,'error')).error.message,/query key array/)
})

test('package wrappers and nested date props use the project runtime', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-package-shell-', 'package-shell', {
    'node_modules/@example/ui/package.json':'{"name":"@example/ui","main":"index.js"}',
    'node_modules/@example/ui/index.js':`
      import {createElement} from 'react'
      export function Shell({children, timestamp}) {
        return createElement('main',null,timestamp.getTime(),children)
      }`,
    'Event.tsx':`
      export default function Event({start,details}) {
        return <p>{start.toISOString()} {details.end.getTime()} {details.invalid.$showElement.date}</p>
      }`,
  })
  const date = value => ({$showElement:{date:value}})
  const props = {
    $showElementWrap:[{component:'Shell',props:{timestamp:date(123)}}],
    start:date(0), details:{$showElement:{object:{end:date(456),invalid:date('bad')}}},
  }
  const {url} = await startCli(t,app,['Event.tsx','--providers','component:Shell=npm:@example/ui#Shell',
    '--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.frameLocator('iframe').locator('main').getByText('1970-01-01T00:00:00.000Z 456 bad').waitFor()
})

test('layout parents mount cells in a table and reject arbitrary tags and attributes', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-table-', 'table', {
    'Cell.tsx':'export default function Cell() { return <td>Example</td> }',
  })
  const props = {$showElementWrap:[{tag:'table',className:'data'},{tag:'tbody'},{tag:'tr'}]}
  const {url,api} = await startCli(t,app,['Cell.tsx','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.locator('table.data > tbody > tr > td').waitFor()
  for (const spec of [{tag:'iframe'},{tag:'div',props:{id:'extra'}}]) {
    await sendJson(api,{props:{$showElementWrap:[spec]}})
    assert.equal((await report(api,'error')).error.title,'Invalid layout parent')
  }
  await sendJson(api,{props})
  await frame.locator('table.data > tbody > tr > td').waitFor()
})

test('preview shortcuts run once after mount and never reach the shell', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-shortcuts-','shortcuts',{
    'Search.tsx':`
      import {useEffect, useState} from 'react'
      export default function Search({label,root,...rest}) {
        const [count,setCount] = useState(0)
        useEffect(() => {
          function listener(e) {
            if(e.key==='k' && (e.ctrlKey || e.metaKey) && e.which===75) setCount(n=>n+1)
          }
          document.addEventListener('keydown',listener)
          return ()=>document.removeEventListener('keydown',listener)
        },[])
        return <p>{root.id} {label} {count} {Object.keys(rest).length}</p>
      }
    `,
  })
  const props = {label:'First',root:{$showElement:'sample:root'},$showElementShortcut:{key:'k',mod:true}}
  const {url,api} = await startCli(t,app,['Search.tsx','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.addInitScript(()=>{window.presses=0;window.addEventListener('keydown',()=>window.presses++)})
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('root First 1 0').waitFor()
  await sendJson(api,{props:{label:'Edited'}})
  await frame.getByText('root Edited 1 0').waitFor()
  assert.equal(await page.evaluate(()=>window.presses),0)
  assert.equal(await frame.locator('body').evaluate(()=>window.presses),1)
  await sendJson(api,{props:{$showElementShortcut:{key:'invalid'}}})
  assert.equal((await report(api,'error')).error.title,'Invalid preview shortcut')
})

test('the offline MCP preview host supplies only explicit fixtures and rejects tool requests', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-tool-host-','tool-host',{
    'Tool.tsx':`
      import {useEffect,useState} from 'react'
      export default function Tool(props) {
        const [messages,set] = useState([])
        useEffect(()=>{
          function send(data) { parent.postMessage({jsonrpc:'2.0',...data},location.origin) }
          function receive({data}) {
            if(data?.jsonrpc!=='2.0')return
            if(data.id===1) {
              send({method:'ui/notifications/initialized'})
              send({method:'tools/call',id:2,params:{name:'unused'}})
            } else if(data.id===2) set(m=>[...m,data.error.code])
            else if(data.method==='ui/notifications/tool-input') set(m=>[...m,data.params.arguments.city])
            else if(data.method==='ui/notifications/tool-result') {
              const value=data.params.structuredContent
              set(m=>[...m,value.weather,typeof value.time])
            }
          }
          window.addEventListener('message',receive)
          send({method:'ui/initialize',id:1,params:{protocolVersion:'2026-01-26'}})
          return ()=>window.removeEventListener('message',receive)
        },[])
        return <p>{Object.keys(props).length} {messages.join(' ') || 'Waiting'}</p>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Tool.tsx'],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('0 Waiting').waitFor()
  for (const weather of ['Sunny','Cloudy']) {
    const fixture = {input:{city:'London'},result:{structuredContent:{weather,time:{$showElement:'sample:now'}}}}
    await sendJson(api,{props:{$showElementMcp:fixture}})
    await frame.getByText('0 London '+weather+' number -32601').waitFor()
  }
  await sendJson(api,{unsetProps:['$showElementMcp']})
  await frame.getByText('0 Waiting').waitFor()
  await sendJson(api,{props:{$showElementMcp:{result:{content:1}}}})
  assert.equal((await report(api,'error')).error.title,'Invalid MCP fixture')
})

test('preview rectangles position forwarded elements and clean up on removal', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-box-','box',{
    'Overlay.tsx':`
      import {forwardRef} from 'react'
      export default forwardRef((props,ref)=><div ref={ref} style={{display:'none', position:'fixed'}}>Overlay</div>)
    `,
  })
  const props = {$showElementRefBox:{x:33,y:42,width:150,height:75}}
  const {url,api} = await startCli(t,app,['Overlay.tsx','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const box = page.frameLocator('iframe').getByText('Overlay')
  await box.waitFor()
  assert.deepEqual(await box.evaluate(el=>[el.offsetLeft,el.offsetTop,el.offsetWidth,el.offsetHeight]),[33,42,150,75])
  await sendJson(api,{unsetProps:['$showElementRefBox']})
  await box.waitFor({state:'hidden'})
  await sendJson(api,{props:{$showElementRefBox:{x:0,y:0,width:0,height:0}}})
  assert.equal((await report(api,'error')).error.title,'Invalid ref box')
})

test('a mixed React graph reloads before mount and reports a persistent error after one retry', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-mixed-', 'mixed', {
    'Broken.tsx': `export default function Broken(){
      if (!window.frameElement.dataset.elementRetried) sessionStorage.mountedMixed = 'yes'
      throw Error('still broken')
    }`,
  })
  const {url,api} = await startCli(t,app,['Broken.tsx'],{withApi:true})
  const page = await newPage(t)
  await page.addInitScript(() => {
    if (window === parent) return
    const read = performance.getEntriesByType.bind(performance)
    performance.getEntriesByType = type => type !== 'resource' ? read(type) :
      ['abc','def'].map(v => ({initiatorType:'script',name:location.origin+'/node_modules/.vite/deps/react.js?v='+v}))
  })
  let frames = 0
  page.on('framenavigated', frame => { if (frame.url().includes("show-element-frame")) frames++ })
  await page.goto(url)
  assert.match(JSON.stringify((await report(api,'error')).error), /still broken/)
  assert.equal(frames,2)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('mountedMixed')),null)
})

test('file auth fixtures preserve independent roles during tree navigation and allow single-file overrides', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-file-auth-', 'auth-files', {
    'element.config.tsx': `export default {
      wrapper: ({children, auth}) => <div>{children} | {auth.status}</div>
    }`,
    'Login.tsx': 'export default function Login(){return <span>Login</span>}',
    'Home.tsx': 'export default function Home(){return <span>Home</span>}',
    'samples.json': JSON.stringify({auth:{'Login.tsx':'signed-out'}}),
  })
  const server = await startCli(t, app, ['.', '--auth', 'signed-in', '--samples', 'samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const open = name => page.getByRole('link', {name:name+'.tsx', exact:true}).click()
  const at = text => page.frameLocator('iframe').getByText(text, {exact:true}).waitFor()
  await page.goto(server.url)
  await open('Home')
  await at('Home | authenticated')
  await open('Login')
  await at('Login | unauthenticated')
  await page.reload()
  await at('Login | unauthenticated')
  await page.getByRole('button', {name:'Element controls'}).click()
  await page.getByRole('button', {name:'Auth: Signed out'}).click()
  await page.getByRole('menuitemradio', {name:'Loading'}).click()
  await at('Login | loading')
  await page.keyboard.press('Escape')
  await open('Home')
  await at('Home | authenticated')
  await page.goBack()
  await at('Login | loading')
  await page.reload()
  await at('Login | loading')
  await server.stop()
  const single = await startCli(t, app, ['Login.tsx', '--samples', 'samples.json', '--auth', 'signed-in'])
  await page.goto(single.url)
  await at('Login | authenticated')
})

test('an automatic redirect to the app root cannot nest the directory inside the preview', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-auth-redirect-', 'redirect', {
    'public/guide': 'Existing static page',
    'Gate.tsx': `import { useEffect } from 'react'
      export default function Gate() {
        useEffect(() => {
          location.replace('/?after=login')
          setTimeout(() => location.replace('/settings?tab=profile'), 300)
        }, [])
        return <><button onClick={() => setTimeout(() => location.replace('/'), 30)}>Sign in</button>
          <a href="/?manual">Account</a></>
      }`,
  })
  const server = await startCli(t, app, ['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  const missing = page.waitForResponse(r => new URL(r.url()).pathname === '/settings')
  const redirect = page.waitForResponse(r => new URL(r.url()).search === '?after=login')
  await page.getByRole('link', { name: 'Gate.tsx' }).click()
  assert.equal((await redirect).status(), 204)
  const account = page.frameLocator('iframe').getByRole('link', { name: 'Account' })
  await account.waitFor()
  assert.equal((await missing).status(), 204)
  await account.waitFor()
  const file = await page.request.get(new URL('/guide', server.url).href, {headers:{
    'sec-fetch-dest':'iframe', 'sec-fetch-site':'same-origin', referer:page.frames()[1].url(),
  }})
  assert.equal(await file.text(), 'Existing static page')
  const automatic = page.waitForResponse(r => new URL(r.url()).pathname === '/')
  await page.frameLocator('iframe').getByRole('button', { name: 'Sign in' }).click()
  assert.equal((await automatic).status(), 204)
  await account.waitFor()
  const manual = page.waitForResponse(r => new URL(r.url()).searchParams.has('manual'))
  await account.click()
  assert.equal((await manual).status(), 302)
})

test('directory auth edits follow the open file without leaking into other roles or overriding manual choices', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-live-auth-', 'fixture', {
    'element.config.tsx': 'export default { wrapper: ({children, auth}) => <div>{children} | {auth?.status ?? "default"}</div> }',
    'Login.tsx': 'export default function Login(){return <span>Login</span>}',
    'Home.tsx': 'export default function Home(){return <span>Home</span>}',
    'samples.json': '{}',
  })
  const run = await startCli(t, app, ['.', '--auth', 'signed-in', '--samples', 'samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(4000)
  const open = name => page.getByRole('link', { name: name + '.tsx', exact: true }).click()
  const at = text => page.frameLocator('iframe').getByText(text, { exact: true }).waitFor()
  const save = auth => writeFiles(app, { 'samples.json': JSON.stringify({ auth }) })
  const choose = async label => {
    await page.getByRole('button', { name: 'Element controls' }).click()
    await page.getByRole('button', { name: /^Auth:/ }).click()
    await page.getByRole('menuitemradio', { name: label, exact: true }).click()
    await page.keyboard.press('Escape')
  }
  await page.goto(run.url)
  await open('Login')
  await at('Login | authenticated')
  const frame = await page.locator('iframe').elementHandle()
  await save({ 'Login.tsx': 'signed-out' })
  await at('Login | unauthenticated')
  await save({ 'Login.tsx': 'loading' })
  await at('Login | loading')
  await save({})
  await at('Login | authenticated')
  assert.ok(await frame.evaluate(el => el.isConnected))
  await choose('Signed out')
  await at('Login | unauthenticated')
  await save({ 'Login.tsx': 'signed-in' })
  await at('Login | authenticated')
  await choose('Loading')
  await at('Login | loading')
  await save({ 'Login.tsx': 'signed-out', 'Home.tsx': 'signed-in' })
  await open('Home')
  await at('Home | authenticated')
  await page.goBack()
  await at('Login | loading')
  await save({})
  await at('Login | unauthenticated')
  await open('Home')
  await at('Home | unauthenticated')
})

test('standalone NextAuth session reads use the rendered role and remain private to their frame', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-session-reads-', 'session-reads', {
    'package.json': '{"name":"session-reads","dependencies":{"next":"*","react":"*","react-dom":"*","next-auth":"^4"}}',
    'node_modules/next-auth/package.json': '{"name":"next-auth","version":"4.24.15","main":"index.js","exports":{".":"./index.js","./react":"./react.js"}}',
    'node_modules/next-auth/index.js': 'module.exports = {}',
    'node_modules/next-auth/react.js': files['node_modules/next-auth/react.js'] + `
      export async function getSession(){
        const reply = await fetch('/api/auth/session?from=component')
        return (await reply.json()).user?.name ?? '-'
      }`,
    'element.config.tsx': `export default { auth: {
      session: { user: {name: 'Member'} },
      sessions: { Support: {user: {name: 'Agent'}} }
    }}`,
    'Card.tsx': `import { useSession, getSession } from 'next-auth/react'
      import {useEffect, useState} from 'react'
      export default function Card() {
        const session = useSession()
        const [name,setName] = useState('pending')
        useEffect(()=>{getSession().then(setName)},[session.status,session.data])
        return <p>{session.data?.user?.name ?? '-'} / {name}</p>
      }`,
  })
  const { url } = await startCli(t, app, ['.', '--auth', 'signed-in'])
  const page = await newPage(t)
  page.setDefaultTimeout(4500)
  const requests = []
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/auth/session') requests.push(req.method())
  })
  await page.goto(url)
  await page.getByRole('link', {name:'Card.tsx'}).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Member / Member').waitFor()
  const second = await newPage(t)
  await second.goto(page.url())
  await second.frameLocator('iframe').getByText('Member / Member').waitFor()
  await page.getByRole('button', {name:'Element controls'}).click()
  const choose = async name => {
    await page.getByRole('button', {name:/^Auth:/}).click()
    await page.getByRole('menuitemradio', {name, exact:true}).click()
  }
  await choose('Support')
  await frame.getByText('Agent / Agent').waitFor()
  const read = p => p.frameLocator('iframe').locator('html').evaluate(async () =>
    (await fetch(new Request('/api/auth/session'))).json())
  assert.deepEqual(await read(second), {user:{name:'Member'}})
  assert.deepEqual(requests, [])
  assert.equal(await frame.locator('html').evaluate(async () => {
    try { await fetch('/api/auth/session', { signal: AbortSignal.abort() }) }
    catch (error) { return error.name }
  }), 'AbortError')
  assert.equal(await frame.locator('html').evaluate(async () =>
    (await fetch('/api/auth/session', {method:'POST'})).status), 404)
  assert.deepEqual(await (await fetch(new URL('/api/auth/session', url))).json(), {})
  await choose('Signed out')
  await frame.getByText('- / -').waitFor()
  await choose('Project default')
  assert.deepEqual(await read(page), {})

  await writeFiles(app, {'mocks.json': JSON.stringify({'GET /api/auth/session': {json:{user:{name:'Explicit'}}}})})
  const mocked = await startCli(t, app, ['.', '--auth', 'signed-in', '--mocks', 'mocks.json'])
  await page.goto(mocked.url)
  await page.getByRole('link', {name:'Card.tsx'}).click()
  await frame.getByText('Member / Explicit').waitFor()
  await writeFiles(app, {'mocks.json': '{}'})
  await page.waitForFunction(async () => {
    const response = await fetch('/api/auth/session')
    return response.headers.get('X-Element-Session-Fallback') === '1'
  })
  assert.deepEqual(await read(page), {user:{name:'Member'}})

  const blocked = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route('**/api/auth/session?pending', async route => {
    blocked.resolve()
    await release.promise
    await route.continue()
  })
  await frame.locator('html').evaluate(() => {
    window.pending = fetch('/api/auth/session?pending').then(r => r.json())
  })
  try {
    await blocked.promise
    await page.getByRole('button', {name:'Element controls'}).click()
    await choose('Signed out')
    await frame.getByText('- / -').waitFor()
  } finally {
    release.resolve()
  }
  assert.deepEqual(await frame.locator('html').evaluate(() => window.pending), {})
})

test('declarative router hooks recover with a project MemoryRouter while data hooks still report missing loaders', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-memory-router-', 'router', {
    'node_modules/react-router-dom/package.json': '{"name":"react-router-dom","main":"index.js"}',
    'node_modules/react-router-dom/index.js': `
      import {createContext,createElement,useContext,useState} from 'react'
      const Router = createContext()
      export function MemoryRouter({children}){
        return createElement(Router.Provider,{value:useState('/')},children)
      }
      export function useLocation(){
        const route = useContext(Router)
        if (!route) throw Error('useLocation() may be used only in the context of a <Router> component.')
        return route
      }
    `,
    'Page.tsx': `
      import {useLocation} from 'react-router-dom'
      export default function Page({data}){
        if(data) throw Error('useLoaderData must be used within a data router.')
        const [route,go] = useLocation()
        return <button onClick={()=>go('/about')}>{route}</button>
      }
    `,
  })
  const { api, url } = await startCli(t, app, ['Page.tsx', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const shellUrl = page.url()
  await frame.getByRole('button', {name:'/',exact:true}).click()
  await frame.getByRole('button', {name:'/about'}).waitFor()
  assert.equal(page.url(), shellUrl)
  assert.deepEqual((await report(api, 'rendered')).providers, ['MemoryRouter'])
  await sendJson(api, { props: { data: true } })
  assert.match((await report(api, 'error')).error.message, /data router/)
})

test('a bare React Router link recovers without masking a matching app context error', { timeout: 30000 }, async t => {
  const message = "Cannot destructure property 'basename' of 'React10.useContext(...)' as it is null."
  const app = await makeReactProject(t, 'element-bare-link-', 'router', {
    'node_modules/react-router-dom/package.json': '{"name":"react-router-dom","main":"index.js"}',
    'node_modules/react-router-dom/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const Router = createContext()
      export function MemoryRouter({children}){
        return createElement(Router.Provider,{value:true},children)
      }
      export function LinkWithRef(){
        if (!useContext(Router)) throw new TypeError(${JSON.stringify(message)})
        return createElement('a',{href:'/about'},'About')
      }
    `,
    'Page.tsx': `
      import { LinkWithRef as Link } from 'react-router-dom'
      function LinkWithRef(){ throw new TypeError(${JSON.stringify(message)}) }
      export default function Page({local}){return local ? <LinkWithRef/> : <Link/>}
    `,
  })
  const { api, url } = await startCli(t, app, ['Page.tsx', '--props', '{"local":true}', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url)
  const failed = await report(api, 'error')
  assert.deepEqual(failed.providers, [])
  assert.match(failed.error.message, /basename/)
  await sendJson(api, { props: { local: false } })
  await page.frameLocator('iframe').getByRole('link', {name:'About'}).waitFor()
  assert.deepEqual((await report(api, 'rendered')).providers, ['MemoryRouter'])
})

test('Redux factory loads only on demand, preserves state for edits, and resets on remount', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-redux-','redux-test',{
    'node_modules/react-redux/package.json': '{"name":"react-redux","main":"index.js"}',
    'node_modules/react-redux/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const Context = createContext(null)
      export function Provider({store,children}){return createElement(Context.Provider,{value:store},children)}
      export function useStore(){
        const store = useContext(Context)
        if (!store) throw Error('could not find react-redux context value; please ensure the component is wrapped in a <Provider>')
        return store
      }`,
    'store.ts': `
      window.stores = 0
      export function makeStore(){
        let count = 0
        window.stores++
        return {subscribe(){},dispatch(){count++},getState(){return count}}
      }`,
    'Page.tsx': `
      import {useStore} from 'react-redux'
      function Counter({label}){
        const store = useStore()
        return <button onClick={()=>store.dispatch()}>{label} {store.getState()} / {window.stores}</button>
      }
      export default function Page({label}){return label ? <Counter label={label}/> : <p>Plain</p>}
    `,
  })
  const {url,api}=await startCli(t,app,['Page.tsx','--providers','redux=store.ts#makeStore','--port',String(await freePort())],{withApi:true})
  const page=await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame=page.frameLocator('iframe')
  await frame.getByText('Plain').waitFor()
  assert.equal(await frame.locator('body').evaluate(()=>window.stores),undefined)
  await sendJson(api,{props:{label:'First'}})
  await frame.getByText('First 0 / 1').click()
  assert.deepEqual((await report(api,'rendered')).providers,['ReduxProvider'])
  await sendJson(api,{props:{label:'Second'}})
  await frame.getByText('Second 1 / 1').waitFor()
  await sendJson(api+'/reset',{},'POST')
  await frame.getByText('Second 0 / 2').waitFor()
})

test('a named store diagnostic retries only the registered provider and preserves its actions', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-store-','named-store',{
    'store.jsx': `
      import {createContext, useState} from 'react'
      export const Store = createContext(null)
      export default function StoreProvider({count,children}){
        const value=useState(count)
        return <Store.Provider value={value}>{children}</Store.Provider>
      }
    `,
    'Counter.jsx': `
      import {useContext} from 'react'
      import {Store} from './store'
      export default function Counter({other}){
        const state=useContext(Store)
        if (other) throw Error('Cart is missing its provider')
        if (!state) throw Error('Store is missing the provider')
        const [count,setCount]=state
        return <button onClick={()=>setCount(count+1)}>{count}</button>
      }
    `,
  })
  const {url,api}=await startCli(t,app,['Counter.jsx','--port',String(await freePort()),
    '--providers','StoreProvider=store.jsx#default','--providers','StoreProvider={"count":7}',
    '--props','{"other":true}'],{withApi:true})
  const page=await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const failed=await report(api,'error')
  assert.deepEqual(failed.providers,[])
  assert.match(failed.error.message,/Cart is missing/)
  await sendJson(api,{props:{other:false}})
  const frame=page.frameLocator('iframe')
  await frame.getByRole('button',{name:'7'}).click()
  await frame.getByRole('button',{name:'8'}).waitFor()
  assert.deepEqual((await report(api,'rendered')).providers,['StoreProvider'])
})
