import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { report } from './render-report.mjs'
import { browserPages, makeTempDir, makeReactProject, startCli } from './helpers.mjs'
import { audit } from './render-audit.mjs'

test('pixel audit flags transparent wrappers and offscreen content but keeps thin and delayed output', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-pixels-', 'pixels', {
    'Views.jsx': `
      import { useState, useEffect } from 'react'
      export function Spacer(){return <div style={{height:100,width:100}}/>}
      export function Offscreen(){return <p style={{position:'fixed',top:'200vh'}}>Outside</p>}
      export function Line(){return <div style={{height:1,width:100,background:'red'}}/>}
      export function Deferred(){
        const [visible,setVisible] = useState(false)
        useEffect(()=>{const timer=setTimeout(()=>setVisible(true),1000);return ()=>clearTimeout(timer)},[])
        return <div style={{height:50,width:100}}>{visible && 'Loaded'}</div>
      }
    `,
  })
  const {url} = await startCli(t, project, ['.'])
  const rows = await audit(url, { workers: 2, pixels: true })
  assert.deepEqual(Object.fromEntries(rows.map(row=>[row.export,row.status])), {
    Spacer:'empty', Offscreen:'empty', Line:'output', Deferred:'output',
  })
  assert.match(rows.find(row=>row.export==='Spacer').message,/Single-color/)
})

test('directory audit distinguishes visible, empty and failed exports without duplicating the file link', {timeout:45000}, async t => {
  const project = await makeReactProject(t, 'element-audit-', 'audit', {
    'Views.jsx': `
      import { useEffect } from 'react'
      export function LateThrow(){
        useEffect(() => { setTimeout(() => { throw Error('timer failure') }, 80) }, [])
        return <p>Initial output</p>
      }
      export function Rejection(){
        useEffect(() => { setTimeout(() => Promise.reject(Error('rejected task')), 80) }, [])
        return <p>Initial output</p>
      }
      export function Handled(){
        useEffect(() => {
          window.addEventListener('unhandledrejection', event => event.preventDefault())
          setTimeout(() => Promise.reject(Error('handled task')), 80)
        }, [])
        return <p>Handled</p>
      }
      export function Rule(){ return <div style={{height:1,width:120,background:'black'}} /> }
      export function Blank(){ return null }
      export function Hidden(){ return <p style={{opacity:0}}>Invisible</p> }
      export function Contents(){return <div style={{display:'contents'}}>Text</div>}
      export function Zero(){return <div style={{display:'contents',fontSize:0}}>Invisible</div>}
      export function Plain(){ return 'Hello' }
      export function Failure(){ throw Error('broken example') }
    `,
    'ViewsReload.jsx': `
      if (!sessionStorage.entered) {
        sessionStorage.entered = '1'
        location.reload()
      }
      history.replaceState({}, '', '#new')
      export default function Again(){ return <p>Reloaded</p> }
    `,
    'ViewsLazy.jsx': `
      import {lazy, Suspense} from 'react'
      const Child = lazy(() => import('./late'))
      export default function LazyView(){
        return <Suspense fallback={<p>Loading</p>}><Child/></Suspense>
      }
    `,
    'late.js': 'await new Promise(resolve=>setTimeout(resolve,500)); export default function Child(){throw Error("late child")}',
    'Unrelated.jsx': 'export function Extra(){ return <p>Extra</p> }',
  })
  const {url} = await startCli(t,project,['.'])
  const rows = await audit(url,{filter:'Views',workers:2})
  assert.equal(rows.length,12)
  const reloaded = rows.find(row=>row.file==='ViewsReload.jsx')
  assert.equal(reloaded.reloads,1)
  assert.equal(reloaded.status,'output')
  assert.deepEqual(Object.fromEntries(rows.filter(row=>row.file==='Views.jsx').map(row=>[row.export,row.status])),{
    LateThrow:'error', Rejection:'error', Handled:'output',
    Rule:'output', Contents:'output', Zero:'empty', Blank:'empty', Failure:'error', Hidden:'empty', Plain:'output',
  })
  assert.equal(rows.find(row=>row.export==='Blank').message,'No visible content')
  assert.match(rows.find(row=>row.export==='LateThrow').error.message,/timer failure/)
  assert.match(rows.find(row=>row.export==='Rejection').error.message,/rejected task/)
  assert.match(rows.find(row=>row.export==='Failure').error.message,/broken example/)
  assert.match(rows.find(row=>row.file==='ViewsLazy.jsx').error.message,/late child/)
  assert.ok(rows.every(row=>row.ms>0 && !row.retried))
})

test('the audit opens named JavaScript views without invoking the default helper or duplicate file headings', async t => {
  const project = await makeReactProject(t, 'element-js-audit-', 'js-audit', {
    'Views.js': `
      export default function format() { throw Error('wrong export') }
      export const Badge = ({text = 'Badge'}) => <strong>{text}</strong>
      export function Another() { return <div>Second preview</div> }
    `,
    'Single.js': `
      export default () => { throw Error('not a component') }
      export function Single() { return <div>One preview</div> }
    `,
    'Startup.js': 'export default function boot(){ document.body.replaceChildren(<div/>) }',
  })
  const { url } = await startCli(t, project, ['.'])
  const rows = await audit(url, { workers: 2 })
  assert.deepEqual(rows.map(row => [row.file, row.export, row.status]).sort(), [
    ['Single.js', 'Single', 'output'],
    ['Views.js', 'Another', 'output'],
    ['Views.js', 'Badge', 'output'],
  ])
})

test('recheck uses the live tree and retains missing exports without following saved URLs', {timeout:30000}, async t => {
  const project = await makeReactProject(t, 'element-recheck-', 'recheck', {
    'Cards.jsx': 'export function Front(){return <p>Front</p>} export function Back(){return <p>Back</p>}',
    'Other.jsx': 'export default function Other(){return <p>Other</p>}',
  })
  const {url} = await startCli(t, project, ['.'])
  const recheck = join(project, 'previous.jsonl')
  const record = (name,status) => JSON.stringify({file:'Cards.jsx', export:name, status, url:'https://invalid.example'})
  await writeFile(recheck, [
    record('Front','error'),record('Front','output'),record('Back','empty'),record('Back','error'),
    record('Removed','unconfirmed'),
  ].join('\n'))
  const emitted = []
  const rows = await audit(url, {recheck, emit: row => emitted.push(row)})
  assert.deepEqual(rows, emitted)
  assert.equal(rows.length, 2)
  const back = rows.find(row => row.export === 'Back')
  assert.equal(back.status, 'output')
  assert.equal(new URL(back.url).origin, new URL(url).origin)
  assert.equal(rows.find(row => row.export === 'Removed').status, 'unconfirmed')
  await writeFile(recheck, record('Back','output'))
  assert.deepEqual(await audit(url, {recheck}), [])
  await writeFile(recheck, record('Back','output') + '\n{')
  await assert.rejects(audit(url, {recheck}), /previous.jsonl:2/)
})

const newPage = browserPages()
test('offline coverage report merges retries, filters, ranks timings and treats diagnostics as text', async t => {
  const root = await makeTempDir(t, 'element-coverage-')
  const initial = join(root, 'full.jsonl')
  const retry = join(root, 'retry.jsonl')
  const html = join(root, 'report.html')
  const base = { file: 'Card #1.tsx', export: 'Panel', url: 'http://127.0.0.1:5000/__show_element__/?path=old' }
  const hostile = '</script><img src=x onerror="window.injected=true">'
  const rows = [
    { ...base, status: 'error', error: { title: 'Old issue' } },
    { ...base, export: 'Header', status: 'empty', ms: 3 },
    { ...base, file: 'Issue.tsx', status: 'error', error: { message: hostile }, url: 'javascript:alert(1)' },
    ...Array.from({ length: 100 }, (_, i) => ({ ...base, file: 'File' + i + '.tsx', status: 'output', ms: i })),
  ]
  await writeFile(initial, rows.map(row => JSON.stringify(row)).join('\n'))
  await writeFile(retry, JSON.stringify({ ...base, status: 'output', ms: 700, providers: ['TestProvider'],
    url: 'http://127.0.0.1:6000/__show_element__/?path=old' }))
  await writeFile(html, await report([initial, retry]))
  const page = await newPage(t)
  page.setDefaultTimeout(4000)
  await page.goto(pathToFileURL(html).href)
  assert.equal(await page.locator('img').count(), 0)
  const items = page.locator('tbody tr')
  assert.equal(await items.count(), 100)
  assert.ok((await items.first().textContent()).includes(hostile))
  assert.equal(await items.first().locator('a[href]').count(), 0)
  await page.getByText('Show more').click()
  assert.equal(await items.count(), 103)
  await page.getByLabel('Sort results').selectOption({label: 'Slowest first'})
  assert.match(await items.first().textContent(), /Panel.*Retested after error.*700 ms/)
  const input = page.getByRole('searchbox')
  await input.fill('testprovider card')
  assert.equal(await items.count(), 1)
  await input.fill('')
  await page.getByRole('button', { name: 'Empty 1' }).click()
  assert.equal(await items.count(), 1)
  const link = new URL(await items.locator('a').getAttribute('href'))
  assert.equal(link.port, '6000')
  assert.equal(link.searchParams.get('path'), base.file)
  assert.equal(link.searchParams.get('export'), 'Header')
})

test('empty guidance stays outside the component and clears for late portals and export switches', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-empty-','empty',{
    'Views.jsx': `import { useState } from 'react'
      import { createPortal } from 'react-dom'
      export function Deferred() {
        const [ready, setReady] = useState(false)
        window.reveal = () => setReady(true)
        return ready ? createPortal(<button>Late content</button>, document.body) : null
      }
      export function Styles() { return <style>{'.demo { color: red }'}</style> }
      export function Plain() { return 'Real text' }
      export function Blank() { return null }`,
  })
  const {url} = await startCli(t,project,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const open = name => page.getByRole('link', {name,exact:true}).click()
  await open('Deferred')
  const hint = page.locator('.preview-empty')
  const frame = page.frameLocator('iframe')
  await hint.getByText('No visible content').waitFor()
  assert.equal(await frame.locator('#root').innerHTML(), '')
  await frame.locator('body').evaluate(() => window.reveal())
  await frame.getByRole('button',{name:'Late content'}).waitFor()
  await hint.waitFor({state:'detached'})
  await open('Styles')
  await hint.getByText('View CSS').click()
  assert.equal(await hint.locator('pre').innerText(), '.demo { color: red }')
  await open('Plain')
  await frame.getByText('Real text').waitFor()
  await page.waitForTimeout(750)
  assert.equal(await hint.count(),0)
  await open('Blank')
  await hint.getByRole('button',{name:'Edit props'}).click()
  await page.getByRole('tab',{name:'Props',selected:true}).waitFor()
  await page.keyboard.press('Escape')
  await hint.getByRole('button',{name:'Dismiss'}).click()
  assert.equal(await hint.count(),0)
})

test('an empty comparison option explains its own frame without blocking selection', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-empty-compare-','empty-compare',{
    'Views.jsx': 'export function Blank(){ return null } export function Visible(){ return <p>Ready</p> }',
  })
  const {url} = await startCli(t,project,['compare','Views.jsx'], {stream:'stderr'})
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const board = page.locator('.cmp-board[data-id=Blank]')
  await board.getByText('No visible content').waitFor()
  assert.equal(await page.locator('.preview-empty').count(),1)
  await board.locator('.cmp-cover').click()
  await page.getByRole('tab', {name:'Visible'}).click()
  await page.frameLocator('.cmp-board[data-live] iframe').getByText('Ready').waitFor()
})

test('expected text distinguishes a delayed route from a painted router error and hidden text', {timeout:30000}, async t => {
  const project = await makeReactProject(t, 'element-route-audit-', 'routes', {
    'Views.jsx': `
      import {useState,useEffect} from 'react'
      export function Ready(){
        const [ready, setReady] = useState(false)
        useEffect(()=>{ const id=setTimeout(()=>setReady(true),1200); return ()=>clearTimeout(id) },[])
        return ready ? <h1>Welcome <b>Home</b></h1> : <p>Loading</p>
      }
      export function Missing(){return <main>404 Not Found<span hidden>Welcome Home</span></main>}
      export function Empty(){return null}
    `,
  })
  const {url} = await startCli(t, project, ['.'])
  const rows = await audit(url, {pixels:true, expectText:'Welcome  Home'})
  assert.deepEqual(Object.fromEntries(rows.map(row=>[row.export,row.status])), {
    Ready:'output', Missing:'unconfirmed', Empty:'unconfirmed',
  })
  assert.match(rows.find(r=>r.export==='Missing').message, /Expected preview text/)
})
