import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright'
import { browserPages, cli, makeReactProject, packageRoot, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

const variants = `
  /** Solid and full width: the loudest option. */
  export const Solid = () => <button style={{ width: 280, height: 48, background: 'teal', color: 'white' }}>Pay (solid)</button>

  /** Outlined, quieter. */
  export const Outline = () => <button style={{ border: '1px solid teal' }}>Pay (outline)</button>
`

/** A comparison of two buttons; resolves with the compare run (url, api, stdout, exited). */
async function startComparison(t, args = []) {
  const project = await makeReactProject(t, 'element-mcp-', 'mcp-fixture', { 'src/Cta.tsx': variants })
  return startCli(t, project, ['compare', 'src/Cta.tsx', '--question', 'Which button?', '--no-open', ...args], { withApi: true, stream: 'stderr' })
}

/** Starts `show-element mcp` and returns `request(method, params)` and `call(tool, args)` over its stdio. */
async function startMcp(t, browser) {
  // Ubuntu runners permit sandboxed Chrome at its installed path. Keep
  // the normal browser sandbox enabled when testing the capture process.
  const env = { ...process.env }
  if (process.platform === 'linux' && existsSync('/usr/bin/google-chrome')) env.SHOW_ELEMENT_BROWSER = '/usr/bin/google-chrome'
  else if (existsSync(chromium.executablePath())) env.SHOW_ELEMENT_BROWSER = chromium.executablePath()
  if (browser) env.SHOW_ELEMENT_BROWSER = browser
  const child = spawn(process.execPath, [cli, 'mcp'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
  const exited = once(child, 'exit')
  t.after(async () => {
    child.stdin.end()
    await exited
  })
  const pending = new Map()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  let next = 1
  const request = (method, params) => new Promise((resolve) => {
    const id = next++
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name, args) => (await request('tools/call', { name, arguments: args })).result
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  return { init, request, call, exited, child }
}

/** Width and height of a PNG data URL. */
function pngSize(dataUrl) {
  const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

test('show-element mcp shows a comparison as pictures and records the pick', { timeout: 90000 }, async (t) => {
  const [run, mcp] = await Promise.all([startComparison(t), startMcp(t)])
  const { version } = JSON.parse(await readFile(new URL('package.json', 'file://' + packageRoot), 'utf8'))
  assert.equal(mcp.init.result.serverInfo.version, version)

  // The model sees show_compare; the view's own tools are only for the view.
  const { tools } = (await mcp.request('tools/list')).result
  const uri = tools[0]._meta.ui.resourceUri
  assert.deepEqual(tools.map(({ name, _meta }) => [name, _meta.ui.resourceUri, _meta.ui.visibility]), [
    ['show_compare', uri, undefined],
    ['compare_pictures', uri, ['app']],
    ['send_choice', uri, ['app']],
    ['await_choice', uri, ['app']],
  ])
  // Chat apps cache tool definitions, so an older release's view address still answers.
  for (const address of [uri, 'ui://show-element/compare-0.0.1.html']) {
    const [content] = (await mcp.request('resources/read', { uri: address })).result.contents
    assert.equal(content.mimeType, 'text/html;profile=mcp-app')
    assert.match(content.text, /ui\/initialize/)
  }

  const shown = await mcp.call('show_compare', { api: run.api })
  assert.equal(shown.isError, undefined)
  assert.deepEqual(shown.structuredContent, {
    api: run.api,
    previewUrl: run.url,
    round: 0,
    question: 'Which button?',
    variants: [{ id: 'Solid', caption: 'Solid and full width: the loudest option.' }, { id: 'Outline', caption: 'Outlined, quieter.' }],
  })

  // Each picture is cropped to its option plus a 32px margin, at twice its real size, however far the compare
  // page zooms out to fit the options side by side.
  const { pictures, scale } = (await mcp.call('compare_pictures', { api: run.api })).structuredContent
  assert.equal(scale, 2)
  assert.deepEqual(Object.keys(pictures), ['Solid', 'Outline'])
  const [solidWidth, solidHeight] = pngSize(pictures.Solid)
  assert.ok(Math.abs(solidWidth - (280 + 2 * 32) * 2) <= 4, String(solidWidth))
  const [outlineWidth] = pngSize(pictures.Outline)
  assert.ok(solidWidth > outlineWidth, `${solidWidth} vs ${outlineWidth}`)
  assert.ok(solidHeight < 600, String(solidHeight))

  // No answer yet; then one given on the live page reaches the view.
  assert.equal((await mcp.call('await_choice', { api: run.api })).structuredContent.choice, null)
  const recorded = await mcp.call('send_choice', { api: run.api, go: 'Outline', comment: 'a bit bolder' })
  assert.equal(recorded.isError, undefined)
  // Without --keep the compare command prints the answer and ends.
  const [code] = await run.exited
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(run.stdout()), { file: 'src/Cta.tsx', go: 'Outline', comment: 'a bit bolder', viewing: null })
  const ended = await mcp.call('show_compare', { api: run.api })
  assert.equal(ended.isError, true)
  assert.match(ended.content[0].text, /has ended/)
})

test('committed null and text variants finish capture without waiting for an element', { timeout: 18000 }, async t => {
  const project = await makeReactProject(t, 'element-empty-', 'empty-fixture', {
    'Options.tsx': 'export const Empty = () => null; export const Plain = () => "Hello"',
  })
  const run = await startCli(t, project, ['compare', 'Options.tsx'], { withApi: true, stream: 'stderr' })
  const mcp = await startMcp(t)
  const result = await mcp.call('compare_pictures', { api: run.api })
  assert.equal(result.isError, undefined, result.content[0].text)
  assert.deepEqual(Object.keys(result.structuredContent.pictures), ['Empty', 'Plain'])
})

test('a stalled image cannot block comparison pictures', { timeout: 18000 }, async t => {
  let requested = false
  const images = createServer(() => { requested = true }) // Intentionally never respond.
  images.listen(0, '127.0.0.1')
  await once(images, 'listening')
  t.after(() => {
    images.close()
    images.closeAllConnections()
  })
  const project = await makeReactProject(t, 'element-image-', 'image-fixture', {
    'Options.tsx': 'export const Slow = () => <img width="40" height="40" src="http://127.0.0.1:' + images.address().port + '/slow.png"/>; export const Plain = () => <button>OK</button>',
  })
  const run = await startCli(t, project, ['compare', 'Options.tsx'], { withApi: true, stream: 'stderr' })
  const mcp = await startMcp(t)
  const result = await mcp.call('compare_pictures', { api: run.api })
  assert.equal(requested, true)
  assert.equal(result.isError, undefined, result.content[0].text)
  assert.deepEqual(Object.keys(result.structuredContent.pictures), ['Slow', 'Plain'])
})

test('a browser that exits during capture leaves the MCP server responsive', { timeout: 30000 }, async t => {
  // Node exits immediately on the unsupported Chrome switches.
  const [run, mcp] = await Promise.all([startComparison(t), startMcp(t, process.execPath)])
  const result = await mcp.call('compare_pictures', { api: run.api })
  assert.equal(result.isError, true)
  assert.deepEqual((await mcp.request('ping')).result, {})
})

test('show-element mcp only talks to local Element sessions', { timeout: 30000 }, async (t) => {
  const mcp = await startMcp(t)
  for (const api of ['https://example.com/api/previews/1', 'http://127.0.0.1:1/somewhere', 'file:///etc/passwd', 42]) {
    const result = await mcp.call('show_compare', { api })
    assert.equal(result.isError, true, String(api))
    assert.match(result.content[0].text, /API URL that show-element compare printed/)
  }
  assert.equal((await mcp.request('tools/call', { name: 'nope', arguments: {} })).error.code, -32602)
  assert.equal((await mcp.request('nope/nope')).error.code, -32601)
  // The chat app lets go of the server by closing its input.
  mcp.child.stdin.end()
  const [code] = await mcp.exited
  assert.equal(code, 0)
})

/**
 * Opens the options view in a page that plays the chat app: it relays the view's tool calls to the real MCP
 * server and records the messages the view sends to the chat.
 */
async function openView(t, mcp, toolResult, hostContext = {}) {
  const page = await newPage(t)
  const [content] = (await mcp.request('resources/read', { uri: 'ui://show-element/compare.html' })).result.contents
  const messages = []
  await page.exposeFunction('callTool', (name, args) => mcp.call(name, args))
  await page.exposeFunction('chatMessage', (text) => messages.push(text))
  await page.setContent(`<iframe id="view" style="width:640px;height:600px;border:0"></iframe><script>
    const view = document.getElementById('view')
    const reply = (id, result) => view.contentWindow.postMessage({ jsonrpc: '2.0', id, result }, '*')
    addEventListener('message', async ({ data: m }) => {
      if (m.method === 'ui/initialize') return reply(m.id, { protocolVersion: '2026-01-26', hostCapabilities: {}, hostContext: ${JSON.stringify(hostContext)} })
      if (m.method === 'ui/notifications/initialized') return view.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: ${JSON.stringify(toolResult)} }, '*')
      if (m.method === 'tools/call') return reply(m.id, await callTool(m.params.name, m.params.arguments))
      if (m.method === 'ui/message') { chatMessage(m.params.content[0].text); return reply(m.id, {}) }
      if (m.id != null && m.method) reply(m.id, {})
    })
    view.srcdoc = ${JSON.stringify(content.text).replaceAll('</', '<\\/')}
  </script>`)
  return { view: page.frameLocator('#view'), messages }
}

test('the options view sends a pick to the session and the chat', { timeout: 90000 }, async (t) => {
  const [run, mcp] = await Promise.all([startComparison(t, ['--keep']), startMcp(t)])
  const shown = await mcp.call('show_compare', { api: run.api })
  const { view, messages } = await openView(t, mcp, shown)

  await view.getByText('Which button?').waitFor()
  // The pictures arrive after the cards and show at their CSS size (half their pixels).
  const outline = view.getByRole('img', { name: 'Option Outline' })
  await view.locator('img.loaded').nth(1).waitFor()
  const [width, natural] = await outline.evaluate((img) => [img.getBoundingClientRect().width, img.naturalWidth])
  assert.equal(width, natural / 2)

  const send = view.getByRole('button', { name: 'Send' })
  assert.equal(await send.isDisabled(), true)
  await view.getByRole('button', { name: /^Option Outline/ }).click()
  await view.getByRole('textbox', { name: 'Note' }).fill('a bit bolder')
  await send.click()
  await view.getByText('Sent: Go with Outline: a bit bolder').waitFor()
  assert.deepEqual(messages, ['Go with Outline: a bit bolder'])
  assert.deepEqual(await (await fetch(run.api + '/choice')).json(), { go: 'Outline', comment: 'a bit bolder', viewing: null })
  assert.equal(await view.getByRole('button', { name: /^Option Solid/ }).isDisabled(), true)
})

test('the options view shows an answer given on the live page without sending it again', { timeout: 90000 }, async (t) => {
  const [run, mcp] = await Promise.all([startComparison(t, ['--keep']), startMcp(t)])
  const shown = await mcp.call('show_compare', { api: run.api })
  const { view, messages } = await openView(t, mcp, shown)
  await view.getByRole('button', { name: /^Option Solid/ }).waitFor()

  await sendJson(run.api + '/choice', { go: 'Solid', comment: '' }, 'POST')
  await view.getByText('Answered on the live page: Go with Solid').waitFor()
  assert.equal(await view.getByRole('button', { name: /^Option Solid/ }).getAttribute('aria-pressed'), 'true')
  assert.equal(await view.getByRole('button', { name: 'Send' }).isDisabled(), true)
  assert.deepEqual(messages, [])

  // A chat reopened later shows the answer that was already given.
  const reopened = await openView(t, mcp, shown)
  await reopened.view.getByText('Answered: Go with Solid').waitFor()
  assert.deepEqual(reopened.messages, [])

  await sendJson(run.api, { question: 'New round' })
  const stale = await openView(t, mcp, shown)
  await stale.view.getByRole('button', { name: /^Option Solid/ }).click()
  await stale.view.getByRole('button', { name: 'Send' }).click()
  await stale.view.getByText(/comparison changed/).waitFor()
  assert.deepEqual(stale.messages, [])
  assert.equal((await fetch(run.api + '/choice')).status, 204)
})

test('the options view follows the chat app\'s theme', { timeout: 90000 }, async (t) => {
  const [run, mcp] = await Promise.all([startComparison(t, ['--keep']), startMcp(t)])
  const shown = await mcp.call('show_compare', { api: run.api })
  const { view } = await openView(t, mcp, shown, { theme: 'dark' })
  await view.getByText('Which button?').waitFor()
  const theme = () => view.locator('html').evaluate((html) => [html.dataset.theme, html.style.colorScheme, getComputedStyle(document.body).color])
  assert.deepEqual(await theme(), ['dark', 'dark', 'rgb(240, 240, 240)'])
})
