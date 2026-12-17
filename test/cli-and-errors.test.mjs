import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as httpServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserPages, fakeOpener, freePort, makeReactProject, makeTempDir, packageRoot, runCli, sendJson, startCli, writeFiles } from './helpers.mjs'

const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
const newPage = browserPages()

const makeProject = (t) =>
  makeReactProject(t, 'element-cli-errors-', 'cli-fixture', {
    'src/Greeting.jsx': `
      import { useState } from 'react'
      export default function Greeting({ name = 'World', excited = false }) {
        const [clicks, setClicks] = useState(0)
        return <button onClick={() => setClicks(c => c + 1)}>Hello {name}{excited ? '!' : '.'} {clicks}</button>
      }
    `,
    'src/Legacy.js': `export function Legacy({ label = 'From JS' }) { return <em data-testid="legacy">{label}</em> }`,
    'src/Throws.tsx': `export default function Throws() { throw new Error('Kaboom: the widget exploded') }`,
    'src/HookError.tsx': `export default function HookError() {
      if (sessionStorage.reloaded) return <p>Recovered</p>
      const error = new TypeError("Cannot read properties of null (reading 'useMemo')")
      error.stack = error.toString() + "\\n    at exports.useMemo (http://localhost/node_modules/.vite/deps/chunk.js:1:10)"
      throw error
    }`,
    'src/NullProp.tsx': `export default function NullProp({data = null}) { return data.useMemo() }`,
    'src/Lookup.tsx': `export default function Lookup({ id }) { const { provider } = {}[id]; return <p>{provider}</p> }`,
    'src/NeedsProps.tsx': `export default function NeedsProps({ user }: { user: { name: string } }) { return <p>{user.name}</p> }`,
    'src/NeedsContext.tsx': `
      import { createContext, useContext } from 'react'
      const Theme = createContext<null | { color: string }>(null)
      export default function NeedsContext() {
        const theme = useContext(Theme)
        if (!theme) throw new Error('useTheme must be used within a ThemeProvider')
        return <p>{theme.color}</p>
      }
    `,
    'src/AsyncPage.tsx': `export default async function AsyncPage() { return <p>{await Promise.resolve('data')}</p> }`,
    'src/ServerOnly.tsx': `
      const error = new Error('server-only cannot be imported from a Client Component module.')
      ;(error as any).showElement = { kind: 'server-only', title: 'This component imports server-only code', hint: 'Preview a client component that receives the data as props.' }
      throw error
      export default function ServerOnly() { return <p>never</p> }
    `,
    'src/Broken.tsx': `export default function Broken() {\n  return <div>unclosed\n}\n`,
  })

test('CLI prints version and help, and rejects bad input clearly', async (t) => {
  for (const flag of ['--version', '-v']) {
    const result = runCli([flag])
    assert.equal(result.code, 0)
    assert.equal(result.stdout.trim(), version)
  }
  for (const flag of ['--help', '-h']) {
    const result = runCli([flag])
    assert.equal(result.code, 0)
    // The no-argument form comes first, then the file form.
    assert.match(result.stdout, /^Usage: show-element \[directory\] \[options\]\n +show-element <Component\.tsx/)
    for (const option of ['--props', '--export', '--port', '--open', '--no-open', '--server', '--version', 'Session API']) {
      assert.ok(result.stdout.includes(option), option + ' is documented')
    }
  }

  const project = await makeProject(t)
  const component = join(project, 'src/Greeting.jsx')
  const failures = [
    [['--bogus', component], /^element: Unknown option --bogus\.\nRun show-element --help for usage\.\n$/],
    [['-x'], /Unknown option -x\./],
    [[component, '--port'], /--port needs a value\./],
    [[component, '--open=yes'], /--open does not take a value\./],
    [[component, '--port', '70000'], /--port expects a number from 1 to 65535\./],
    [[component, '--port', '4000', '--server', 'http://localhost:5173'], /Use either --server or --port/],
    [[join(project, 'src/Missing.tsx')], /No such file or directory: .*Missing\.tsx/],
    [[join(project, 'package.json')], /previews \.tsx, \.jsx and \.js component files or a directory, not package\.json/],
    [[component, component], /Expected one file or directory, got 2/],
    [[component, '--props', '{oops'], /--props expects a JSON object/],
    [[component, '--theme', 'neon'], /--theme must be system, light, or dark/],
    [[component, '--layout', 'wide'], /--layout must be centered, padded, or full/],
  ]
  for (const [args, pattern] of failures) {
    const result = runCli(args)
    assert.equal(result.code, 1, args.join(' '))
    assert.match(result.stderr, pattern)
  }
  const empty = await makeTempDir(t, 'element-cli-empty-')
  const noTarget = runCli([], { cwd: empty })
  assert.equal(noTarget.code, 1)
  assert.match(noTarget.stderr, /Pass a component file or a project directory/)
})

test('--port reports a port that is already in use', { timeout: 30000 }, async (t) => {
  const project = await makeProject(t)
  const busy = httpServer()
  busy.listen(0, '127.0.0.1')
  await once(busy, 'listening')
  t.after(() => new Promise((resolve) => busy.close(resolve)))
  const port = busy.address().port
  const result = runCli(['src/Greeting.jsx', '--port', String(port)], { cwd: project })
  assert.equal(result.code, 1)
  assert.match(result.stderr, new RegExp('Port ' + port + ' is already in use'))
})

test(
  'standalone .jsx preview uses --port, --open and the session API',
  { timeout: 90000 },
  async (t) => {
    const project = await makeProject(t)
    const opener = await fakeOpener(t)
    const port = await freePort()
    const server = await startCli(
      t,
      project,
      ['src/Greeting.jsx', '--port', String(port), '--open', '--props', '{"name":"Element"}'],
      { withApi: true, opener },
    )
    assert.equal(server.url, 'http://127.0.0.1:' + port + '/')
    assert.match(server.api, /^http:\/\/127\.0\.0\.1:\d+\/api\/previews\/[\w-]+$/)
    assert.equal(await opener.opened(), server.url)

    const initial = await (await fetch(server.api)).json()
    assert.equal(initial.file, 'src/Greeting.jsx')
    assert.deepEqual(initial.props, { name: 'Element' })

    const page = await newPage(t)
    await page.goto(server.url)
    const frame = page.frameLocator('iframe[title="Component preview"]')
    await frame.getByRole('button', { name: 'Hello Element. 0' }).click()
    await frame.getByRole('button', { name: 'Hello Element. 1' }).waitFor()

    // PATCH merges props and reaches the open page; hook state survives.
    const updated = await sendJson(server.api, { props: { excited: true }, stage: { theme: 'dark' } })
    assert.equal(updated.status, 200)
    assert.deepEqual((await updated.json()).props, { name: 'Element', excited: true })
    await frame.getByRole('button', { name: 'Hello Element! 1' }).waitFor()
    await frame.locator('html.dark').waitFor()

    // Reset remounts with the current props.
    const reset = await fetch(server.api + '/reset', { method: 'POST' })
    assert.equal(reset.status, 200)
    assert.equal((await reset.json()).resetKey, 1)
    await frame.getByRole('button', { name: 'Hello Element! 0' }).waitFor()

    // Edits from the Props tab go through the same session.
    await page.getByRole('button', { name: 'Element controls', exact: true }).click()
    await page.getByRole('tab', { name: /Props/ }).click()
    await page.getByRole('textbox', { name: 'name', exact: true }).fill('Agent')
    await frame.getByRole('button', { name: 'Hello Agent! 0' }).waitFor()
    for (let i = 0; i < 50; i++) {
      if ((await (await fetch(server.api)).json()).props.name === 'Agent') break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal((await (await fetch(server.api)).json()).props.name, 'Agent')

    // Long strings get a larger control, but never replace a focused editor in mid-keystroke.
    await sendJson(server.api, { props: { extra: 'short' } })
    const extra = page.getByRole('textbox', { name: 'extra', exact: true })
    await extra.fill('This string is long enough to become a textarea')
    await sendJson(server.api, { props: { another: 'new field' } })
    await page.getByRole('textbox', { name: 'another', exact: true }).waitFor()
    assert.equal(await extra.evaluate(el => el === document.activeElement), true)
    await extra.blur()
    await page.locator('textarea[aria-label="extra"]').waitFor({ timeout: 5000 })

    // A .js component with JSX renders too.
    await page.goto(new URL('/__show_element__/?path=src/Legacy.js', server.url).href)
    assert.equal(await frame.getByTestId('legacy').textContent(), 'From JS')
    await page.close()
  },
)

test('error panels explain render, props, context, async, structured and load failures', { timeout: 120000 }, async (t) => {
  const project = await makeProject(t)
  const server = await startCli(t, project, ['src/Greeting.jsx'], { withApi: true })
  const page = await newPage(t)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  const alert = frame.getByRole('alert')
  const open = async (file, scheme = 'light') => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto(new URL('/__show_element__/?path=src/' + file, server.url).href)
    await alert.waitFor()
  }

  await open('AsyncPage.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'AsyncPage is an async Server Component')
  assert.match(await alert.textContent(), /Element renders client components\. Open one that it renders instead\./)
  // Not a failure, so no red dot; the file is named by its project path.
  assert.equal(await alert.locator('.pe-dot').count(), 0)
  assert.equal(await alert.locator('.pe-where').textContent(), 'src/AsyncPage.tsx')

  await open('ServerOnly.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'This component imports server-only code')
  assert.match(await alert.textContent(), /Preview a client component that receives the data as props\./)

  await open('Throws.tsx', 'dark')
  assert.equal(await alert.getByRole('heading').textContent(), 'Throws crashed while rendering')
  assert.match(await alert.textContent(), /Kaboom: the widget exploded/)
  assert.equal(await alert.locator('.pe-dot').count(), 1)
  // The stack trace waits behind its button.
  assert.equal(await alert.locator('.pe-stack').count(), 0)
  await alert.getByRole('button', { name: 'Stack trace' }).click()
  assert.match(await alert.locator('.pe-stack').textContent(), /at Throws/)
  // The panel sits on the page itself: dark in the dark theme, white in the light one.
  const background = () => frame.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.equal(await background(), 'rgb(17, 17, 17)')

  await open('NeedsProps.tsx')
  assert.equal(await background(), 'rgb(255, 255, 255)')
  assert.equal(await alert.getByRole('heading').textContent(), 'NeedsProps needs props to render')
  // Set props opens the Props tab of the panel.
  await alert.getByRole('button', { name: 'Set props' }).click()
  await page.locator('#pm-tab-props:not([hidden])').waitFor()

  await open('NullProp.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'NullProp needs props to render')
  await open('HookError.tsx')
  await page.locator('iframe[data-element-retried]').waitFor({state:'attached'})
  await alert.evaluate(() => { sessionStorage.reloaded = 'true' })
  await alert.getByRole('button', { name: 'Reload preview' }).click()
  await frame.getByText('Recovered').waitFor({ timeout: 5000 })
  await open('Lookup.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'Lookup needs props to render')
  await open('NeedsContext.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'NeedsContext needs a ThemeProvider around it')
  assert.match(await alert.textContent(), /element\.config\.tsx/)
  assert.match(await alert.textContent(), /<ThemeProvider>\{children\}<\/ThemeProvider>/)
  await alert.getByRole('button', { name: 'Copy config' }).waitFor()

  // A syntax error is a module-load failure, shown at its line in the file; fixing the file brings the component back.
  await open('Broken.tsx')
  assert.equal(await alert.getByRole('heading').textContent(), 'Broken.tsx doesn\u2019t compile')
  await alert.getByText(/Unterminated JSX contents/).first().waitFor()
  assert.match(await alert.locator('.pe-where').textContent(), /^src\/Broken\.tsx\s*line \d+$/)
  assert.equal(await alert.locator('.pe-row[data-failed]').count(), 1)
  await writeFile(join(project, 'src/Broken.tsx'), 'export default function Broken() { return <p>Fixed now</p> }\n')
  await frame.getByText('Fixed now').waitFor({ timeout: 15000 })
  await page.close()
})

test('a project without its dependencies installed gets a warning and the real load error', { timeout: 90000 }, async (t) => {
  const project = await makeTempDir(t, 'element-not-installed-')
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'not-installed', private: true, dependencies: { react: '^19', 'react-dom': '^19', sass: '^1' } }),
    'src/styles.scss': '$ink: #111;\n.styled { color: $ink; }\n',
    'src/Styled.tsx': "import './styles.scss'\nexport default function Styled() { return <p className=\"styled\">Styled</p> }\n",
  })
  const server = await startCli(t, project, ['src/Styled.tsx'])
  assert.match(server.output(), /lists react and react-dom but its dependencies aren't installed/)

  // Without the socket, Vite's error only reaches the panel by asking for the failed module again.
  const page = await newPage(t)
  await page.routeWebSocket(/.*/, (ws) => ws.close())
  // Force the diagnostic fetch to finish after the frame's first render.
  let delayed = false
  await page.route('**/styles.scss*', async route => {
    if (route.request().resourceType() === 'fetch') {
      delayed = true
      await new Promise(resolve => setTimeout(resolve, 90))
    }
    await route.continue()
  })
  await page.goto(server.url)
  const alert = page.frameLocator('iframe[title="Component preview"]').getByRole('alert')
  assert.equal(await alert.getByRole('heading').textContent(), 'Couldn\u2019t load Styled.tsx')
  // The module that failed is the stylesheet the component imports.
  assert.equal(await alert.locator('.pe-where').textContent(), 'src/styles.scss')
  assert.equal(delayed, true)
  await alert.getByText(/Preprocessor dependency "sass(-embedded)?" not found/).first().waitFor()
  await page.close()
})

test('Remount retries stalled and failed module imports, then keeps the fast React reset', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-retry-', 'retry', {
    'Retry.jsx': `import { useState } from 'react'
      const attempt = Number(sessionStorage.getItem('attempt') || 0) + 1
      sessionStorage.setItem('attempt', String(attempt))
      if (attempt === 1) {
        document.body.dataset.stuck = 'true'
        await new Promise(() => {})
      }
      if (attempt === 2) throw new Error('Temporary module failure')
      export default function Retry({label}) {
        const [count,set] = useState(0)
        return <button onClick={()=>set(count+1)}>{label} {attempt} {count}</button>
      }`,
  })
  const { url } = await startCli(t, project, ['Retry.jsx', '--port', String(await freePort()), '--props', '{"label":"Kept"}'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url, { waitUntil: 'commit' })
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.locator('body[data-stuck]').waitFor({ state: 'attached' })
  await page.keyboard.press('r')
  await frame.getByText(/Temporary module failure/).first().waitFor()
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  const remount = page.getByRole('button', { name: 'Remount', exact: true })
  await remount.click()
  const initial = frame.getByRole('button', { name: 'Kept 3 0' })
  await initial.click()
  await frame.getByRole('button', { name: 'Kept 3 1' }).waitFor()
  await remount.click()
  await initial.waitFor()
})

test('a Vite graph replacement during import never mounts the discarded preview', { timeout:30000 }, async t => {
  const app = await makeReactProject(t, 'element-replace-', 'replace', {
    'Demo.jsx': `
      const stale = !sessionStorage.nextGraph
      if (stale) {
        await new Promise(resolve => {
          import.meta.hot.on('vite:beforeFullReload', () => {
            sessionStorage.nextGraph = 'yes'
            resolve()
          })
          parent.postMessage('import waiting', location.origin)
        })
      }
      export default function Demo() {
        if (stale) sessionStorage.mountedStale = 'yes'
        return <span>{stale ? 'Old' : 'Current'}</span>
      }
    `,
  })
  const {url} = await startCli(t,app,['Demo.jsx'])
  const page = await newPage(t)
  let socket
  await page.routeWebSocket(/.*/, ws => {
    socket = ws
    ws.send(JSON.stringify({type:'connected'}))
  })
  await page.addInitScript(() => {
    if (parent === window) addEventListener('message', event => {
      if (event.data === 'import waiting') window.waiting = true
    })
  })
  await page.goto(url)
  await page.waitForFunction(() => window.waiting, null, { timeout:6000 })
  socket.send(JSON.stringify({type:'full-reload', path:'*'}))
  await page.frameLocator('iframe').getByText('Current').waitFor({timeout:6000})
  assert.equal(await page.evaluate(() => sessionStorage.getItem('mountedStale')),null)
})
