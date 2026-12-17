import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

const files = {
  'node_modules/@chakra-ui/react/package.json': '{"name":"@chakra-ui/react","main":"index.js"}',
  'node_modules/@chakra-ui/react/index.js': `
    import {createContext,createElement,useContext} from 'react'
    const Context = createContext()
    export const defaultSystem = {theme:'default'}
    export function ChakraProvider({value,children}) {
      return createElement(Context.Provider,{value},children)
    }
    export function useSystem(){
      const value=useContext(Context)
      if (!value) {
        const error = Error('useContext returned \`undefined\`. Seems you forgot to wrap component within <ChakraProvider />')
        error.name = 'ContextError'
        throw error
      }
      return value
    }
  `,
  'Card.jsx': `
    import {useState} from 'react'
    import {useSystem} from '@chakra-ui/react'
    export default function Card({label}) {
      const {theme} = useSystem()
      const [n,set] = useState(0)
      if(label==='fail') throw Error('unrelated exception')
      return <button onClick={()=>set(n+1)}>{theme} {label} {n}</button>
    }
  `,
  'Brand.jsx': `
    import { ChakraProvider } from '@chakra-ui/react'
    export default function Brand({children}){
      return <ChakraProvider value={{theme:'brand'}}>{children}</ChakraProvider>
    }
  `,
}

for (const custom of [false,true]) {
  test('Chakra UI uses ' + (custom ? 'an explicit project provider before the fallback' : 'the installed default system'), {timeout:30000}, async t => {
    const project = await makeReactProject(t,'element-chakra-','chakra',files)
    const args = ['Card.jsx','--props','{"label":"first"}']
    if (custom) args.push('--providers','ChakraProvider=Brand.jsx#default')
    const {api,url} = await startCli(t,project,args,{withApi:true})
    const page = await newPage(t)
    page.setDefaultTimeout(6000)
    await page.goto(url)
    const frame = page.frameLocator('iframe')
    const theme = custom ? 'brand' : 'default'
    await frame.getByText(theme+' first 0').click()
    await sendJson(api,{props:{label:'second'}})
    await frame.getByText(theme+' second 1').waitFor()
    assert.deepEqual((await (await fetch(api+'/render')).json()).providers,['ChakraProvider'])
    await sendJson(api,{props:{label:'fail'}})
    await frame.getByRole('alert').filter({hasText:'unrelated exception'}).waitFor()
  })
}
