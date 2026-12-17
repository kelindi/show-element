import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { symlink } from 'node:fs/promises'
import { tsImport } from 'tsx/esm/api'
import { browserPages, makeReactProject, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const { projectProviders } = await tsImport('../engine/providers.ts', import.meta.url)
const newPage = browserPages()

test('automatic context discovery ignores ambiguous, sensitive, linked and unsupported modules without evaluating them', async t => {
  const app = await makeTempDir(t, 'element-provider-auto-')
  const body = `throw new Error("not for Node")
    export default function StoreProvider({children}) {
      return <Store.Provider>{children}</Store.Provider>
    }`
  await writeFiles(app, {
    'package.json':'{}',
    'src/lib/StoreProvider.tsx':body,
    'src/lib/UserContext.tsx':body.replace('StoreProvider','UserProvider').replace('({children})','({children,user})'),
    'src/context/AuthProvider.jsx':body.replace('StoreProvider','AuthProvider'),
    'src/lib/LoadProvider.tsx':body.replace('StoreProvider','LoadProvider').replace('({children})','({children, dataPromise}:{children:any;dataPromise:Promise<string>})'),
    'hidden.tsx':body.replace('StoreProvider','OtherProvider'),
  })
  await symlink(join(app,'hidden.tsx'),join(app,'src/lib/OtherProvider.tsx'))
  assert.deepEqual(await projectProviders(app), [{name:'StoreProvider', file:join(app,'src/lib/StoreProvider.tsx'), binding:'default'}])
  await writeFiles(app, {'src/context/StoreProvider.jsx':body})
  assert.deepEqual(await projectProviders(app), [])
  assert.deepEqual(await projectProviders(app,['StoreProvider=hidden.tsx#default']), [
    {name:'StoreProvider', file:join(app,'hidden.tsx'), binding:'default'},
  ])
})

test('automatic contexts load after a hook diagnostic and keep their nullable promise stable across state updates', {timeout:25000}, async t => {
  const app = await makeReactProject(t,'element-provider-load-','provider-auto',{
    'state.jsx':"import {createContext} from 'react'; export const Data = createContext(null)",
    'components/list/list-context.tsx':`
      import {Data} from '../../state'
      import {useState} from 'react'
      export function ListProvider({children,itemsPromise}:{children:React.ReactNode; itemsPromise:Promise<string[] | undefined>}) {
        const [count, increment] = useState(0)
        return <Data.Provider value={{itemsPromise,count,increment}}>{children}</Data.Provider>
      }
    `,
    'View.jsx':`
      import {Data} from './state'
      import {use, useContext} from 'react'
      export default function View() {
        const value = useContext(Data)
        if(!value) throw Error("useList must be used within a ListProvider")
        const items = use(value.itemsPromise)
        return <button onClick={() => value.increment(value.count+1)}>{items?.length ?? 'Empty'} {value.count}</button>
      }
    `,
  })
  const {url}=await startCli(t,app,[])
  const page=await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('link',{name:/View/}).first().click()
  const frame=page.frameLocator('iframe')
  await frame.getByRole('button',{name:'Empty 0'}).click()
  await frame.getByRole('button',{name:'Empty 1'}).waitFor()
})
