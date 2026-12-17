import test from 'node:test'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
import { browserPages, makeReactProject, freePort, startCli, sendJson } from './helpers.mjs'

const newPage = browserPages()
const catalogs = { 'en.json': '{"hello":"Hello"}', 'de.json': '{"hello":"Hallo"}' }

test('locale providers switch catalogs without leaking control props or losing edits', {timeout: 30000}, async t => {
  const app = await makeReactProject(t, 'element-intl-', 'web', {
    ...catalogs,
    'package.json': '{"name":"web","dependencies":{"next":"*","react":"*","react-dom":"*","next-intl":"*"}}',
    'node_modules/next-intl/package.json': '{"name":"next-intl","main":"index.js"}',
    'node_modules/next-intl/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const C = createContext()
      export function NextIntlClientProvider({messages,locale,children}) {
        return createElement(C.Provider,{value:{messages,locale}},children)
      }
      export const useTranslation = () => useContext(C)
    `,
    'Card.tsx': `
      import {useTranslation} from 'next-intl'
      import {useState} from 'react'
      import {useRouter} from 'next/router'
      export default function Card(props) {
        const [n,set] = useState(0)
        const {messages,locale} = useTranslation()
        const r = useRouter()
        if ('$showElementLocale' in props) throw Error('leaked prop')
        return <button onClick={()=>set(n+1)}>{[messages.hello,locale,r.locale,r.defaultLocale,r.locales.join(','),n].join(' ')}</button>
      }`
  })
  const {url, api} = await startCli(t, app, [
    'Card.tsx','--port',String(await freePort()),
    '--providers','next-intl:en=en.json','--providers','next-intl:de=de.json'
  ], {withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const f = page.frameLocator('iframe')
  await f.getByText('Hello en en en en,de 0').click()
  const select = locale => sendJson(api,{props:{$showElementLocale:locale}})
  await select('de')
  await f.getByText('Hallo de de en en,de 1').waitFor()
  await select('fr')
  await f.getByText('Unknown preview locale').waitFor()
  await select('en')
  await f.getByText(/Hello en en en en,de/).waitFor()
})

test('catalogs reject duplicate locales, invalid language tags, non-JSON files and mixed libraries', async t => {
  const {projectProviders} = await tsImport('../engine/providers.ts',import.meta.url)
  const app = await makeReactProject(t,'element-catalog-','catalog',{...catalogs,'source.js':'export default {}'})
  const english = 'use-intl:en=en.json'
  await assert.rejects(projectProviders(app,[english,english]), /Duplicate preview locale/)
  await assert.rejects(projectProviders(app,['react-intl:en_US=en.json']), /Invalid preview locale/)
  await assert.rejects(projectProviders(app,['next-intl:de=source.js']), /JSON message catalog/)
  await assert.rejects(projectProviders(app,[english,'next-intl:de=de.json']), /one translation library/)
})

test('missing use-intl context retries with a local catalog and leaves unrelated components alone', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-auto-intl-', 'web', {
    'package.json': '{"name":"web","dependencies":{"react":"*","react-dom":"*","use-intl":"*"}}',
    'src/messages/en.json': catalogs['en.json'],
    'src/messages/de.json': catalogs['de.json'],
    'node_modules/use-intl/package.json': '{"name":"use-intl","main":"index.js"}',
    'node_modules/use-intl/index.js': `
      import {createContext,createElement,useContext} from 'react'
      const C = createContext()
      export function IntlProvider({messages,locale,children}) {
        return createElement(C.Provider,{value:{messages,locale}},children)
      }
      export function useGreeting(required) {
        const value = useContext(C)
        if (!value && required) throw Error('No intl context found. Have you configured the provider?')
        return value?.messages.hello ?? 'No context'
      }`,
    'Card.jsx': `
      import {useGreeting} from 'use-intl'
      export default function Card({required}) {
        return <p>{useGreeting(required)}</p>
      }`
  })
  const {url,api} = await startCli(t,app,['Card.jsx','--port',String(await freePort())],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const f = page.frameLocator('iframe')
  await f.getByText('No context').waitFor()
  await sendJson(api,{props:{required:true}})
  await f.getByText('Hello').waitFor()
  const {projectProviders} = await tsImport('../engine/providers.ts',import.meta.url)
  const explicit = await projectProviders(app,['use-intl:de=src/messages/de.json'])
  assert.deepEqual(explicit.map(p=>p.name),['intl:de'])
})
