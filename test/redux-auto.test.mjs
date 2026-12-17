import test from 'node:test'
import assert from 'node:assert/strict'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { makeTempDir, writeFiles } from './helpers.mjs'

const { projectProviders } = await tsImport('../engine/providers.ts', import.meta.url)
const pkg = JSON.stringify({ dependencies: { 'react-redux': '*', '@reduxjs/toolkit': '*' } })
const packages = {
  'package.json': pkg,
  'node_modules/react-redux/index.js': '',
  'node_modules/@reduxjs/toolkit/index.js': '',
}
const rtk = "import {configureStore} from '@reduxjs/toolkit'\n"
const factory = 'export const makeStore = () => {return configureStore({reducer})}'
const store = 'export const store = configureStore({reducer})'

test('Redux Toolkit discovery reads exports without evaluating them and respects explicit choices', async t => {
  const app = await makeTempDir(t, 'element-auto-redux-')
  const file = join(app, 'src/app/store.ts')
  const detect = () => projectProviders(app)
  await writeFiles(app, { ...packages, 'src/app/store.ts': rtk + factory })
  assert.deepEqual(await detect(), [{name:'redux', file, binding:'makeStore'}])
  await writeFiles(app, { 'src/app/store.ts': rtk + `
    throw Error('never import this file in node')
    export const makeStore = (state?: State) => {
      const store = configureStore({preloadedState:state})
      return store
    }
    export const store = makeStore()
  ` })
  assert.deepEqual(await detect(), [{name:'redux', file, binding:'store'}])
  assert.equal((await projectProviders(app, ['redux=src/app/store.ts#makeStore']))[0].binding, 'makeStore')
  await writeFiles(app, { 'lib/store.js': rtk + store })
  assert.deepEqual(await detect(), [])
  assert.equal((await projectProviders(app, ['redux=lib/store.js#store']))[0].file, join(app,'lib/store.js'))
})

test('Redux Toolkit discovery skips unsupported modules, required parameters and external links', async t => {
  const app = await makeTempDir(t, 'element-auto-redux-')
  const outside = await makeTempDir(t, 'element-other-redux-')
  await writeFiles(app, packages)
  for (const code of [store, rtk + '//' + store, rtk + 'export const store = somethingElse()',
      rtk + factory.replace('()', '(required: State)'), rtk + factory.replace('()', 'async ()')]) {
    await writeFiles(app, {'store.ts':code})
    assert.deepEqual(await projectProviders(app), [])
  }
  await writeFiles(app, {'store.ts':rtk + store})
  assert.equal((await projectProviders(app))[0].binding, 'store')
  await writeFiles(outside, {'store.ts':rtk + store})
  const other = await makeTempDir(t, 'element-link-redux-')
  await writeFiles(other, packages)
  await symlink(outside,join(other,'lib'),'junction')
  assert.deepEqual(await projectProviders(other), [])
})
