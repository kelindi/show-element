import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { tsImport } from 'tsx/esm/api'
import { browserPages, freePort, makeReactProject, packageRoot, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()
const stage = { theme: 'system', background: null, grid: 0, layout: 'centered' }

test('comparison reports from a prior round cannot announce errors in the next round', async t => {
  const { startSession } = await tsImport('../engine/session.ts', import.meta.url)
  const variants = [{ id: 'A', export: 'A', props: {}, caption: null }]
  const session = await startSession('Card.tsx', undefined, {}, stage, { variants, states: null, question: null, keep: true })
  t.after(() => session.close())
  const errors = []
  session.onError((_, error) => errors.push(error.message))
  const report = round => sendJson(session.apiUrl + '/error', { round, variant: 'A', error: { title: 'Failure', message: 'missing' } }, 'POST')
  await report(0)
  session.revise(variants)
  assert.equal((await report(0)).status, 200)
  assert.deepEqual(errors, ['missing'])
  await report(1)
  await report(1)
  assert.deepEqual(errors, ['missing', 'missing'])
  assert.equal((await (await fetch(session.apiUrl)).json()).keep, true)
})

// Hold the event stream and request timing under test control, including a terminal connection failure.
async function liveStore(t, clock = false) {
  const page = await newPage(t)
  if (clock) await page.clock.install()
  const script = await build({
    absWorkingDir: packageRoot,
    entryPoints: ['ui/shell/state.ts'],
    bundle: true, format: 'iife', globalName: 'shell', write: false,
  })
  await page.setContent('<div id="notice" hidden></div>')
  await page.addScriptTag({ content: script.outputFiles[0].text })
  await page.evaluate(stage => {
    window.sources = []
    window.EventSource = class extends EventTarget {
      static CLOSED = 2
      constructor() { super(); sources.push(this) }
      close() { this.closed = true }
      emit(state) { this.onmessage({ data: JSON.stringify(state) }) }
    }
    window.store = shell.createStore({ stage, apiUrl: '/session' })
    store.connect()
    sources[0].emit({ ...store.state, revision: 0 })
  }, stage)
  return page
}

test('a silent session recovers missed changes while heartbeats keep healthy idle sessions open', async t => {
  const page = await liveStore(t, true)
  await page.evaluate(() => {
    window.fetch = async () => Response.json({ ...store.state, revision: 1, props: { label: 'Recovered' } })
  })
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(15000)
    await page.evaluate(() => sources[0].dispatchEvent(new Event('heartbeat')))
  }
  assert.equal(await page.evaluate(() => sources.length === 1 && !sources[0].closed), true)
  await page.clock.fastForward(31000)
  await page.waitForFunction(() => sources[0].closed && store.state.props.label === 'Recovered')
  await page.clock.fastForward(600)
  assert.equal(await page.evaluate(() => sources.length), 2)
})

test('a kept comparison reconnects after an answer, ignores stale snapshots, and retires one-shot streams', async t => {
  const page = await liveStore(t)
  await page.evaluate(() => {
    const source = sources[0]
    source.emit({ ...store.state, revision: 1, choice: { go: 'A' }, keep: true })
    source.readyState = EventSource.CLOSED
    source.onerror()
  })
  await page.waitForFunction(() => sources.length === 2, null, { timeout: 4000 })
  const result = await page.evaluate(() => {
    const latest = sources[1]
    const old = store.state
    latest.emit({ ...old, revision: 2, round: 1, choice: null })
    latest.emit(old)
    const round = store.state.round
    latest.emit({ ...old, revision: 3, keep: false })
    latest.onerror()
    return { round, disconnected: latest.closed, notice: !document.querySelector('#notice').hidden }
  })
  assert.deepEqual(result, { round: 1, disconnected: true, notice: false })
})

test('adjacent stage edits save before an answer, with rollback after rejected saves', async t => {
  const page = await liveStore(t)
  const result = await page.evaluate(async () => {
    const calls = []
    window.fetch = async (url, options) => {
      const body = JSON.parse(options.body)
      calls.push(body.stage ?? body.go)
      if (body.stage?.grid) return Response.json({ error: 'Grid rejected' }, { status: 400 })
      const state = store.state
      return Response.json({ ...state, stage: { ...state.stage, ...body.stage }, revision: state.revision + 1 })
    }
    store.changeStage({ theme: 'light' })
    store.changeStage({ theme: 'dark' })
    const immediate = store.shownStage().theme
    await store.answer({ go: 'A' })
    const saved = await store.changeStage({ grid: 4 })
    const grid = store.shownStage().grid
    const notice = document.querySelector('#notice').textContent
    await store.changeStage({ background: '#ffffff' })
    return { calls, immediate, saved, grid, notice, recovered: document.querySelector('#notice').hidden }
  })
  assert.deepEqual(result, {
    calls: [{ theme: 'dark' }, 'A', { grid: 4 }, { background: '#ffffff' }],
    immediate: 'dark', saved: false, grid: 0, notice: 'Grid rejected', recovered: true,
  })
})

test('an older rejected edit cannot roll back a newer queued edit', async t => {
  const page = await liveStore(t)
  const result = await page.evaluate(async () => {
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    const shown = []
    const saved = []
    store.onRender(() => shown.push(store.shownStage().grid))
    window.fetch = async (url, options) => {
      const patch = JSON.parse(options.body).stage
      saved.push(patch.grid)
      if (saved.length === 1) {
        started.resolve()
        await release.promise
        throw new Error('Offline')
      }
      return Response.json({ ...store.state, stage: { ...store.state.stage, ...patch }, revision: 1 })
    }
    const first = store.changeStage({ grid: 4 })
    await started.promise
    store.changeStage({ grid: 8 })
    const latest = store.changeStage({ grid: 16 })
    release.resolve()
    const outcomes = await Promise.all([first, latest])
    return { outcomes, saved, stale: shown.slice(2).some(grid => grid !== 16), final: store.state.stage.grid }
  })
  assert.deepEqual(result, { outcomes: [false, true], saved: [4, 16], stale: false, final: 16 })
})

test('manual reconnect replaces a broken stream and ignores late events without hiding failed saves', async t => {
  const page = await liveStore(t)
  await page.evaluate(async () => {
    sources[0].readyState = EventSource.CLOSED
    sources[0].onerror()
    window.fetch = async () => Response.json({ ...store.state, revision: 1 })
    await store.patch({ props: { n: 1 } })
  })
  await page.getByRole('button', { name: 'Reconnect' }).click({ timeout: 2000 })
  const result = await page.evaluate(async () => {
    const old = sources[0]
    const active = sources.at(-1)
    window.fetch = async () => Response.json({ error: 'Value was rejected' }, { status: 400 })
    await store.patch({ props: { n: 2 } })
    active.emit({ ...store.state, revision: 2, props: { n: 3 } })
    old.emit({ ...store.state, revision: 9, props: { n: 0 } })
    old.onerror()
    return [old.closed, store.state.props.n, document.querySelector('#notice').textContent, sources.length]
  })
  assert.deepEqual(result.slice(0, 3), [true, 3, 'Value was rejected'])
  await page.waitForTimeout(650)
  assert.equal(await page.evaluate(() => sources.length), result[3])
})

test('coming online resyncs snapshots after a drop and page restoration opens only one stream', async t => {
  const page = await liveStore(t)
  const result = await page.evaluate(() => {
    const initial = sources[0]
    initial.readyState = 0
    initial.onerror()
    window.dispatchEvent(new Event('online'))
    sources.at(-1).emit({ ...store.state, revision: 2, stage: { ...store.state.stage, auth: 'signed-in' } })
    window.dispatchEvent(new Event('online'))
    const connected = sources.length
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    return [connected, sources.length, sources.filter(s => !s.closed).length, store.shownStage().auth]
  })
  assert.deepEqual(result, [2, 3, 1, 'signed-in'])
})

test('a real preview catches up after the event stream is blocked without reloading the tab', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-resync-', 'resync', {
    'Example.jsx': 'export default function Example({ label }) { return <strong>{label}</strong> }',
  })
  const { url, api } = await startCli(t, app, ['Example.jsx', '--port', String(await freePort()), '--props', '{"label":"Start"}'], { withApi: true })
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  const events = api + '/events'
  await page.route(events, route => route.abort('connectionfailed'))
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const reconnect = page.getByRole('button', { name: 'Reconnect' })
  await reconnect.waitFor()
  await page.evaluate(() => { window.originalPage = true })
  await sendJson(api, { props: { label: 'Updated while disconnected' } })
  await page.unroute(events)
  await reconnect.click()
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Updated while disconnected').waitFor()
  assert.equal(await page.evaluate(() => window.originalPage), true)
  assert.equal(await page.locator('#notice').isHidden(), true)
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('tab', { name: 'Props' }).click()
  await page.getByRole('button', { name: 'JSON', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Props JSON' })
  await editor.focus()
  await sendJson(api, { props: { label: 'Changed remotely' } })
  await frame.getByText('Changed remotely').waitFor()
  await editor.blur()
  assert.deepEqual(JSON.parse(await editor.inputValue()), { label: 'Changed remotely' })
})

test('JSON draft merging distinguishes deletions, nulls, arrays and reordered keys', async () => {
  const { mergeDraft } = await tsImport('../ui/shell/props/draft.ts', import.meta.url)
  const base = { a: { x: 1, y: 2 }, b: ['a'], c: null, d: true }
  const mine = { a: { y: 2, x: 1 }, b: ['b'], d: null, e: { name: 'Sam' } }
  const latest = { a: { x: 3 }, b: ['c'], c: 'changed', d: true, e: { role: 'admin' } }
  const result = mergeDraft(base, mine, latest)
  assert.deepEqual(result.conflicts, ['b', 'c'])
  assert.deepEqual(result.unsetProps, ['c'])
  assert.deepEqual(JSON.parse(JSON.stringify(result.props)), { b: ['b'], d: null, e: { role: 'admin', name: 'Sam' } })
  assert.deepEqual(Object.keys(mergeDraft(base, base, latest).props), [])
})

test('a stalled stream renders a snapshot and ignores late fallback responses after recovery', async t => {
  const page = await liveStore(t)
  await page.evaluate(() => {
    window.reads = 0
    window.fetch = async () => {
      reads++
      if (reads === 2) await new Promise(resolve => { window.release = resolve })
      return Response.json({ ...store.state, revision: reads * 10, props: { n: reads } })
    }
    sources[0].onerror()
  })
  await page.waitForFunction(() => store.state.props.n === 1)
  await page.waitForFunction(() => window.release !== undefined, null, {timeout:5000})
  await page.evaluate(() => {
    sources.at(-1).emit({...store.state, revision:11, props:{n:3}})
    release()
  })
  await page.waitForTimeout(50)
  assert.deepEqual(await page.evaluate(()=>[reads,store.state.revision,store.state.props.n]), [2,11,3])
})

test('full layout gives percentage-height components the frame height', async t => {
  const app = await makeReactProject(t, 'element-height-', 'height', {
    'Chart.jsx': 'export default function Chart() { return <div style={{height:"100%"}}>Chart</div> }',
  })
  const {url} = await startCli(t,app,['Chart.jsx','--layout','full'],{withApi:true})
  const page = await newPage(t)
  await page.goto(url)
  const chart = page.frameLocator('iframe').getByText('Chart',{exact:true})
  assert.equal(await chart.evaluate(node => node.offsetHeight === innerHeight && innerHeight > 0),true)
})

test('centered previews size query containers without overriding authored widths', async t => {
  const app = await makeReactProject(t, 'element-containment-', 'containment', {
    'Preview.jsx': `export default function Preview() { return <>
      <div style={{containerType:'inline-size'}}><div style={{height:'50cqw'}}>Fluid</div></div>
      <div style={{containerType:'inline-size',width:72}}>Explicit</div>
      <div style={{containerType:'inline-size',containIntrinsicInlineSize:88}}>Intrinsic</div>
      <div>Small</div>
    </> }`,
  })
  const {url} = await startCli(t, app, ['Preview.jsx'])
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const width = label => frame.getByText(label, {exact:true}).evaluate(node => node.offsetWidth)
  assert.equal(await width('Fluid'), 320)
  assert.equal(await width('Explicit'), 72)
  assert.equal(await width('Intrinsic'), 88)
  assert.ok(await width('Small') < 100)
  await page.setViewportSize({width: 290, height: 480})
  assert.equal(await frame.getByText('Fluid').evaluate(node =>
    node.offsetWidth === innerWidth - 48 && node.offsetHeight === node.offsetWidth / 2), true)
})
