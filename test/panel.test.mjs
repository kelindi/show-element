import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, writeFiles, freePort, makeReactProject, sendJson, startAttached, startCli, startVite } from './helpers.mjs'

const newPage = browserPages()

async function panel(t, source) {
  const project = await makeReactProject(t, 'element-panel-', 'panel', { 'Example.tsx': source })
  const { url } = await startCli(t, project, ['Example.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(8000)
  await page.goto(url)
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('tab', { name: 'Stage' }).waitFor()
  return page
}

test('Stage and Props redirect interrupted motion and keep a single keyboard stop', { timeout: 60000 }, async t => {
  const page = await panel(t, 'export default function Example({label}: {label?: string}) { return <button>{label}</button> }')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const strip = page.getByRole('tablist')
  const interrupted = await strip.evaluate(list => {
    const [stage, props] = list.querySelectorAll('button')
    const scroll = document.querySelector('.pm-scroll')
    const click = tab => tab.dispatchEvent(new MouseEvent('click', { detail: 1 }))
    const height = () => scroll.getAnimations().find(a => a.effect.getKeyframes()[0].height)
    click(props)
    const first = height()
    first.pause()
    first.currentTime = 60
    const before = scroll.offsetHeight
    click(stage)
    const after = scroll.offsetHeight
    click(props)
    return { jump: Math.abs(after - before), animations: scroll.getAnimations().length, previous: first.playState }
  })
  assert.ok(interrupted.jump <= 1)
  assert.equal(interrupted.animations, 2)
  assert.equal(interrupted.previous, 'idle')
  await page.getByRole('tab', { name: 'Props' }).focus()
  for (const [key, name] of [['ArrowRight', 'Stage'], ['ArrowLeft', 'Props'], ['Home', 'Stage'], ['End', 'Props']]) {
    await page.keyboard.press(key)
    assert.equal(await strip.locator(':focus[aria-selected=true]').textContent(), name)
    assert.equal(await strip.locator('[tabindex="0"]').count(), 1)
    await page.getByRole('tabpanel', { name }).waitFor()
    assert.equal(await page.locator('.pm-scroll').evaluate(el => getComputedStyle(el).overflowY), 'auto')
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('tab', { name: 'Stage' }).click()
  assert.equal(await page.locator('.pm-scroll').evaluate(el => el.getAnimations().length), 0)
  assert.deepEqual(errors, [])
})

test('a long export menu fits in a narrow pane and accepts typeahead without firing shortcuts', { timeout: 60000 }, async t => {
  const names = ['Alpha', ...Array.from({ length: 24 }, (_, i) => 'Card' + i), 'Dark', 'Grid', 'Z'.repeat(70)]
  const page = await panel(t, names.map(name => 'export const ' + name + ' = () => <button/>').join('\n'))
  await page.setViewportSize({ width: 345, height: 435 })
  const trigger = page.getByRole('button', { name: /Component export/ })
  await trigger.press('ArrowUp')
  const menu = page.getByRole('menu', { name: 'Component export' })
  const box = await menu.boundingBox()
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 345 && box.y + box.height <= 435)
  assert.equal(await menu.locator('button:focus').textContent(), names.at(-1))
  assert.ok(await menu.evaluate(el => el.scrollTop > 0))
  await page.setViewportSize({ width: 310, height: 340 })
  await page.waitForFunction(() => {
    const box = document.querySelector('#pm-menu').getBoundingClientRect()
    const item = document.activeElement.getBoundingClientRect()
    return box.right <= innerWidth && box.bottom <= innerHeight && item.bottom <= box.bottom
  })
  await page.keyboard.type('grid')
  assert.equal(await menu.locator('button:focus').textContent(), 'Grid')
  assert.equal(await page.getByRole('switch', { name: 'Grid', exact: true }).isChecked(), false)
  await page.keyboard.press('Escape')
  assert.ok(await trigger.evaluate(el => document.activeElement === el))
  await trigger.press('ArrowDown')
  assert.equal(await menu.locator('button:focus').textContent(), 'Alpha')
  await page.keyboard.press('Tab')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => document.activeElement !== el))
})

test('failed Add keeps the prop draft and a slow success cannot clear a newer edit', { timeout: 30000 }, async t => {
  const page = await panel(t, 'export default function Example({label}: {label?: string}) { return <div>{label}</div> }')
  await page.getByRole('tab', { name: 'Props' }).click()
  await page.getByRole('button', { name: '+ Add' }).click()
  const name = page.getByRole('textbox', { name: 'New prop name' })
  const value = page.getByRole('textbox', { name: 'New prop value' })
  const submit = page.getByRole('button', { name: 'Add', exact: true })
  const held = Promise.withResolvers()
  const started = Promise.withResolvers()
  let count = 0
  await page.route('**/api/previews/*', async route => {
    if (route.request().method() !== 'PATCH') return route.continue()
    if (++count === 1) return route.fulfill({ status: 400, json: { error: 'Rejected' } })
    if (count === 2) {
      started.resolve()
      await held.promise
    }
    return route.continue()
  })
  await name.fill('label')
  await value.fill('Draft')
  await submit.click()
  await page.getByText('Rejected').waitFor()
  assert.equal(await name.inputValue(), 'label')
  assert.equal(await value.inputValue(), 'Draft')
  await submit.click()
  await started.promise
  await value.fill('Next')
  held.resolve()
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Draft').waitFor()
  assert.equal(await value.inputValue(), 'Next')
  await submit.click()
  await frame.getByText('Next').waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="New prop name"]').value === '')
})

test('local prop previews stay ahead of saves, recover from rejection and commit once', { timeout: 30000 }, async t => {
  const page = await panel(t, `import {useLayoutEffect, useState} from 'react'
    export default function Example({ label = 'Initial' }: {label?: string}) {
      const [count, set] = useState(0)
      useLayoutEffect(() => { (window.commits ??= []).push(label) })
      if (label === 'Rejected') throw new Error('Draft is invalid')
      return <button onClick={()=>set(count+1)}>{label} {count}</button>
    }`)
  await page.getByRole('tab', { name: 'Props' }).click()
  const field = page.getByRole('textbox', { name: 'label', exact: true })
  const frame = page.frameLocator('iframe')
  await frame.getByText('Initial 0').click()
  const saved = Promise.withResolvers()
  const pending = Array.from({ length: 3 }, () => Promise.withResolvers())
  let requests = 0
  const reports = []
  const api = await page.locator('#show-element-shell-input').evaluate(el => JSON.parse(el.textContent).apiUrl)
  await page.route(api, async route => {
    if (route.request().method() !== 'PATCH') return route.continue()
    if (await pending[requests++].promise) return route.continue()
    return route.fulfill({ status: 400, json: { error: 'Save failed' } })
  })
  page.on('request', r => {
    if (r.url() === api + '/render' && r.method() === 'POST') {
      const report = r.postDataJSON()
      reports.push(report)
      if (report.revision === 1) saved.resolve()
    }
  })
  await field.fill('Waiting')
  await frame.getByText('Waiting 1').waitFor({ timeout: 2000 })
  await field.fill('Latest')
  await frame.getByText('Latest 1').waitFor({ timeout: 2000 })
  assert.equal((await (await fetch(api)).json()).revision, 0)
  await page.waitForFunction(() => document.querySelector('iframe').contentDocument.querySelector('button').textContent === 'Latest 1')
  pending[0].resolve(false)
  await page.getByText('Save failed').waitFor()
  await frame.getByText('Latest 1').waitFor()
  pending[1].resolve(true)
  await saved.promise
  assert.equal((await (await fetch(api)).json()).props.label, 'Latest')
  const commits = await frame.locator('button').evaluate(() => window.commits)
  assert.deepEqual(commits.slice(-2), ['Waiting', 'Latest'])
  assert.equal(reports.filter(report => report.revision === 1).length, 1)
  await field.fill('Rejected')
  await frame.getByText(/Draft is invalid/).first().waitFor({ timeout: 2000 })
  pending[2].resolve(false)
  await frame.getByText('Latest 0').waitFor({ timeout: 2000 })
  await field.blur()
  assert.equal(await field.inputValue(), 'Latest')
  assert.ok(reports.every(r => !r.error))
})

test('JSON drafts preserve concurrent edits and survive a change during Apply', { timeout: 60000 }, async t => {
  const page = await panel(t, 'export default function Example({label}) { return <button>{label}</button> }')
  const api = await page.locator('#show-element-shell-input').evaluate(el => JSON.parse(el.textContent).apiUrl)
  const initial = { label: 'Start', profile: { name: 'A', role: 'member' }, remove: true, old: null }
  await sendJson(api, { props: initial })
  await page.getByRole('tab', { name: 'Props' }).click()
  await page.getByRole('button', { name: 'JSON', exact: true }).click()
  const area = page.getByRole('textbox', { name: 'Props JSON' })
  const apply = page.getByRole('button', { name: 'Apply', exact: true })
  await page.waitForFunction(() => document.querySelector('.pm-json').value.includes('Start'))
  await area.fill(JSON.stringify({ label: 'Mine', profile: { name: 'B', role: 'member' }, old: null }))
  await sendJson(api, { props: { label: 'Theirs', added: 1, profile: { name: 'A', role: 'admin' } }, unsetProps: ['old'] })
  await page.getByText(/Changed elsewhere.*label/).waitFor()
  await area.press('Control+Enter')
  await page.waitForFunction(() => document.querySelector('.pm-json').value.includes('admin'))
  const expected = { label: 'Mine', added: 1, profile: { name: 'B', role: 'admin' } }
  assert.deepEqual(JSON.parse(await area.inputValue()), expected)
  const read = async () => (await fetch(api)).json()
  assert.deepEqual((await read()).props, expected)
  const draft = JSON.stringify({ ...expected, label: 'Again' })
  await area.fill(draft)
  await page.route(api, async route => {
    if (route.request().method() === 'PATCH') await sendJson(api, { props: { label: 'Racing' } })
    await route.continue()
  })
  const rejected = page.waitForResponse(r => r.url() === api && r.status() === 412, { timeout: 8000 })
  await apply.click()
  await rejected
  await page.getByText(/Draft not saved/).waitFor()
  await page.getByText(/Changed elsewhere.*label/).waitFor()
  assert.equal((await read()).props.label, 'Racing')
  assert.equal(await area.inputValue(), draft)
  await page.getByRole('button', { name: 'Discard draft' }).click()
  assert.equal(JSON.parse(await area.inputValue()).label, 'Racing')
  assert.equal(await page.locator('#notice').isVisible(), false)
  assert.equal(await page.locator('.pm-json-warning').isVisible(), false)
})

test('live prop controls follow imported types and component edits without losing drafts', { timeout: 30000 }, async t => {
  const { writeFiles } = await import('./helpers.mjs')
  const { rename } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const component = initial => `import type { Options } from './options'
    export default function Example({label = '${initial}'}: Options) { return <button>{label}</button> }`
  const project = await makeReactProject(t, 'element-fields-', 'fields', {
    'Example.tsx': component('First'),
    'options.ts': 'export type Options = { compact?: boolean; detail?: string; label?: string }',
  })
  const { url } = await startCli(t, project, ['Example.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('tab', { name: 'Props' }).click()
  const text = name => page.getByRole('textbox', { name, exact: true })
  const compact = page.getByRole('switch', { name: 'compact' })
  await compact.waitFor()
  await text('label').fill('My label')
  await text('label').evaluate(el => el.setSelectionRange(1, 4))
  await writeFiles(project, { 'replacement.tmp': 'export type Options = { label?: string; detail?: string; title?: string }' })
  await rename(join(project, 'replacement.tmp'), join(project, 'options.ts'))
  await text('title').waitFor()
  assert.equal(await compact.count(), 0)
  assert.equal(await text('label').inputValue(), 'My label')
  assert.deepEqual(await text('label').evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]), [true, 1, 4])
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await writeFiles(project, { 'Example.tsx': component('Second') })
  await page.getByPlaceholder('Second').waitFor()
  const json = page.getByRole('button', { name: 'JSON', exact: true })
  await json.click()
  await text('Props JSON').fill('{"label":"Pending"}')
  await writeFiles(project, { 'options.ts': 'export type Options = { label?: string; compact?: boolean }' })
  await json.click()
  await compact.waitFor()
  await json.click()
  assert.equal(await text('Props JSON').inputValue(), '{"label":"Pending"}')
})

test('open prop menus follow edits to re-exported choices', { timeout: 30000 }, async t => {
  const { writeFiles } = await import('./helpers.mjs')
  const project = await makeReactProject(t, 'element-live-enum-', 'fields', {
    'Example.tsx': "import type { Props } from './types'; export default function Example({tone='neutral'}: Props){return <button>{tone}</button>}",
    'types.ts': "export * from './choices'",
    'choices.ts': "export type Props = { tone?: 'neutral' | 'old' }",
  })
  const { url } = await startCli(t, project, ['Example.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('tab', { name: 'Props' }).click()
  const choice = name => page.getByRole('menuitemradio', { name, exact: true })
  await page.getByRole('button', { name: 'tone: neutral', exact: true }).click()
  await choice('old').waitFor()
  await writeFiles(project, { 'choices.ts': "export type Props = { tone?: 'neutral' | 'new' }" })
  await choice('new').waitFor()
  assert.equal(await choice('old').count(), 0)
  await choice('new').click()
  await page.frameLocator('iframe[title="Component preview"]').getByRole('button', { name: 'new' }).waitFor()
  await page.getByRole('button', { name: 'tone: new', exact: true }).click()
  await choice('new').waitFor()
  await writeFiles(project, { 'choices.ts': 'export type Props = { tone?: string }' })
  await page.getByRole('textbox', { name: 'tone', exact: true }).waitFor()
  await choice('new').waitFor({ state: 'hidden' })
})

test('an open export menu tracks renamed exports and closes when only one remains', { timeout: 30000 }, async t => {
  const { writeFiles } = await import('./helpers.mjs')
  const source = (...names) => ({ 'Example.tsx': names.map(name => `export const ${name} = () => <p>${name}</p>`).join('\n') })
  const project = await makeReactProject(t, 'element-export-edit-', 'exports', source('Alpha', 'Beta'))
  const { url } = await startCli(t, project, ['Example.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('button', { name: 'Element controls' }).click()
  const trigger = page.getByRole('button', { name: /Component export/ })
  await trigger.press('ArrowUp')
  const menu = page.getByRole('menu', { name: 'Component export' })
  await menu.getByText('Beta').waitFor()
  await writeFiles(project, source('Alpha', 'Gamma'))
  await menu.getByText('Gamma').waitFor()
  assert.equal(await menu.getByText('Beta').count(), 0)
  await writeFiles(project, source('Alpha'))
  await menu.waitFor({ state: 'hidden' })
  await trigger.waitFor({ state: 'hidden' })
})

test('Fill samples repairs missing required data and respects explicit values, defaults and callbacks', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-samples-', 'samples', {
    'types.ts': `export interface Person { name: string; profile: { email: string }; nickname?: string }`,
    'Example.tsx': `
      import type {Person} from './types'
      const getLabel = () => 'From default'
      export default function Example({person, messages, label=getLabel(), count, save, mode, readOnly, extra, enabled}: {
        person: Person; messages: {id:number}[]; label: string; count: number; save: () => void;
        mode: 'Active' | 'Paused'; readOnly: true; extra?: string; enabled:boolean
      }) {
        return <p>{person.name} {person.profile.email} {messages.length} {label} {count} {mode} {String(readOnly)} {String(enabled)}</p>
      }`,
  })
  const { url, api } = await startCli(t, project, ['Example.tsx', '--props', '{"count":0,"enabled":false,"extra":null}'], { withApi:true })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', {name:'Set props'}).click()
  const fill = page.getByRole('button', {name:'Fill samples'})
  await fill.waitFor()
  assert.ok(await fill.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
  await fill.click()
  await frame.getByText('Sam Rivera sam@example.com 0 From default 0 Active true false').waitFor()
  const undo = page.getByRole('button', { name: 'Undo samples' })
  await undo.waitFor()
  assert.ok(await undo.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
  await page.setViewportSize({ width: 620, height: 720 })
  assert.ok(await undo.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
  const state = await (await fetch(api)).json()
  assert.deepEqual(state.props, { count:0, enabled:false, extra:null, person:{name:'Sam Rivera', profile:{email:'sam@example.com'}}, messages:[], mode:'Active', readOnly:true })
  await sendJson(api, { props: { mode: 'Paused' } })
  await frame.getByText(/Paused true false/).waitFor()
  await undo.click()
  await fill.waitFor()
  await frame.getByRole('alert').waitFor()
  await page.waitForFunction(async api => {
    const state = await (await fetch(api)).json()
    return !Object.hasOwn(state.props, 'person')
  }, api)
  assert.deepEqual((await (await fetch(api)).json()).props, { count:0, enabled:false, extra:null, mode:'Paused' })
})

test('a typed list can preview a sample item without replacing explicit data', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-list-example-', 'list-example', {
    'model.ts': `interface Card { title: string; url?: string; author: { name: string }; optional?: boolean }
      export type Board = { cards: ReadonlyArray<Card> }`,
    'List.tsx': `import type {Board} from './model'
      export default function List({cards}: {cards: Board['cards']}) {
        return <p>{cards.length ? cards[0].title + ' by ' + cards[0].author.name : 'Empty board'}</p>
      }`,
  })
  const {url,api} = await startCli(t,app,['List.tsx'],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.setViewportSize({width:320,height:720})
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button',{name:'Set props'}).click()
  await page.getByRole('button',{name:'Fill samples'}).click()
  await frame.getByText('Empty board').waitFor()
  const add = page.getByRole('button',{name:'Add sample item to cards'})
  assert.ok(await add.evaluate(el => el.scrollWidth <= el.clientWidth))
  await add.click()
  await frame.getByText('Title by Sam Rivera').waitFor()
  await add.waitFor({state:'hidden'})
  await page.waitForFunction(async api => (await (await fetch(api)).json()).props.cards?.length === 1, api)
  assert.deepEqual((await (await fetch(api)).json()).props.cards,[{title:'Title',author:{name:'Sam Rivera'}}])
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByRole('alert').waitFor()
  await sendJson(api,{props:{cards:[{title:'Mine',author:{name:'Alex'}}]}})
  await frame.getByText('Mine by Alex').waitFor()
  assert.equal(await add.count(),0)
  await sendJson(api,{props:{cards:[]}})
  await add.waitFor()
})

test('runtime samples create stable frame-local values and clear them on reset and undo', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-runtime-samples-', 'runtime-samples', {
    'Card.tsx': `
      import { isValidElement } from 'react'
      type Check = (value: string) => boolean
      export default function Card({ Icon, index, selected, anchor, isReady, getLabel, children, renderText, save, title, other }: {
        Icon: React.ComponentType<{className?:string}>
        index: Map<string,number>
        selected: ReadonlySet<string>
        anchor: React.RefObject<HTMLDivElement | null>
        isReady: Check
        getLabel: (value:string) => string
        children: React.ReactElement
        renderText: () => React.ReactNode
        save: () => void
        title: string
        other: unknown
      }) {
        if (!isValidElement(children) || !isValidElement(renderText()) || save || other?.extra !== 'literal') throw Error('Missing inputs')
        const stable = window.lastAnchor === anchor && window.lastIndex === index && window.lastCheck === isReady
        Object.assign(window, {lastAnchor:anchor,lastIndex:index,lastCheck:isReady})
        return <div ref={anchor}>
          <Icon className="sample" />
          <span>{getLabel(title)} {String(isReady(title))} {selected.size} {index.size} {stable ? 'stable' : 'fresh'}</span>
          {children}
        </div>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Card.tsx','--props',JSON.stringify({other:{$showElement:'sample:ref',extra:'literal'}})],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6500)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('button',{name:'Fill samples'}).click()
  await frame.getByText(/Title false 0 0/).waitFor()
  await frame.locator('svg.sample').waitFor()
  const mock = page.getByRole('switch', {name:'Mock Icon', exact:true})
  assert.ok(await mock.isChecked())
  await mock.click()
  await frame.getByRole('alert').waitFor()
  await mock.click()
  await frame.locator('svg.sample').waitFor()
  await frame.getByText('Sample content').waitFor()
  assert.equal(await frame.locator('body').evaluate(() => window.lastAnchor.current.tagName),'DIV')
  await page.waitForFunction(async api => (await (await fetch(api)).json()).props.anchor?.$showElement === 'sample:ref',api)
  await sendJson(api,{props:{title:'Edited'}})
  await frame.getByText('Edited false 0 0 stable').waitFor()
  await frame.locator('body').evaluate(() => { window.lastIndex.set('one',1) })
  await sendJson(api+'/reset',{},'POST')
  await frame.getByText('Edited false 0 0 fresh').waitFor()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByRole('alert').waitFor()
  await page.waitForFunction(async api => !(await (await fetch(api)).json()).props.anchor,api)
  assert.deepEqual((await (await fetch(api)).json()).props,{ title:'Edited',other:{$showElement:'sample:ref',extra:'literal'} })
})

test('inferred data is opt-in, respects supplied values and can be undone', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-inferred-', 'inferred', {
    'Card.tsx': `
      export default function Card({record: customer, existing}: {record: unknown; existing: unknown}) {
        return <p>{customer.profile.name} {customer.tags.map(String).length} {existing.name}</p>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Card.tsx','--props',JSON.stringify({existing:{name:'Manual'}})],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(6500)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('alert').waitFor()
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  const infer = page.getByRole('button',{name:'Try inferred data for record'})
  await infer.waitFor()
  assert.equal(await page.getByRole('button',{name:'Try inferred data for existing'}).count(),0)
  await infer.click()
  await frame.getByText('Sam Rivera 0 Manual').waitFor()
  await infer.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByRole('alert').waitFor()
  await infer.waitFor()
  await page.waitForFunction(async api => !(await (await fetch(api)).json()).props.record,api)
  assert.deepEqual((await (await fetch(api)).json()).props,{existing:{name:'Manual'}})
})

for (const attached of [false, true]) {
  test('project samples respect file overrides, defaults and existing values in ' + (attached ? 'attached Vite' : 'standalone'), {timeout:30000}, async t => {
    const app = await makeReactProject(t, 'element-project-samples-', 'sample-project', {
      ...(attached ? { 'vite.config.mjs': `export default { esbuild: { jsx: "automatic" }, server: { host: "127.0.0.1", port: ${await freePort()} } }`, } : {}),
      'element.config.tsx': 'export default {wrapper: ({children,auth}) => <div data-role={auth?.status}>{children}</div>}',
      'src/Book.tsx': `
        export default function Book({book, shelf, count, label='Default', mode}: {
          book: unknown; shelf: unknown; count: number; label: string; mode: 'Grid' | 'List'
        }) {
          return <p>{book.title} {shelf.id} {count} {label} {mode}</p>
        }
      `,
      'examples.json': JSON.stringify({
        props: {book:{title:'Shared'}, shelf:{id:42}, count:7, label:'Ignored', mode:'Invalid', other:'Unused'},
        files: {'src/Book.tsx': {book:{title:'Override'}}, 'src/Other.tsx': {book:{title:'Unrelated'}}},
      }),
    })
    const args = ['src/Book.tsx','--samples','examples.json','--props','{"count":0}']
    const {api,url} = attached
      ? await startAttached(t,app,[...args,'--server',(await startVite(t,app,{root:app,logLevel:'error'})).origin])
      : await startCli(t,app,args,{withApi:true})
    const page = await newPage(t)
    page.setDefaultTimeout(8000)
    // Exercise the snapshot fallback as well as the attached event stream.
    if (!attached) await page.route('**/*show-element-samples=1*', route => route.abort())
    await page.goto(url)
    const {sampleStream,sampleVersion} = await page.locator('#show-element-shell-input').evaluate(el => JSON.parse(el.textContent))
    const endpoint = new URL(sampleStream,url)
    assert.ok(sampleVersion)
    endpoint.searchParams.set('version',sampleVersion)
    const stream = await fetch(endpoint,{signal:AbortSignal.timeout(4000)})
    const reader = stream.body.getReader()
    try {
      const first = await reader.read()
      assert.match(new TextDecoder().decode(first.value),/^event: ready/)
    } finally {
      await reader.cancel()
    }
    endpoint.searchParams.set('show-element-samples','snapshot')
    assert.equal((await fetch(endpoint)).status,204)
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button',{name:'Set props'}).click()
    await page.getByRole('button',{name:'Fill samples'}).click()
    await frame.getByText('Override 42 0 Default Grid').waitFor()
    assert.deepEqual((await (await fetch(api)).json()).props,{count:0,book:{title:'Override'},shelf:{id:42},mode:'Grid'})
    let raced = false
    await page.route(api,async route => {
      if (!raced && route.request().method() === 'PATCH') {
        raced = true
        await sendJson(api,{props:{shelf:{id:99}},stage:{auth:'signed-out'}})
      }
      await route.continue()
    })
    await writeFiles(app,{'examples.json':JSON.stringify({
      props:{book:{title:'Updated'},shelf:{id:80},count:9,label:'Ignored',mode:'List'},
    })})
    await frame.locator('[data-role="unauthenticated"]').waitFor()
    await frame.getByText('Updated 99 0 Default List').waitFor()
    await page.waitForFunction(async api => (await (await fetch(api)).json()).props.mode === 'List',api)
    const fresh = await (await fetch(endpoint)).json()
    assert.notEqual(fresh.sampleVersion,sampleVersion)
    assert.equal(fresh.samples.book.title,'Updated')
    endpoint.searchParams.set('version',fresh.sampleVersion)
    assert.equal((await fetch(endpoint)).status,204)
    await page.getByRole('button',{name:'Undo samples'}).click()
    await frame.getByRole('alert').waitFor()
    const final = await (await fetch(api)).json()
    assert.deepEqual(final.props,{count:0,shelf:{id:99}})
    assert.equal(final.stage.auth,'signed-out')
  })
}

test('package samples use the installed modules, stay stable during edits and reset on undo', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-library-samples-', 'library-samples', {
    'node_modules/framer-motion/package.json': '{"name":"framer-motion","type":"module","exports":"./index.js"}',
    'node_modules/framer-motion/index.js': `
      window.motionLoaded = true
      export function motionValue(value) {
        return { get: () => value, set: next => {value = next} }
      }
    `,
    'node_modules/radix-ui/package.json': '{"name":"radix-ui","type":"module","exports":"./index.js"}',
    'node_modules/radix-ui/index.js': `
      import { createElement as h, createContext, useContext } from 'react'
      const Ctx = createContext(false)
      export const DropdownMenu = {
        Root: ({children, open}) => h(Ctx.Provider, {value:open},children),
        Trigger: () => null,
        Content: ({children}) => h('div',null,children),
        Item: ({children}) => useContext(Ctx) ? h('span',null,children) : null
      }
    `,
    'Card.tsx': `
      import type { MotionValue } from 'framer-motion'
      import type { DropdownMenu } from 'radix-ui'
      export default function Card({as: Menu, progress, label}: {
        as: typeof DropdownMenu; progress: MotionValue<number>; label: string
      }) {
        if (!Menu || !progress) return <p>No samples</p>
        window.motion = progress
        return <Menu.Item>{label} {progress.get()}</Menu.Item>
      }
    `,
  })
  const {url,api} = await startCli(t,app,['Card.tsx'],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(8000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('No samples').waitFor()
  assert.equal(await frame.locator('body').evaluate(()=>window.motionLoaded),undefined)
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  const fill = page.getByRole('button',{name:'Fill samples'})
  await fill.click()
  await frame.getByText('Label 0').waitFor()
  await frame.locator('body').evaluate(()=>window.motion.set(8))
  await sendJson(api,{props:{label:'Edited'}})
  await frame.getByText('Edited 8').waitFor()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByText('No samples').waitFor()
  await fill.click()
  await frame.getByText('Edited 0').waitFor()
})

test('explicit object fixtures use a JSON editor for untyped parameters', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-untyped-','untyped',{
    'Card.jsx':'export default function Card({flags}) { return <p>{flags?.selected ? "Active" : "Inactive"}</p> }',
    'samples.json':JSON.stringify({props:{flags:{selected:true}}}),
  })
  const {url} = await startCli(t,app,['Card.jsx','--samples','samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Inactive').waitFor()
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('button',{name:'Fill samples'}).click()
  await frame.getByText('Active',{exact:true}).waitFor()
  const input = page.getByRole('textbox',{name:'flags',exact:true})
  assert.equal(await input.evaluate(el=>el.tagName),'TEXTAREA')
  assert.deepEqual(JSON.parse(await input.inputValue()),{selected:true})
})
