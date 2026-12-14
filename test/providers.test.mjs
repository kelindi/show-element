import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, freePort, makeReactProject, sendJson, startAttached, startCli, startVite } from './helpers.mjs'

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
