import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, freePort, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

test('Apollo fixtures restore data, reject transport and retire stale clients on edits and resets', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-apollo-', 'apollo-test', {
    'node_modules/@apollo/client/package.json': JSON.stringify({
      name: '@apollo/client', exports: { '.': './index.js', './react': './react.js' }
    }),
    'node_modules/@apollo/client/index.js': `
      export class ApolloLink {constructor(request){this.request=request}}
      export class Observable {constructor(subscribe){this.subscribe=subscribe}}
      export class InMemoryCache {restore(data){this.data=data;return this}}
      export class ApolloClient {
        constructor({link,cache}){
          this.link=link;this.cache=cache
          window.created=(window.created||0)+1
        }
        stop(){window.stopped=(window.stopped||0)+1}
      }
    `,
    'node_modules/@apollo/client/react.js': `
      import {createContext,createElement,useContext} from 'react'
      const C=createContext()
      export function ApolloProvider({client,children}){return createElement(C.Provider,{value:client},children)}
      export function useApolloClient(){return useContext(C)}
    `,
    'Card.tsx': `
      import {useApolloClient} from '@apollo/client/react'
      import {useState} from 'react'
      export default function Card(props){
        if ('$showElementApolloCache' in props) throw Error('leaked fixture')
        const client=useApolloClient()
        const [status,set]=useState('')
        if (!client) return <p>No client</p>
        const refetch=()=>client.link.request({operationName:'ProductList'}).subscribe({error:e=>set(e.message)})
        return <><button onClick={refetch}>{props.label} {client.cache.data.ROOT_QUERY.product}</button><p>{status}</p></>
      }
    `,
  })
  const {url,api} = await startCli(t, app, ['Card.tsx','--port',String(await freePort())], {withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const update = (cache, label='Item') => sendJson(api,{props:{label,$showElementApolloCache:cache}})
  const counts = () => frame.locator('body').evaluate(()=>[window.created,window.stopped||0])
  await frame.getByText('No client').waitFor()
  await update({ROOT_QUERY: { product: 'Aurora' }})
  await frame.getByRole('button',{name:'Item Aurora'}).click()
  await frame.getByText(/Apollo preview is offline.*ProductList/).waitFor()
  await update({ROOT_QUERY:{product:'Aurora'}},'Sale')
  await frame.getByText('Sale Aurora').waitFor()
  assert.deepEqual(await counts(),[1,0])
  await update({ROOT_QUERY:{product:'Luna'}})
  await frame.getByText('Item Luna').waitFor()
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.stopped===1)
  assert.deepEqual(await counts(),[2,1])
  await sendJson(api+'/reset',{},'POST')
  await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.stopped===2)
  assert.deepEqual(await counts(),[3,2])
  await update({ROOT_QUERY:[]})
  await frame.getByText('Invalid Apollo cache fixture').waitFor()
  await sendJson(api,{unsetProps:['$showElementApolloCache']})
  await frame.getByText('No client').waitFor()
})
