import test from 'node:test'
import assert from 'node:assert/strict'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserPages, freePort, makeReactProject, startAttached, startCli } from './helpers.mjs'

const newPage = browserPages()

for (const mode of ['direct', 'directory', 'attached']) {
  test('macOS ' + mode + ' preview preserves React state through saves and editor file replacements', { timeout: 60000, skip: process.platform !== 'darwin' }, async t => {
    const source = label => `import {useState} from 'react'
      export default function Counter(){
        const [n, set] = useState(0)
        return <button onClick={()=>set(n+1)}>${label} {n}</button>
      }`
    const root = await makeReactProject(t, 'element-watch-', 'watch', { 'Counter.tsx': source('First') })
    const file = join(root, 'Counter.tsx')
    const server = await startCli(t, root, [mode === 'direct' ? 'Counter.tsx' : '.', '--port', String(await freePort())])
    const url = mode === 'direct' ? server.url
      : mode === 'directory' ? server.url + '__show_element__/?path=Counter.tsx'
      : (await startAttached(t, root, ['Counter.tsx', '--server', server.url])).url
    const page = await newPage(t)
    await page.goto(url)
    const frame = page.frameLocator('iframe[title="Component preview"]')
    const counter = label => frame.getByRole('button', { name: label, exact: true })
    await counter('First 0').click()
    await counter('First 1').waitFor()
    let navigations = 0
    page.on('framenavigated', () => navigations++)
    for (const [label, atomic] of [['In place', false], ['Replacement', true], ['Again', true], ['Latest', false]]) {
      if (atomic) {
        await writeFile(file + '.tmp', source(label))
        await rename(file + '.tmp', file)
      } else await writeFile(file, source(label))
      await counter(label + ' 1').waitFor({ timeout: 5000 })
    }
    assert.equal(navigations, 0)
  })
}

test('older previews still update after browsing beyond the native watcher limit', { timeout: 45000, skip: process.platform !== 'darwin' }, async t => {
  const source = n => `export default function Item(){return <div>Item ${n}</div>}`
  const files = Object.fromEntries(Array.from({ length: 18 }, (_, i) => ['Item' + i + '.tsx', source(i)]))
  const root = await makeReactProject(t, 'element-eviction-', 'watch', files)
  const server = await startCli(t, root, ['.', '--port', String(await freePort())])
  const link = i => server.url + '__show_element__/?path=Item' + i + '.tsx'
  const page = await newPage(t)
  await page.goto(link(0))
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Item 0', { exact: true }).waitFor()
  for (let i = 1; i < 18; i++) {
    const response = await fetch(link(i))
    assert.equal(response.status, 200)
    await response.text()
  }
  await writeFile(join(root, 'Item0.tsx'), source(25))
  await frame.getByText('Item 25').waitFor({ timeout: 5000 })
})
