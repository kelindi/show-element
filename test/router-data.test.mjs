import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, freePort, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

test('a synthetic data route keeps edits live and isolates loader data from real handlers', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-data-router-', 'router', {
    'node_modules/react-router-dom/package.json': '{"name":"react-router-dom","main":"index.js"}',
    'node_modules/react-router-dom/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const Route = createContext()
      export const useRouteError = () => new Error('route failed')
      export function createMemoryRouter([route], options) {
        if (route.action || route.loader) throw Error('real handlers must not be registered')
        return {route, location: options.initialEntries[0], data: options.hydrationData.loaderData[route.id],
          dispose() { window.disposals = (window.disposals || 0) + 1 }}
      }
      export function RouterProvider({router}) {
        return createElement(Route.Provider, {value: router}, router.route.element)
      }
      export function useRoute() {
        const route = useContext(Route)
        if (!route) throw Error('useLoaderData must be used within a data router.')
        return route
      }
    `,
    'Page.jsx': `
      import {useRoute} from 'react-router-dom'
      import {useState} from 'react'
      export function loader(){ throw Error('real loader called') }
      export function action(){ throw Error('real action called') }
      export default function Page(props){
        if ('$showElementRouter' in props) throw Error('fixture leaked')
        const {data, route, location} = useRoute()
        const [count,setCount] = useState(0)
        if (!data?.title) throw Error('Missing title')
        return <button onClick={()=>setCount(count+1)}>{route.path} {location} {data.title} {props.label} {count}</button>
      }
    `,
  })
  const { api, url } = await startCli(t, app, ['Page.jsx', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const error = frame.getByRole('alert')
  await error.filter({ hasText: 'useLoaderData' }).waitFor()
  const set = (router, label = 'open') => sendJson(api, { props: {
    $showElementRoute:'/items/7', $showElementRouter: router, label,
  } })
  const draft = { path: '/items/:id', loaderData: { title: 'Draft' } }
  await set(draft)
  await frame.getByRole('button', {name:'/items/:id /items/7 Draft open 0'}).click()
  await set(draft, 'edit')
  await frame.getByRole('button', {name:'/items/:id /items/7 Draft edit 1'}).waitFor()
  await set({ loaderData: {title:'Updated'} })
  await frame.getByRole('button', {name:'* /items/7 Updated open 0'}).waitFor()
  assert.equal(await frame.locator('body').evaluate(() => window.disposals), 1)
  await set({ loaderData: null })
  await error.filter({ hasText: 'Missing title' }).waitFor()
  await set({})
  await error.filter({ hasText: 'Invalid router fixture' }).waitFor()
  await set(draft)
  await frame.getByRole('button', {name:'/items/:id /items/7 Draft open 0'}).waitFor()
})

test('data routers hydrate explicit errors and settled promises without hiding component failures', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-deferred-router-', 'router', {
    'node_modules/react-router/package.json': '{"name":"react-router","main":"index.js"}',
    'node_modules/react-router/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const State = createContext()
      export const useRouteError = () => useContext(State)?.errors?.preview
      export const useLoaderData = () => useContext(State)?.loaderData?.preview
      export function createMemoryRouter([route], {hydrationData}) {
        if (route.loader || route.action) throw Error('unexpected route handlers')
        return {route, hydrationData, dispose(){}}
      }
      export function RouterProvider({router:{route, hydrationData}}) {
        return createElement(State.Provider, {value:hydrationData},
          hydrationData.errors ? route.errorElement : route.element)
      }
    `,
    'Page.jsx': `
      import {useLoaderData, useRouteError} from 'react-router'
      import {useEffect, useState} from 'react'
      export default function Page({fail}) {
        const data = useLoaderData()
        const error = useRouteError()
        const [text,setText] = useState('')
        useEffect(()=>{
          if (data?.row instanceof Promise && data?.offline instanceof Promise) {
            Promise.allSettled([data.row,data.offline]).then(([row,offline])=>{
              setText(data.title+' '+row.value.id+' '+offline.reason.message)
            })
          }
        },[data])
        if (fail) throw Error('unexpected crash')
        return <p>{error?.message || text}</p>
      }
    `,
  })
  const { api, url } = await startCli(t, app, ['Page.jsx', '--port', String(await freePort())], { withApi: true })
  const set = (fixture, fail = false) => sendJson(api, { props: { $showElementRouter: fixture, fail } })
  await set({ error:'Unknown record' })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const unhandled = []
  page.on('pageerror', error => unhandled.push(error.message))
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Unknown record', { exact:true }).waitFor()
  const deferred = { row:{resolves:{id:7}}, offline:{rejects:'Offline'}, unused:{rejects:'Unread'} }
  await set({ loaderData:{title:'Record'}, deferred })
  await frame.getByText('Record 7 Offline', { exact:true }).waitFor()
  assert.deepEqual(unhandled, [])
  for (const invalid of [{error:'bad',loaderData:{}}, {loaderData:{row:1}, deferred},
    {loaderData:{},deferred:{row:{resolves:7,rejects:'oops'}}}]) {
    await set(invalid)
    await frame.getByRole('alert').filter({hasText:'Invalid router fixture'}).waitFor()
    await set({error:'Retry'})
    await frame.getByText('Retry', { exact:true }).waitFor()
  }
  await set({error:'Retry'}, true)
  await frame.getByRole('alert').filter({hasText:'unexpected crash'}).waitFor()
})

test('a navigation hook upgrades a declarative memory router without adding actions or nesting routers', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-idle-route-', 'router', {
    'node_modules/react-router/package.json': '{"name":"react-router","main":"index.js"}',
    'node_modules/react-router/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const C = createContext()
      export function MemoryRouter({children}){return createElement(C.Provider,{value:'simple'},children)}
      export function useLocation(){
        const value = useContext(C)
        if (!value) throw Error('useLocation() may be used only in the context of a <Router> component.')
        return value
      }
      export function useNavigation(){
        if (useContext(C)==='simple') throw Error('useNavigation must be used within a data router.')
        return 'idle'
      }
      export function createMemoryRouter([route],options){
        if (route.action || route.loader) throw Error('registered app handler')
        return {route,path:options.initialEntries[0],dispose(){}}
      }
      export const useRouteError=()=>null
      export function RouterProvider({router}){
        if (useContext(C)) throw Error('nested routers')
        return createElement(C.Provider,{value:router.path},router.route.element)
      }`,
    'Page.jsx': `
      import {useLocation,useNavigation} from 'react-router'
      export default function Page(){return <h1>{useLocation()} {useNavigation()}</h1>}`,
  })
  const {url} = await startCli(t,app,['Page.jsx','--props','{"$showElementRoute":"/inbox?view=new"}'])
  const page=await newPage(t)
  await page.goto(url)
  await page.frameLocator('iframe').getByText('/inbox?view=new idle').waitFor({timeout:5000})
})
