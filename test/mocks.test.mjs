import test from 'node:test'
import assert from 'node:assert/strict'
import { rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, freePort, linkDeps, makeReactProject, makeTempDir, runCli, sendJson, startAttached, startCli, startVite, writeFiles } from './helpers.mjs'

const newPage = browserPages()

async function waitForResponse(url, path, expected, method = 'GET') {
  const deadline = Date.now() + 5000
  while (true) {
    const response = await fetch(new URL(path, url), { method })
    const data = await response.json()
    if (Date.now() >= deadline) return assert.deepEqual(data, expected)
    if (JSON.stringify(data) === JSON.stringify(expected)) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

const files = {
  'Card.jsx': `import {useEffect, useState} from 'react'
    export default function Card(){
      const [text,set] = useState('')
      useEffect(()=>{ fetch('/api/item?id=1',{method:'POST'}).then(r=>r.json()).then(data=>set(data.name)) },[])
      return <strong>Card {text}</strong>
    }`,
  'test fixtures/routes.json': JSON.stringify({
    'POST /api/item': { json: { name: 'Sample' } },
    'GET /api/error': { json: { error: 'Denied' }, status: 403 },
    'GET /media/sample.webm': { file: 'clip.webm' },
  }),
  'test fixtures/clip.webm': '0123456789',
}
const args = ['Card.jsx', '--mocks', 'test fixtures/routes.json']

test('standalone fixtures match method and path, support errors and media seeking', async t => {
  const project = await makeReactProject(t, 'element-mocks-', 'fixture', files)
  const { url } = await startCli(t, project, [...args, '--port', String(await freePort())])
  const get = (path, options) => fetch(new URL(path, url), options)
  const page = await newPage(t)
  await page.goto(url)
  await page.frameLocator('iframe').getByText('Card Sample').waitFor()
  assert.equal((await get('/api/item')).headers.get('x-element-mock'), null)
  const error = await get('/api/error')
  assert.equal(error.status, 403)
  assert.deepEqual(await error.json(), { error: 'Denied' })
  const media = '/media/sample.webm'
  assert.equal((await get(media, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
  const head = await get(media, { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), '10')
  assert.equal(head.headers.get('content-type'), 'video/webm')
  assert.equal(await head.text(), '')
  assert.equal(await (await get(media)).text(), '0123456789')
  for (const [range, expected, body] of [['2-5','2-5','2345'], ['-3','7-9','789'], ['6-','6-9','6789'], ['9-20','9-9','9'], ['10-','*','']]) {
    const response = await get(media, { headers: { Range: 'bytes=' + range } })
    assert.equal(response.status, body ? 206 : 416)
    assert.equal(response.headers.get('content-range'), 'bytes ' + expected + '/10')
    assert.equal(await response.text(), body)
  }
  const clip = join(project, 'test fixtures/clip.webm')
  await writeFile(clip, 'abcdefghij')
  assert.equal(await (await get(media, { headers: { Range: 'bytes=2-5' } })).text(), 'cdef')
  await unlink(clip)
  await writeFile(join(project, 'outside.webm'), 'outside')
  await symlink('../outside.webm', clip)
  assert.equal((await get(media)).status, 503)
  await unlink(clip)
  await writeFile(clip, 'recovered')
  assert.equal(await (await get(media)).text(), 'recovered')

  const path = join(project, args[2])
  await writeFile(path, '{')
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal((await get('/api/error')).status, 403)
  await writeFile(path + '.tmp', files[args[2]].replace('Denied', 'Locked'))
  await rename(path + '.tmp', path)
  await waitForResponse(url, '/api/error', { error: 'Locked' })
  assert.equal((await get('/__show_element__/mock-routes', {headers: {'Sec-Fetch-Site':'cross-site'}})).status, 403)
  await page.evaluate(() => { window.originalShell = true })
  const requests = []
  page.on('request', request => {
    if (request.url().includes('/api/item?')) requests.push(request.headers()['x-element-auth'])
  })
  const card = page.frameLocator('iframe')
  const role = { byAuth: { default: { json: { name: 'Fallback' } }, auto: { json: { name: 'Role' } } } }
  await writeFile(path, JSON.stringify({ 'POST /api/item': role }))
  await card.getByText('Card Role').waitFor({timeout: 5000})
  await writeFile(path, JSON.stringify({ 'POST /api/item': { json: { name: 'Plain' } }, 'GET /api/other': role }))
  await card.getByText('Card Plain').waitFor({timeout: 5000})
  await writeFile(path, files[args[2]])
  await card.getByText('Card Sample').waitFor({timeout: 5000})
  assert.equal(await page.evaluate(() => window.originalShell), true)
  assert.deepEqual(requests, ['auto', undefined, undefined])
})

test('muted mock media stops a canplay seek loop without disabling later seeks or real assets', async t => {
  // Two seconds of 8-bit mono silence. Exercise native events and byte-range requests.
  const wav = Buffer.alloc(44 + 16000, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const project = await makeReactProject(t, 'element-mock-seek-', 'fixture', {
    'Thumb.jsx': `function thumb(src) {
      return <audio muted src={src} preload="auto" onCanPlay={event=>{
        const el = event.currentTarget
        const count = Number(el.dataset.count || 0) + 1
        el.dataset.count = count
        if (count < 80 && !el.dataset.done) el.currentTime = 1
      }}/>
    }
    export default function Thumb(){return <div>{thumb('/fixture.wav')}{thumb('/actual.wav')}</div>}`,
    'routes.json': JSON.stringify({ 'GET /fixture.wav': { file: 'demo.wav' } }),
    'demo.wav': wav,
    'public/actual.wav': wav,
  })
  const { url } = await startCli(t, project, ['Thumb.jsx', '--mocks', 'routes.json', '--port', String(await freePort())])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const stopped = page.waitForEvent('console', message => message.text().includes('canplay seek loop'))
  await page.goto(url)
  await stopped
  const frame = page.frameLocator('iframe')
  await frame.locator('audio[src="/actual.wav"][data-count="80"]').waitFor({state: 'attached'})
  const mock = frame.locator('audio[src="/fixture.wav"]')
  const count = Number(await mock.getAttribute('data-count'))
  assert.ok(count >= 12 && count < 80)
  await mock.evaluate(el => {
    el.dataset.done = 'true'
    el.currentTime = 1.5
  })
  await frame.locator('audio[src="/fixture.wav"][data-count="' + (count + 1) + '"]').waitFor({state: 'attached'})
  assert.equal(await mock.evaluate(el => el.currentTime), 1.5)
})

test('live mock routes keep prop edits and update the Auth control without a stream slot', async t => {
  const project = await makeReactProject(t, 'element-mocks-draft-', 'fixture', {
    'Greeting.tsx': `const greeting = await fetch('/greeting').then(r => r.json())
      export default function Greeting({ name = 'World' }: { name?: string }) {
        return <strong>{greeting} {name}</strong>
      }`,
    'routes.json': JSON.stringify({ 'GET /greeting': { json: 'Hello' } }),
  })
  const { url } = await startCli(t, project, ['Greeting.tsx', '--mocks', 'routes.json', '--port', String(await freePort())])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Hello World').waitFor()
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('tab', { name: 'Props' }).click()
  await page.getByRole('textbox', { name: 'name', exact: true }).fill('Taylor')
  await frame.getByText('Hello Taylor').waitFor()
  await page.getByRole('tab', { name: 'Stage' }).click()
  const auth = page.getByRole('button', { name: /^Auth:/ })
  assert.equal(await auth.count(), 0)
  const path = join(project, 'routes.json')
  await writeFile(path, JSON.stringify({ 'GET /greeting': { byAuth: {
    default: { json: 'Welcome' }, 'signed-in': { json: 'Hi' },
  } } }))
  await frame.getByText('Welcome Taylor').waitFor()
  await auth.click()
  await page.getByRole('menuitemradio', { name: 'Signed in' }).click()
  await frame.getByText('Hi Taylor').waitFor()
  await writeFile(path, JSON.stringify({ 'GET /greeting': { json: 'Bye' } }))
  await frame.getByText('Bye Taylor').waitFor()
  assert.equal(await auth.count(), 0)
})

test('a dropped mock stream recovers role changes and ignores stale responses', async t => {
  const project = await makeReactProject(t, 'element-mock-stream-', 'fixture', files)
  const { url } = await startCli(t, project, [...args, '--port', String(await freePort())])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.addInitScript(() => {
    window.streams = []
    window.EventSource = class extends EventSource {
      constructor(url) {
        super(url)
        if (this.url.endsWith('/mock-routes')) window.streams.push(this)
      }
    }
  })
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Card Sample').waitFor()
  const paused = Promise.withResolvers()
  await page.route('**/__show_element__/mock-routes', async route => {
    if (route.request().resourceType() === 'eventsource') return route.continue()
    await paused.promise
    await route.continue()
  })
  try {
    const snapshot = page.waitForRequest(req => req.url().endsWith('/mock-routes') && req.resourceType() === 'fetch')
    await page.evaluate(() => streams[0].dispatchEvent(new Event('error')))
    await snapshot
    await writeFile(join(project, args[2]), JSON.stringify({
      'POST /api/item': { byAuth: { default: { json: { name: 'Fallback' } }, auto: { json: { name: 'Synced' } } } },
    }))
    await waitForResponse(url, '/__show_element__/mock-routes', ['POST /api/item'])
  } finally {
    paused.resolve()
  }
  await frame.getByText('Card Synced').waitFor()
  await page.waitForFunction(() => streams[1]?.readyState === EventSource.OPEN)
  assert.equal(await page.evaluate(() => streams[0].readyState === EventSource.CLOSED && !streams[0].onmessage), true)
  await writeFile(join(project, args[2]), files[args[2]])
  await frame.getByText('Card Sample').waitFor()
})

test('attached mocks stay on the preview origin and preserve hot updates', async t => {
  const project = await makeTempDir(t, 'element-attached-mocks-')
  await linkDeps(project, ['vite', 'react', 'react-dom', '@vitejs/plugin-react'])
  await writeFiles(project, {
    ...files,
    [args[2]]: JSON.stringify({
      'POST /api/item': { byAuth: {
        default: { json: { name: 'Sample' } },
        'signed-out': { json: { name: 'Guest' } },
      } },
    }),
    'package.json': '{"name":"fixture","type":"module","devDependencies":{"vite":"*"}}',
    'vite.config.mjs': `import react from '@vitejs/plugin-react'
      export default {plugins:[react()],server:{host:'127.0.0.1', port:${await freePort()}, strictPort:true}}`,
    'index.html': '<div>Original app</div>',
  })
  const { origin } = await startVite(t, project, { root: project, logLevel: 'error' })
  const { url, api } = await startAttached(t, project, [...args, '--server', origin])
  assert.notEqual(new URL(url).origin, origin)
  assert.equal((await fetch(origin + '/api/item', { method: 'POST' })).headers.get('x-element-mock'), null)
  const page = await newPage(t)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.getByText('Card Sample').waitFor()
  await writeFile(join(project, 'Card.jsx'), files['Card.jsx'].replace('Card {text}', 'Updated {text}'))
  await frame.getByText('Updated Sample').waitFor()
  const path = join(project, args[2])
  await writeFile(path, JSON.stringify({ 'POST /api/item': { byAuth: {
    default: { json: { name: 'Member' } },
    'signed-out': { json: { name: 'Visitor' } },
  } } }))
  await waitForResponse(url, '/api/item', { name: 'Member' }, 'POST')
  await sendJson(api, { stage: { auth: 'signed-out' } })
  await frame.getByText('Updated Visitor').waitFor({ timeout: 5000 })
  await writeFile(path, files[args[2]])
  await frame.getByText('Updated Sample').waitFor({timeout: 5000})
  await writeFile(path, JSON.stringify({ 'POST /api/item': { byAuth: {
    default: { json: { name: 'Unknown' } },
    'signed-out': { json: { name: 'Returned' } },
  } } }))
  await frame.getByText('Updated Returned').waitFor({timeout: 5000})
})

test('invalid mocks and media outside the fixture directory fail before serving', async t => {
  const project = await makeReactProject(t, 'element-mock-errors-', 'fixture', {
    ...files, 'outside.mp4': 'outside', 'invalid.json': '{"GET /item":{"json":null,"status":204}}',
  })
  const result = runCli(['Card.jsx', '--mocks', 'invalid.json'], { cwd: project })
  assert.match(result.stderr, /--mocks invalid.json: Invalid JSON response status/)
  const { loadMocks } = await tsImport('../engine/mocks.ts', import.meta.url)
  const file = join(project, args[2])
  await symlink(join(project, 'outside.mp4'), join(project, 'test fixtures/link.mp4'))
  await writeFile(file, JSON.stringify({ 'GET /item': { byAuth: { 'signed-in': { json: {} } } } }))
  await assert.rejects(loadMocks(file), /default response/)
  await writeFile(file, JSON.stringify({ 'GET /item': { byAuth: { default: { json: {} }, guest: { json: {} } } } }))
  await assert.rejects(loadMocks(file), /invalid auth mode/)
  for (const name of ['link.mp4', '../outside.mp4', 'routes.json']) {
    await writeFile(file, JSON.stringify({ 'GET /movie': { file: name } }))
    await assert.rejects(loadMocks(file), /inside the mocks directory/)
  }
})

test('auth-dependent fetch and XHR use the current role even with module caches', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-role-', 'fixture', {
    'Card.jsx': `import {useEffect, useState} from 'react'
      let cache
      export default function Card(){
        const [text,set] = useState('')
        useEffect(()=>{
          cache ??= Promise.all([
            fetch(new Request('/api/item?x=1', {method:'POST', body:'test'})).then(async r=>r.status+' '+(await r.json()).name),
            new Promise(resolve=>{
              const xhr = new XMLHttpRequest()
              xhr.open('POST','/api/item')
              xhr.onload = ()=>resolve(JSON.parse(xhr.responseText).name)
              xhr.send()
            })
          ])
          cache.then(values=>set(values.join(' ')))
        },[])
        return <strong>{text}</strong>
      }`,
    'element.config.tsx': `export default {auth:{sessions:{'Équipe A':{user:{name:'A'}}}}}`,
    [args[2]]: JSON.stringify({
      'POST /api/item': { byAuth: {
        default: { status: 401, json: { name: 'Denied' } },
        'signed-in': { json: { name: 'Member' } },
        'session:Équipe A': { json: { name: 'Admin' } },
        auto: { json: { name: 'Project' } },
      } },
    }),
  })
  const { api, url } = await startCli(t, project, [...args, '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  const leaked = []
  page.on('request', r => {
    if (!r.url().includes('/api/item') && r.headers()['x-element-auth']) leaked.push(r.url())
  })
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const expect = text => frame.getByText(text, { exact: true }).waitFor({ timeout: 5000 })
  await expect('200 Project Project')
  const select = auth => sendJson(api, { stage: { auth } })
  await select('session:Équipe A')
  await expect('200 Admin Admin')
  await select('signed-out')
  await expect('401 Denied Denied')
  await select('signed-in')
  await expect('200 Member Member')
  await select('loading')
  await select('session:Équipe A')
  await select('auto')
  await expect('200 Project Project')
  assert.deepEqual(leaked, [])
  assert.equal((await fetch(new URL('/api/item', url), { method: 'POST' })).status, 401)
})

test('component and wrapper imports receive the selected role on first load and after switching', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-role-import-', 'fixture', {
    'Card.jsx': `const item = await fetch('/api/item').then(r=>r.json())
      export function First(){ return <span>{item.name}</span> }
      export function Second(){ return <span>{item.name}</span> }`,
    'element.config.jsx': `const item = await fetch('/api/item').then(r=>r.json())
      export default {wrapper:({children})=><strong>{item.name}/{children}</strong>}`,
    [args[2]]: JSON.stringify({
      'GET /api/item': { byAuth: {
        default: { status: 401, json: { name: 'Fallback' } },
        'signed-out': { json: { name: 'Guest' } },
        'signed-in': { json: { name: 'Member' } },
      } },
    }),
  })
  for (const compare of [false, true]) {
    const target = compare ? ['compare', ...args] : [...args, '--export', 'First']
    const { api, url, stop } = await startCli(t, project, [...target, '--auth', 'signed-in', '--port', String(await freePort())],
      { withApi: true, stream: compare ? 'stderr' : 'stdout' })
    const page = await newPage(t)
    const modes = []
    page.on('request', r => {
      if (r.url().endsWith('/api/item')) modes.push(r.headers()['x-element-auth'])
    })
    const check = async name => {
      for (const title of compare ? ['Variant First', 'Variant Second'] : ['Component preview']) {
        const text = page.frameLocator('iframe[title="' + title + '"]').locator('strong').filter({ hasText: name + '/' + name })
        await text.waitFor({ timeout: 5000 })
        assert.equal(await text.textContent(), name + '/' + name)
      }
    }
    await page.goto(url)
    await check('Member')
    await sendJson(api, { stage: { auth: 'signed-out' } })
    await check('Guest')
    await page.reload()
    await check('Guest')
    if (!compare) {
      const direct = page.frames().find(frame => frame.parentFrame() === page.mainFrame()).url()
      await page.goto(direct)
      await page.locator('strong').filter({ hasText: 'Guest/Guest' }).waitFor({ timeout: 5000 })
    }
    assert.ok(modes.length >= 6)
    assert.ok(modes.every(m => m === 'signed-in' || m === 'signed-out'))
    await page.close()
    await stop()
  }
})

test('switching auth recovers from an import still waiting on the previous role', { timeout: 15000 }, async t => {
  const project = await makeReactProject(t, 'element-role-pending-', 'fixture', {
    'Card.jsx': `const data = await fetch('/api/item').then(r => r.json())
      if (data.pending) {
        document.body.dataset.waiting = 'true'
        await new Promise(() => {})
      }
      export default function Card() { return <span>{data.name}</span> }`,
    [args[2]]: JSON.stringify({
      'GET /api/item': { byAuth: {
        default: { json: { name: 'Guest' } },
        'signed-in': { json: { pending: true } },
      } },
    }),
  })
  const { api, url } = await startCli(t, project, [...args, '--auth', 'signed-in', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url, { waitUntil: 'commit' })
  const frame = page.frameLocator('iframe')
  await frame.locator('body[data-waiting]').waitFor({ state: 'attached', timeout: 3000 })
  await sendJson(api, { stage: { auth: 'signed-out' } })
  await frame.getByText('Guest').waitFor({ timeout: 3000 })
})

test('a busy comparison prioritizes the chosen role and never reveals an old role when changing tabs', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-role-tabs-', 'fixture', {
    'Card.jsx': `const item = await fetch('/api/item').then(r=>r.json())
      if (item.wait && window.frameElement.title === 'Variant First') {
        document.body.dataset.pending = 'true'
        await new Promise(()=>{})
      }
      export function First(){ return <strong>{item.name}</strong> }
      export function Second(){ return <strong>{item.name}</strong> }
      export function Third(){ return <strong>{item.name}</strong> }`,
    [args[2]]: JSON.stringify({
      'GET /api/item': { byAuth: {
        default: { json: { name: 'Guest', wait: true } },
        'signed-in': { json: { name: 'Member' } },
        loading: { json: { name: 'Pending' } },
      } },
    }),
  })
  const { url } = await startCli(t, project, ['compare', ...args, '--auth', 'signed-in', '--port', String(await freePort())],
    { withApi: true, stream: 'stderr' })
  const page = await newPage(t)
  await page.goto(url)
  const names = ['First', 'Second', 'Third']
  const frame = name => page.frameLocator('iframe[title="Variant ' + name + '"]')
  const auth = page.locator('.cmp-view select')
  for (const name of names) await frame(name).getByText('Member').waitFor()
  await page.locator('.cmp-board[data-id=First] .cmp-cover').click()
  // Hold the incoming navigation so the old document is still attached.
  // Visibility inside the child document alone ignores a hidden parent iframe.
  const second = page.locator('iframe[title="Variant Second"]')
  const child = await (await second.elementHandle()).contentFrame()
  const { promise, resolve } = Promise.withResolvers()
  const navigating = Promise.withResolvers()
  await page.route('**/*', route => {
    const request = route.request()
    if (request.isNavigationRequest() && request.frame() === child) {
      navigating.resolve()
      return promise.then(() => route.continue())
    }
    return route.continue()
  })
  try {
    await auth.selectOption('signed-out')
    await frame('First').locator('body[data-pending]').waitFor({ state: 'attached' })
    await page.getByRole('tab', { name: 'Second' }).click()
    assert.equal(await page.locator('[data-live]').getAttribute('data-id'), 'Second')
    await navigating.promise
    assert.deepEqual(await second.evaluate(el => [
      el.contentDocument.querySelector('strong')?.textContent,
      getComputedStyle(el).visibility,
    ]), ['Member', 'hidden'])
  } finally {
    resolve()
  }
  await frame('Second').getByText('Guest').waitFor({ timeout: 5000 })
  await second.waitFor({ state: 'visible', timeout: 5000 })
  await auth.selectOption('loading')
  await page.locator('.cmp-back').click()
  for (const name of names) await frame(name).getByText('Pending').waitFor({ timeout: 5000 })
  await page.locator('.cmp-head select').selectOption('signed-in')
  for (const name of names) await frame(name).getByText('Member').waitFor({ timeout: 5000 })
  const manifest = join(project, args[2])
  await writeFile(manifest, JSON.stringify({ 'GET /api/item': { json: { name: 'Plain' } } }))
  for (const name of names) await frame(name).getByText('Plain').waitFor({ timeout: 5000 })
  await writeFile(manifest, JSON.stringify({ 'GET /api/item': { byAuth: {
    default: { json: { name: 'Guest' } },
    'signed-in': { json: { name: 'Restored' } },
  } } }))
  for (const name of names) await frame(name).getByText('Restored').waitFor({ timeout: 5000 })
})

test('single previews conceal the previous account during a slow role switch and ignore old reports', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-account-switch-', 'fixture', {
    'Card.jsx': `const user = await fetch('/api/user').then(r=>r.json())
      export default function Card(){return <button>{user.name}</button>}`,
    [args[2]]: JSON.stringify({
      'GET /api/user': { byAuth: {
        default: { json: { name: 'Guest' } },
        'signed-in': { json: { name: 'Member' } },
      } },
    }),
  })
  const { url, api } = await startCli(t, project, [...args, '--auth', 'signed-in', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url)
  const iframe = page.locator('iframe[title="Component preview"]')
  const content = iframe.contentFrame()
  await content.getByText('Member').waitFor()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  await page.route('**/*', route => {
    if (route.request().isNavigationRequest()) {
      started.resolve()
      return gate.promise.then(() => route.continue())
    }
    return route.continue()
  })
  try {
    const next = await (await sendJson(api, { stage: { auth: 'signed-out' } })).json()
    await started.promise
    const state = await iframe.evaluate(el => [
      el.contentDocument.querySelector('button').textContent, getComputedStyle(el).visibility, el.inert,
    ])
    assert.deepEqual(state, ['Member', 'hidden', true])
    await iframe.evaluate((el, revision) => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: location.origin, source: el.contentWindow,
        data: { type: 'show-element:error', revision, error: null, providers: [] },
      }))
    }, next.revision)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await iframe.isVisible(), false)
    assert.equal((await (await fetch(api + '/render')).json()).status, 'pending')
  } finally {
    gate.resolve()
  }
  await content.getByText('Guest').waitFor({ timeout: 5000 })
  await iframe.waitFor({ state: 'visible', timeout: 5000 })
  assert.equal(await iframe.evaluate(el => el.inert), false)
  await content.getByRole('button', { name: 'Guest' }).click()
})

test('a newer auth selection supersedes a stalled role navigation', { timeout: 20000 }, async t => {
  const project = await makeReactProject(t, 'element-supersede-', 'fixture', {
    'Card.jsx': `const user = await fetch('/api/user').then(r => r.json())
      export default function Card(){return <button>{user.name}</button>}`,
    [args[2]]: JSON.stringify({
      'GET /api/user': { byAuth: {
        default: { json: { name: 'Guest' } },
        'signed-in': { json: { name: 'Member' } },
        'loading': { json: { name: 'Loading' } },
      } },
    }),
  })
  const { url, api } = await startCli(t, project, [...args, '--auth', 'signed-in', '--port', String(await freePort())], { withApi: true })
  const page = await newPage(t)
  await page.goto(url)
  const iframe = page.locator('iframe[title="Component preview"]')
  const content = iframe.contentFrame()
  await content.getByText('Member').waitFor()
  // First switch to a third role, then reverse a switch back to the starting role.
  for (const previous of ['Member', 'Guest']) {
    const gate = Promise.withResolvers()
    let navigations = 0
    const holdFirst = async route => {
      if (route.request().isNavigationRequest() && ++navigations === 1) {
        await gate.promise
        // Chromium cancels the first request when the second navigation commits.
        if (route.request().failure()) return
      }
      await route.continue()
    }
    await page.route('**/*', holdFirst)
    try {
      const started = page.waitForRequest(r => r.isNavigationRequest(), { timeout: 4000 })
      await sendJson(api, { stage: { auth: 'loading' } })
      await started
      assert.deepEqual(await iframe.evaluate(el => [
        el.contentDocument.querySelector('button').textContent, el.inert,
      ]), [previous, true])
      await sendJson(api, { stage: { auth: 'signed-out' } })
      await iframe.waitFor({ state: 'visible', timeout: 3000 })
      await content.getByText('Guest').waitFor({ timeout: 3000 })
      assert.equal(await iframe.evaluate(el => el.inert), false)
      assert.equal(navigations, 2)
    } finally {
      gate.resolve()
      await page.unroute('**/*', holdFirst)
    }
  }
})

test('local iframe samples mount the selected export with its preset only in a child frame', async t => {
  const project = await makeReactProject(t,'element-embed-','embed',{
    'Card.jsx': 'export default function Card(){ return <iframe src="/embed/demo?export=Other" /> }',
    'Child.jsx': 'export function Demo({title}){return <h1>{title}</h1>}',
    'samples.json':JSON.stringify({
      embeds:{'/embed/demo':{file:'Child.jsx',export:'Demo'}},
      presets:{'Child.jsx':{Demo:{title:'Local demo'}}},
    }),
  })
  const {url} = await startCli(t,project,['Card.jsx','--samples','samples.json'])
  const page = await newPage(t)
  await page.goto(url)
  await page.frameLocator('iframe').frameLocator('iframe').getByText('Local demo').waitFor({timeout:8000})
  const response = await fetch(new URL('/embed/demo',url))
  assert.doesNotMatch(await response.text(),/show-element-input/)
})

test('sample modules replace only the named importer and treat strings as data', async t => {
  const project = await makeReactProject(t,'element-imports-','imports',{
    'Card.jsx': `import { enabled, user, load, useAccount } from './sdk'
      import { actual } from './other'
      const title = await load().then(result => result.title)
      const account = useAccount()
      if (useAccount().fetchName !== account.fetchName || await account.fetchName() !== 'Local' || account.busy()) throw Error('Invalid hook fixture')
      export default function Card(){ return <p>{enabled && user().name} {actual} {title}</p> }`,
    'sdk.js': "export const enabled = false, user = () => ({name:'real'})",
    'other.js': "import { user } from './sdk'; export const actual = user().name",
    'samples.json':JSON.stringify({imports:{'Card.jsx':{'./sdk':{
      useAccount:{$showElement:{returns:{$showElement:{object:{
        fetchName:{$showElement:{resolves:'Local'}}, busy:{$showElement:{returns:false}},
      }}}}},
      load:{$showElement:{resolves:{title:'Async result'}}},
      enabled:true,user:{$showElement:{returns:{name:'Demo "user"'}}},
    }}}}),
  })
  const {url} = await startCli(t,project,['Card.jsx','--samples','samples.json'])
  const page = await newPage(t)
  await page.goto(url)
  await page.frameLocator('iframe').getByText('Demo "user" real Async result').waitFor({timeout:8000})
})

for (const compare of [false, true]) {
  test(`a failed role reload retries only the affected ${compare ? 'comparison board' : 'single preview'}`, { timeout: 20000 }, async t => {
    const project = await makeReactProject(t, 'element-role-retry-', 'fixture', {
      'Card.jsx': `const item = await fetch('/api/item').then(r=>r.json())
        export function First(){ return <button>{item.name}</button> }
        export function Second(){ return <button>{item.name}</button> }`,
      [args[2]]: JSON.stringify({
        'GET /api/item': { byAuth: {
          default: { json: { name: 'Guest' } },
          'signed-in': { json: { name: 'Member' } },
        } },
      }),
    })
    const command = compare ? ['compare', ...args] : [...args, '--export', 'First']
    const { url, api } = await startCli(t, project, [...command, '--auth', 'signed-in', '--port', String(await freePort())],
      { withApi: true, stream: compare ? 'stderr' : 'stdout' })
    const page = await newPage(t)
    await page.goto(url)
    const iframe = page.locator(compare ? 'iframe[title="Variant First"]' : 'iframe[title="Component preview"]')
    const other = page.locator('iframe[title="Variant Second"]')
    await iframe.contentFrame().getByText('Member').waitFor()
    if (compare) await other.contentFrame().getByText('Member').waitFor()
    let child = await (await iframe.elementHandle()).contentFrame()
    await page.route('**/*', route => route.request().isNavigationRequest() && route.request().frame() === child
      ? route.fulfill({ status: 503, contentType: 'text/html', body: 'Unavailable' })
      : route.continue())
    await sendJson(api, { stage: { auth: 'signed-out' } })
    const retry = page.getByRole('button', { name: 'Retry preview' })
    await retry.waitFor({ timeout: 4000 })
    assert.equal(await iframe.evaluate(el => el.inert && el.parentElement.matches('[aria-busy]')), true)
    if (compare) {
      await other.contentFrame().getByText('Guest').waitFor()
      await other.contentFrame().locator('button').evaluate(el => el.dataset.kept = 'yes')
    }
    await retry.click()
    await iframe.contentFrame().getByText('Guest').waitFor()
    await iframe.waitFor({ state: 'visible' })
    assert.equal(await iframe.evaluate(el => el.inert), false)
    assert.equal(await retry.count(), 0)
    if (compare) assert.equal(await other.contentFrame().locator('button').getAttribute('data-kept'), 'yes')

    // A broken document has no auth observer. Choosing another role
    // should recover it even without clicking the retry button.
    child = await (await iframe.elementHandle()).contentFrame()
    await sendJson(api, { stage: { auth: 'signed-in' } })
    await retry.waitFor({ timeout: 4000 })
    await sendJson(api, { stage: { auth: 'signed-out' } })
    await iframe.contentFrame().getByText('Guest').waitFor()
    await iframe.waitFor({ state: 'visible' })
    assert.equal(await retry.count(), 0)
  })
}

test('live directory auth refreshes import-time data and rejects incomplete saves', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-live-role-', 'fixture', {
    'Card.jsx': `const user = await fetch('/api/user').then(r => r.json())
      export default function Card(){ return <button>{user.name}</button> }`,
    'samples.json': '{}',
    'routes.json': JSON.stringify({
      'GET /api/user': { byAuth: {
        default: { json: { name: 'Guest' } },
        'signed-in': { json: { name: 'Member' } },
      } },
    }),
  })
  const { url, output } = await startCli(t, project, ['.', '--mocks', 'routes.json', '--samples', 'samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const requests = []
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/user') requests.push(req.headers()['x-element-auth'])
  })
  await page.goto(url)
  await page.getByRole('link', { name: 'Card.jsx' }).click()
  const frame = page.frameLocator('iframe')
  const at = name => frame.getByRole('button', { name, exact: true }).waitFor()
  await at('Guest')
  const file = join(project, 'samples.json')
  await writeFile(file, JSON.stringify({ auth: { 'Card.jsx': 'signed-in' } }))
  await at('Member')
  await writeFile(file, '{"auth":')
  const deadline = Date.now() + 5000
  while (!output().includes('--samples keeping previous samples') && Date.now() < deadline) await page.waitForTimeout(25)
  assert.match(output(), /--samples keeping previous samples/)
  await at('Member')
  await writeFile(file, '{}')
  await at('Guest')
  assert.deepEqual(requests, ['auto', 'signed-in', 'auto'])
})

test('standalone import fixtures match aliases before Vite expansion and can isolate app router history', { timeout: 30000 }, async t => {
  const samples = { imports: {
    'App.jsx': {
      '@/state': { label: 'fixture' },
      'react-router-dom': { createBrowserRouter: { $showElement: { memoryRouter: '/tasks/7?q=data' } } },
    },
  } }
  const app = await makeReactProject(t, 'element-router-import-', 'router', {
    'vite.config.js': `
      import {fileURLToPath} from 'node:url'
      export default {resolve:{alias:{'@':fileURLToPath(new URL('./src',import.meta.url))}}}
    `,
    'node_modules/react-router-dom/package.json': '{"name":"react-router-dom","main":"index.js"}',
    'node_modules/react-router-dom/index.js': `
      export const version = 'real'
      export function createBrowserRouter(){return 'browser'}
      export function createMemoryRouter(routes, opts){
        return [routes[0].id, opts.basename, opts.initialEntries[0]].join(' ')
      }
    `,
    'src/state.js': "export const label = 'original'",
    'src/sibling.js': `
      import {label} from '@/state'
      import {createBrowserRouter} from 'react-router-dom'
      export const actual = label + ' ' + createBrowserRouter()
    `,
    'App.jsx': `
      import {createBrowserRouter, version} from 'react-router-dom'
      import {label} from '@/state'
      import {actual} from './src/sibling'
      const route = createBrowserRouter([{id:'task'}],{basename:'/tasks'})
      export default function App(){return <p>{[route,version,label,actual].join(' ')}</p>}
    `,
    'samples.json': JSON.stringify(samples),
  })
  const {url} = await startCli(t,app,['.','--samples','samples.json'])
  const page = await newPage(t)
  await page.goto(url)
  await page.getByRole('link', {name:'App.jsx'}).click()
  await page.frameLocator('iframe').getByText('task /tasks /tasks/7?q=data real fixture original browser').waitFor({timeout:8000})
})

test('memoryRouter requires a local path and an unambiguous router module', async () => {
  const {importSamplesPlugin} = await tsImport('../engine/import-samples.ts', import.meta.url)
  const plugin = (path, pkg = 'react-router', extra = {}) => importSamplesPlugin('.', new Map([
    ['App.jsx',new Map([[pkg,{ createBrowserRouter: { $showElement: { memoryRouter: path } }, ...extra }]])],
  ]))
  for (const path of [42, 'https://example.org', '//external', '/\\external', '']) {
    assert.throws(()=>plugin(path), /local path/)
  }
  assert.throws(()=>plugin('/', 'other'), /sole createBrowserRouter/)
  assert.throws(()=>plugin('/', 'react-router', {other:42}), /sole createBrowserRouter/)
})
