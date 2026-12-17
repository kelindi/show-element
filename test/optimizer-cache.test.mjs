import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, stat, truncate, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, freePort, makeReactProject, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const { seedOptimizerCache } = await tsImport('../engine/optimizer-cache.ts', import.meta.url)
const newPage = browserPages()

test('a port seed is isolated, complete, and never replaces an existing cache', async t => {
  const base = await makeTempDir(t, 'element-cache-')
  const source = join(base, 'port-5001/deps')
  const target = join(base, 'port-5002')
  const cache = join(target, 'deps/example.js')
  const metadata = { hash:'abc', optimized:{ lib:{file:'example.js'} }, chunks:{ 'chunk.browser':{file:'chunk__browser.js'} } }
  await writeFiles(source, {
    '_metadata.json':JSON.stringify(metadata), 'package.json':'{}', 'example.js':'before',
  })
  await seedOptimizerCache(target)
  assert.deepEqual(await readdir(base),['port-5001'])
  await writeFile(join(source,'chunk.browser.js'),'shared')
  await truncate(join(source,'example.js'),81 * 1024 * 1024)
  await seedOptimizerCache(target)
  assert.deepEqual(await readdir(base),['port-5001'])
  await writeFile(join(source,'example.js'),'before')
  await Promise.all([seedOptimizerCache(target), seedOptimizerCache(target)])
  assert.deepEqual((await readdir(base)).sort(),['port-5001','port-5002'])
  assert.equal(await readFile(cache,'utf8'),'before')
  await writeFile(cache,'edited')
  assert.equal(await readFile(join(source,'example.js'),'utf8'),'before')
  await seedOptimizerCache(target)
  assert.equal(await readFile(cache,'utf8'),'edited')
  await unlink(join(source,'chunk.browser.js'))
  assert.equal(await readFile(join(target,'deps/chunk.browser.js'),'utf8'),'shared')
})

test('new directory ports reuse a Vite bundle while lockfile and plugin changes trigger rebuilds', {timeout:30000}, async t => {
  const root = await makeReactProject(t,'element-port-cache-','port-cache',{
    'node_modules/@jest/globals/package.json':'{"name":"@jest/globals","main":"index.js"}',
    'node_modules/@jest/globals/index.js':'export const beforeEach = () => {}',
    'Card.tsx':'export default function Card(){return <p>Ready</p>}',
    'node_modules/.package-lock.json':'{"lockfileVersion":3}',
  })
  const page = await newPage(t)
  page.setDefaultTimeout(8000)
  async function open(...flags) {
    const port = await freePort()
    const server = await startCli(t,root,['.','--port',String(port),...flags])
    await page.goto(new URL('/__show_element__/?path=Card.tsx&tree=1',server.url).href)
    await page.frameLocator('iframe').getByText('Ready').waitFor()
    const dir = join(root,'node_modules/.vite/show-element/port-'+port,'deps')
    const meta = JSON.parse(await readFile(join(dir,'_metadata.json'),'utf8'))
    const dep = await stat(join(dir,meta.optimized['react-dom/client'].file))
    return { meta, dep }
  }
  const first = await open()
  const second = await open()
  assert.equal(second.meta.browserHash,first.meta.browserHash)
  assert.notEqual(second.dep.ino,first.dep.ino)
  await writeFile(join(root,'node_modules/.package-lock.json'),'{"lockfileVersion":3,"packages":{}}')
  const third = await open()
  assert.notEqual(third.meta.lockfileHash,second.meta.lockfileHash)
  const fourth = await open('--skip-jest-hooks')
  assert.notEqual(fourth.meta.configHash,third.meta.configHash)
})
