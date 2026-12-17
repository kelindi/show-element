// Run with node test/performance.mjs. Timings are local diagnostics, not CI thresholds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tsImport } from 'tsx/esm/api'
import { chromium } from 'playwright'
import { browserPages, makeReactProject, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const newPage = browserPages()
const elapsed = start => Math.round((performance.now() - start) * 10) / 10

test('prop extraction for a component importing a detailed SVG', async t => {
  const { extractPropsFromFile } = await tsImport('../engine/props.ts', import.meta.url)
  const project = await makeTempDir(t, 'element-perf-')
  const paths = Array.from({ length: 10000 }, (_, i) => '<path d="M' + i + ' 0v10" />')
  await writeFiles(project, {
    'map.svg': '<svg xmlns="http://www.w3.org/2000/svg">' + paths.join('') + '</svg>',
    'Map.tsx': 'import map from "./map.svg"; export function Map({alt}: {alt: string}) { return <img src={map} alt={alt}/> }',
  })
  const read = () => extractPropsFromFile(join(project, 'Map.tsx'))
  assert.equal((await read()).Map[0].name, 'alt')
  const before = performance.now()
  for (let i = 0; i < 10; i++) assert.equal((await read()).Map[0].name, 'alt')
  console.log('Ten prop extractions with an SVG import (ms)', elapsed(before))
})

test('export edits and new files across 1,000 folders', async t => {
  const { createTreeIndex, treeVersion } = await tsImport('../engine/tree.ts', import.meta.url)
  const root = await makeTempDir(t, 'element-index-perf-')
  const folder = i => join(root, 'folder' + i)
  const card = 'export const Card = () => <div/>'
  for (let i = 0; i < 1000; i += 25) {
    await Promise.all(Array.from({ length: 25 }, async (_, j) => {
      await mkdir(folder(i+j))
      await writeFile(join(folder(i+j), 'Card.tsx'), card)
    }))
  }
  const { snapshot, invalidate } = createTreeIndex(root)
  const cold = performance.now()
  assert.equal((await snapshot(root)).html.match(/<a href/g)?.length, 1000)
  console.log('Cold index across 1,000 folders (ms)', elapsed(cold))
  const rows = await snapshot(root)
  for (const cached of [false, true]) {
    const start = performance.now()
    for (let i = 0; i < 1000; i++) {
      const current = await snapshot(root)
      assert.equal(cached ? current.version : treeVersion(current.html), rows.version)
    }
    console.log('1,000 version checks (ms)', cached ? 'cached' : 'rehashed', elapsed(start))
  }
  for (const kind of ['change', 'add']) {
    const times = []
    for (let i = 0; i < 20; i++) {
      const path = join(folder(i), kind === 'add' ? 'New.tsx' : 'Card.tsx')
      const name = 'Detail' + kind + i
      await writeFile(path, card + ';export const ' + name + ' = () => <span/>')
      const start = performance.now()
      invalidate(kind, path)
      const { html } = await snapshot(root)
      times.push(performance.now() - start)
      assert.ok(html.includes('export=' + name + '"'))
    }
    console.log(kind, 'median index refresh (ms)', times.sort((a, b) => a-b)[10].toFixed(2))
  }
})

test('directory startup and edits in a 2,000-file project', { timeout: 60000 }, async t => {
  const project = await makeTempDir(t, 'element-perf-')
  const card = n => 'export const Card' + n + ' = () => <div>Card ' + n + '</div>; export const Detail = () => <span/>'
  await writeFiles(project, { 'package.json': '{"name":"perf","private":true}' })
  for (let i = 0; i < 2000; i += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, j) => writeFile(join(project, 'Card' + (i+j) + '.tsx'), card(i+j))))
  }
  const start = performance.now()
  const { url } = await startCli(t, project, ['.'])
  const listed = await (await fetch(url)).text()
  assert.equal(listed.match(/<a href="\?path=/g)?.length, 6000)
  console.log('Launch through first directory HTML (ms)', elapsed(start))
  const rows = new URL('/__show_element__/?rows', url)
  for (let i = 1; i <= 3; i++) {
    await writeFile(join(project, 'Card0.tsx'), card(0) + ' // edit ' + i)
    await delay(300) // Allow the file watcher to deliver the event before timing the request.
    const before = performance.now()
    const html = await (await fetch(rows)).text()
    console.log('Sidebar HTTP after a body edit (ms)', elapsed(before))
    assert.match(html, /Card1999/)
  }
  const page = await newPage(t)
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', event => {
          window.delivery = { at: performance.now(), bytes: new TextEncoder().encode(event.data).length }
        })
      }
    }
  })
  await page.goto(url)
  const search = await page.getByPlaceholder('Filter components').evaluate(input => {
    const start = performance.now()
    for (const value of ['card1', 'card12', 'card123', 'card1234', 'card123', 'card12', 'card1', '']) {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return performance.now() - start
  })
  console.log('Eight synchronous directory filters (ms)', Math.round(search * 10) / 10)
  assert.equal(await page.locator('.tree li[hidden]').count(), 0)
  // Once narrowed, typing more letters should scale with remaining matches.
  const duration = await page.getByPlaceholder('Filter components').evaluate(input => {
    const type = value => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    type('card1999')
    const start = performance.now()
    for (let i = 0; i < 100; i++) {
      type('card1999 detail')
      type('card1999')
    }
    return performance.now() - start
  })
  console.log('200 narrow filter edits (ms)', duration.toFixed(1))
  assert.equal(await page.locator('.tree li:not([hidden]) > a').count(), 3)

  // Keep one result focused while edits arrive through the real tree stream.
  const links = await page.evaluateHandle(() => [...document.querySelectorAll('.tree a')])
  await page.locator('.tree a[data-first]').focus()
  const timings = []
  for (let i = 0; i < 5; i++) {
    // Register before writing. Locator polling can add a whole backoff
    // interval to a fast update and obscure the watcher's latency.
    await page.evaluate(name => {
      const tree = document.querySelector('.tree')
      window.editTime = new Promise(resolve => {
        const start = performance.now()
        const observer = new MutationObserver(() => {
          const link = tree.querySelector('a[href$="export=' + name + '"]')
          if (!link?.getClientRects().length) return
          observer.disconnect()
          const end = performance.now()
          const { at, bytes } = window.delivery ?? {}
          resolve({ total: end - start, delivery: at - start, layout: end - at, bytes })
        })
        observer.observe(tree, { subtree: true, childList: true })
      })
    }, 'Option' + i)
    await writeFile(join(project, 'Card1999.tsx'), card(1999) + '; export const Option' + i + ' = () => <span/>')
    timings.push(await page.evaluate(() => window.editTime))
  }
  const retained = await links.evaluate(items => items.filter(el => el.isConnected).length)
  assert.equal(retained, 6000)
  assert.ok(await page.locator('.tree a[data-first]').evaluate(el => el === document.activeElement))
  const median = key => timings.map(t => t[key]).sort((a, b) => a - b)[2]
  console.log('Filtered export edit medians', {
    totalMs: median('total').toFixed(1), throughDeliveryMs: median('delivery').toFixed(1),
    browserMs: median('layout').toFixed(1), payloadBytes: median('bytes'), retained,
  })
})

test('new component from disk to a visible preview in a warm 1,000-file sidebar', { timeout: 60000 }, async t => {
  const project = await makeReactProject(t, 'element-new-preview-', 'perf', {})
  const card = name => 'export default function ' + name + '(){return <button>' + name + '</button>}'
  for (let i = 0; i < 1000; i += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, j) =>
      writeFile(join(project, 'Card' + (i+j) + '.tsx'), card('Card' + (i+j)))))
  }
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await page.locator('a[href*="Card0.tsx"]').first().click()
  await page.frameLocator('iframe').getByRole('button', { name: 'Card0' }).waitFor()
  await page.locator('#files a[href*="Card999.tsx"]').waitFor()
  const samples = []
  for (let i = 0; i < 8; i++) {
    const name = 'Added' + i
    const start = performance.now()
    await writeFile(join(project, name + '.tsx'), card(name))
    // Activate the new link as soon as it has layout. Exclude human reaction time.
    const link = await page.waitForFunction(name => {
      const el = document.querySelector('#files a[href*="' + name + '.tsx"]')
      return el?.getBoundingClientRect().height ? el : null
    }, name)
    const listed = performance.now()
    await link.evaluate(el => el.click())
    await page.waitForFunction(name => {
      const button = document.querySelector('iframe')?.contentDocument?.querySelector('button')
      return button?.textContent === name && button.checkVisibility() && button.getBoundingClientRect().height > 0
    }, name)
    samples.push([listed - start, performance.now() - listed, performance.now() - start])
    await link.dispose()
  }
  const median = index => samples.slice(1).map(s => s[index]).sort((a,b) => a-b)[3].toFixed(1)
  console.log('New component median (ms)', { saveToLink: median(0), linkToVisible: median(1), total: median(2) })
})

test('live prop updates in Chromium', async t => {
  const project = await makeTempDir(t, 'element-perf-')
  await writeFiles(project, {
    'package.json': '{"name":"perf","private":true}',
    'Card.tsx': 'export default function Card({label = "initial"}: {label?: string}) { return <button>{label}</button> }',
  })
  const page = await newPage(t)
  const start = performance.now()
  const { url, api } = await startCli(t, project, ['Card.tsx'], { withApi: true })
  await page.goto(url)
  const button = page.frameLocator('iframe').getByRole('button')
  await button.waitFor()
  console.log('Launch through visible button (ms)', elapsed(start))
  const reload = performance.now()
  await page.reload()
  await button.waitFor()
  console.log('Reload through visible button (ms)', elapsed(reload))
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('tab', { name: /Props/ }).click()
  const field = page.getByRole('textbox', { name: 'label', exact: true })
  await field.waitFor()
  for (const count of [1, 250]) {
    const saved = page.waitForResponse(r => r.url() === api && r.request().method() === 'PATCH')
    const before = performance.now()
    await field.evaluate((input, count) => {
      for (let i = 1; i <= count; i++) {
        input.value = 'Edit ' + i
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }, count)
    await button.getByText('Edit ' + count, { exact: true }).waitFor()
    const duration = elapsed(before)
    const state = await (await saved).json()
    assert.equal(state.props.label, 'Edit ' + count)
    console.log(count, 'synchronous inputs through visible result (ms)', duration, 'session revisions', state.revision - (count === 1 ? 0 : 1))
  }
})

test('capture two comparison options', async t => {
  const { captureOptions, closeBrowser } = await tsImport('../engine/capture.ts', import.meta.url)
  const previous = process.env.SHOW_ELEMENT_BROWSER
  if (!previous && existsSync(chromium.executablePath())) process.env.SHOW_ELEMENT_BROWSER = chromium.executablePath()
  t.after(async () => {
    await closeBrowser()
    if (!previous) delete process.env.SHOW_ELEMENT_BROWSER
  })
  const project = await makeTempDir(t, 'element-capture-perf-')
  await writeFiles(project, {
    'package.json': '{"name":"perf","private":true}',
    'Variants.tsx': 'export const A = () => <button>Start</button>; export const B = () => <button>Continue</button>',
  })
  const { url } = await startCli(t, project, ['compare', 'Variants.tsx', '--keep'], { stream: 'stderr' })
  for (const label of ['First', 'Repeat']) {
    const start = performance.now()
    const pictures = await captureOptions(url, ['A', 'B'], 'light')
    assert.deepEqual(Object.keys(pictures), ['A', 'B'])
    console.log(label, 'two-option capture (ms)', elapsed(start))
  }
})

test('rapid switches between four live variants', async t => {
  const project = await makeTempDir(t, 'element-tabs-perf-')
  const names = ['Current', 'DarkerGray', 'SelectedToken', 'HairlineBorder']
  await writeFiles(project, {
    'package.json': '{"name":"perf","private":true}',
    'Options.tsx': names.map(name => 'export const ' + name + ' = () => <button>' + name + '</button>').join('\n'),
  })
  const { url } = await startCli(t, project, ['compare', 'Options.tsx', '--keep'], { stream: 'stderr' })
  const page = await newPage(t)
  await page.goto(url)
  await page.locator('.cmp-board[data-id="Current"] .cmp-cover').click()
  const strip = page.getByRole('tablist')
  await strip.waitFor()
  const timings = await strip.evaluate(list => {
    const samples = []
    for (let batch = 0; batch < 6; batch++) {
      const start = performance.now()
      for (let i = 1; i <= 100; i++) {
        list.querySelectorAll('button')[i % 4].dispatchEvent(new MouseEvent('click', { detail: 1 }))
      }
      samples.push(performance.now() - start)
    }
    return samples.slice(1).sort((a, b) => a - b)
  })
  assert.equal(await strip.locator('[aria-selected=true]').textContent(), names[0])
  console.log('100 synchronous tab switches, median handler time per batch (ms)', Math.round(timings[2] * 10) / 10)
})

test('warm sidebar switches through visible output', { timeout: 30000 }, async t => {
  const project = await makeTempDir(t, 'element-perf-switch-')
  await writeFiles(project, {
    'package.json': '{"name":"perf","private":true}',
    'Badge.tsx': 'export function Large(){return <b>Large</b>} export function Small(){return <b>Small</b>}',
    'Card.tsx': 'export default function Card(){return <strong>Card</strong>}',
  })
  const { url } = await startCli(t, project, ['.'])
  const page = await newPage(t)
  await page.goto(url)
  await page.getByRole('link', { name: 'Large', exact: true }).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Large').waitFor()
  const sidebar = page.locator('#files')
  const row = name => sidebar.getByRole('link', { name, exact: true })
  await row('Small').waitFor()
  const times = { file: [], export: [] }
  let shells = 0
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) shells++ })
  for (let round = 0; round < 7; round++) {
    for (const [link, text, kind] of [
      ['Small', 'Small', 'export'], ['Large', 'Large', 'export'],
      ['Card.tsx', 'Card', 'file'], ['Large', 'Large', 'file'],
    ]) {
      const start = await row(link).evaluate(el => {
        const start = performance.now()
        el.click()
        return start
      })
      const duration = await frame.getByText(text, { exact: true }).evaluate(el => {
        if (!el.getClientRects().length) throw Error('Output is hidden')
        return window.parent.performance.now()
      }) - start
      if (round) times[kind].push(duration)
    }
  }
  assert.equal(shells, 0)
  for (const [kind, values] of Object.entries(times)) {
    values.sort((a, b) => a - b)
    console.log('Median ' + kind + ' switch through Playwright observation (ms)', ((values[5] + values[6]) / 2).toFixed(1))
  }
})
