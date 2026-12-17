// Optional integration test against the disposable quickstart described in
// docs/pilots/clerk.md. No credentials or Clerk authentication service required.
import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {browserPages, startCli, freePort, makeReactProject, sendJson} from './helpers.mjs'

const project = process.env.ELEMENT_CLERK_PROJECT
const newPage = browserPages()

test('Clerk quickstart and role probe follow offline auth changes', {
  skip: project ? false : 'Set ELEMENT_CLERK_PROJECT to the prepared Clerk quickstart',
  timeout: 30000,
}, async t => {
  const custom = existsSync(join(project, 'element.config.jsx'))
  const {url} = await startCli(t, project, ['.', '--port', String(await freePort())])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const outside = []
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const target = new URL(route.request().url())
    if (target.origin === new URL(url).origin) return route.continue()
    outside.push(target.origin)
    return route.abort()
  })
  for (const [file, guest, member, admin] of [
    ['App.tsx', 'Sign in', 'Preview account: Sam', 'Preview account: Alex'],
    ['Status.tsx', 'Guest no access', 'Sam no access', 'Alex admin'],
  ]) {
    await page.goto(url)
    await page.getByRole('link', {name:file, exact:true}).click()
    const frame = page.frameLocator('iframe')
    await frame.getByText(guest, {exact:true}).waitFor()
    if (!custom && file === 'App.tsx') {
      await frame.getByRole('button', {name:'Sign in'}).click()
      await frame.getByRole('status').filter({hasText:'Offline preview'}).waitFor()
    }
    await page.getByRole('button', {name:'Element controls'}).click()
    const steps = [['Signed in',member]]
    if (custom) steps.push(['Admin', admin])
    if (!custom && file === 'Status.tsx') steps.push(['Loading','Loading'])
    steps.push(['Signed out',guest])
    for (const [name, text] of steps) {
      await page.getByRole('button', {name:/^Auth:/}).click()
      await page.getByRole('menuitemradio', {name, exact:true}).click()
      await frame.getByText(text, {exact:true}).waitFor()
    }
  }
  assert.deepEqual(outside, [])
  assert.deepEqual(errors, [])
})

test('Clerk recovery leaves project context in charge and never treats unrelated errors as missing auth', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-clerk-', 'clerk-test', {
    'package.json': JSON.stringify({name:'clerk-test',type:'module',dependencies:{react:'*','react-dom':'*','@clerk/react':'*'}}),
    'node_modules/@clerk/shared/package.json': '{"name":"@clerk/shared","exports":{"./react":"./react.js"}}',
    'node_modules/@clerk/shared/react.js': `
      import {createContext,createElement} from 'react'
      export const Context = createContext()
      export function ClerkContextProvider({children,initialState}) {
        return createElement(Context.Provider,{value:initialState},children)
      }
    `,
    'node_modules/@clerk/react/package.json': '{"name":"@clerk/react","main":"index.js"}',
    'node_modules/@clerk/react/index.js': `
      import {useContext} from 'react'
      import {Context} from '@clerk/shared/react'
      export function useUser() {
        const state = useContext(Context)
        if (!state) throw Error('@clerk/react: useUser can only be used within the <ClerkProvider /> component.')
        return state
      }
    `,
    'Card.jsx': `
      import {useUser} from '@clerk/react'
      import {Context} from '@clerk/shared/react'
      function Account() { return <p>{useUser().user?.firstName ?? 'Guest'}</p> }
      export default function Card({mode}) {
        if (mode === 'failure') throw Error('ClerkProvider application error')
        if (mode === 'project') return <Context.Provider value={{user:{firstName:'Project'}}}><Account/></Context.Provider>
        return <Account/>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Card.jsx','--auth','signed-in','--props','{"mode":"project"}'],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Project',{exact:true}).waitFor()
  assert.deepEqual((await (await fetch(api+'/render')).json()).providers,[])
  await sendJson(api,{props:{mode:'failure'}})
  await frame.getByRole('alert').filter({hasText:'ClerkProvider application error'}).waitFor()
  assert.deepEqual((await (await fetch(api+'/render')).json()).providers,[])
  await sendJson(api,{props:{mode:'preview'}})
  await frame.getByText('Sam',{exact:true}).waitFor()
  assert.deepEqual((await (await fetch(api+'/render')).json()).providers,['ClerkProvider'])
})
