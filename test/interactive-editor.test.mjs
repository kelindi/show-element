import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, freePort, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

test('React Flow recovers a missing store once and preserves unrelated errors and local state', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-flow-', 'flow', {
    'node_modules/@xyflow/react/package.json': '{"name":"@xyflow/react","main":"index.js"}',
    'node_modules/@xyflow/react/index.js': `
      import {createContext, createElement, useContext, useState} from 'react'
      const Store = createContext(null)
      export function ReactFlowProvider({children}) {
        return createElement(Store.Provider, {value: useState(0)}, children)
      }
      export function useStore() {
        const value = useContext(Store)
        if (!value) throw Error('Seems like you have not used ReactFlowProvider as an ancestor. Help: https://reactflow.dev/error#001')
        return value
      }
    `,
    'Editor.jsx': `
      import {useStore} from '@xyflow/react'
      export default function Editor({label = 'Nodes', fail}) {
        const [count, setCount] = useStore()
        if (fail) throw Error('Invalid node data')
        return <button onClick={() => setCount(count + 1)}>{label} {count}</button>
      }
    `,
  })
  const { url, api } = await startCli(t, app, ['Editor.jsx', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button', {name: 'Nodes 0'}).click()
  await frame.getByRole('button', {name: 'Nodes 1'}).waitFor()
  assert.deepEqual((await (await fetch(api + '/render')).json()).providers, ['ReactFlowProvider'])
  await sendJson(api, {props: {label: 'Edited'}})
  await frame.getByRole('button', {name: 'Edited 1'}).waitFor()
  await sendJson(api, {props: {fail: true}})
  await frame.getByRole('alert').filter({hasText: 'Invalid node data'}).waitFor()
})
