import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer as httpServer } from 'node:http'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserPages, freePort, linkDeps, makeTempDir, sendJson, startAttached, startCli, startVite, writeFiles } from './helpers.mjs'

const newPage = browserPages()

test(
  'attaches to the project Vite server, preserves component state and cleans up',
  { timeout: 60000 },
  async (t) => {
    const project = await makeTempDir(t, 'element-vite-test-')
    await linkDeps(project, ['vite', 'react', 'react-dom', '@vitejs/plugin-react'])
    // Reserve an OS-selected port and use it in the project's actual Vite config.
    const port = await freePort()
    const target = 'web/src/Button.tsx'
    await writeFiles(project, {
      'package.json': '{"name":"test-app","private":true,"type":"module","devDependencies":{"vite":"*"}}',
      '.gitignore': 'node_modules/\n',
      'vite.config.mjs': `
    import react from '@vitejs/plugin-react'
    import {fileURLToPath} from 'node:url'
    export default {root:fileURLToPath(new URL('./web', import.meta.url)), base:'/studio/',
      plugins:[react(), {name:'app-only', resolveId(id) { if (id === 'virtual:step') return '\\0step' },
        load(id) { if (id === '\\0step') return 'export default 2' }}],
      server:{host:'127.0.0.1', port:${port}, strictPort:true}, resolve:{dedupe:['react','react-dom']}, cacheDir:'../node_modules/.vite'}
  `,
      'web/index.html': '<div>Original app</div>',
      'web/src/index.css': 'button { color: rgb(12, 34, 56) }',
      'element.config.tsx': `
      export default { wrapper: ({children, theme, stage}) =>
        <div data-provider-theme={theme} data-theme-setting={stage.theme}>{children}</div> }
    `,
      [target]: `
    import {useState} from 'react'
    import step from 'virtual:step'
    export function Button({
      label = 'Save',
      tone = 'solid',
      tags = ['Alpha'],
    }: {
      label?: string
      tone?: 'solid' | 'ghost'
      tags?: string[]
    }) {
      const [count, setCount] = useState(0)
      return <button data-tone={tone} data-tags={tags.join(',')} onClick={() => setCount(c => c + step)}>{label} {count}</button>
    }
    export const OtherButton = () => <button>Other</button>
  `,
    })
    const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' })
    git('init', '-q')
    git('add', '.')
    git('-c', 'user.name=Element Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture')
    assert.equal(git('status', '--porcelain'), '')

    const { origin } = await startVite(t, project, { logLevel: 'error' })
    const args = [target, '--server', origin, '--props', '{"label":"Buy"}']
    const first = await startAttached(t, project, [target, '--props', '{"label":"Buy"}', '--theme', 'dark', '--background', '#abc', '--grid', '8'])
    assert.equal(new URL(first.url).port, String(port))
    assert.match(first.url, /\/studio\/element-preview-/)
    assert.match(await (await fetch(origin + '/studio/')).text(), /Original app/)

    const page = await newPage(t)
    await page.addInitScript(() => {
      window.propStreams = []
      window.EventSource = class extends EventSource {
        constructor(url) {
          super(url)
          if (new URL(this.url).pathname.endsWith('/props')) {
            window.propStreams.push(this)
            this.addEventListener('message', () => { this.received = true })
            this.addEventListener('ready', () => { this.received = true })
          }
        }
      }
    })
    await page.goto(first.url)
    const frame = page.frameLocator('iframe[title="Component preview"]')
    await frame.getByRole('link', { name: 'Button', exact: true }).click()
    await frame.getByRole('button', { name: 'Buy 0' }).click()
    await frame.getByRole('button', { name: 'Buy 2' }).waitFor()
    assert.equal(
      await frame.locator('button').evaluate((el) => getComputedStyle(el).color),
      'rgb(12, 34, 56)',
    )

    await frame.locator('html.dark [data-provider-theme=dark]').waitFor()
    assert.equal(await frame.locator('html').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(170, 187, 204)')
    const overlay = page.locator('#grid-overlay')
    // The grid draws strong lines every fourth step over fine ones; the last layer is the chosen spacing.
    const spacing = () => overlay.evaluate(el => getComputedStyle(el).backgroundSize.split(',').at(-1).trim())
    assert.equal(await overlay.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
    assert.equal(await spacing(), '8px 8px')
    const trigger = page.getByRole('button', { name: 'Element controls', exact: true })
    const panel = page.locator('#pm-panel')
    const originBox = await trigger.boundingBox()
    await page.mouse.move(originBox.x + 12, originBox.y + 12)
    await page.mouse.down()
    await page.mouse.move(90, 50, { steps: 8 })
    await page.mouse.up()
    // A drag moves the mark without opening the popover.
    assert.equal(await panel.evaluate((el) => el.matches(':popover-open')), false)
    assert.ok(Math.abs((await trigger.boundingBox()).x - 78) < 1)
    await trigger.focus()
    await trigger.press('ArrowRight')
    assert.equal((await trigger.boundingBox()).x, 94)
    await trigger.press('Enter')
    await page.locator('#pm-panel[data-placed]').waitFor()
    // The project's own Vite serves this preview, so there is no component tree to go back to.
    await page.getByRole('button', { name: 'Remount', exact: true }).waitFor()
    assert.equal(await page.locator('.pm-all').isHidden(), true)
    assert.equal(await page.locator('#files').isHidden(), true)
    // With the mark near the top edge the panel hangs below it, fully on screen.
    const panelBox = await panel.boundingBox()
    assert.ok(panelBox.y >= (await trigger.boundingBox()).y + originBox.height - 1)

    // Stage tab opens first by default: Theme, Background, Width, Layout, Grid, and Outlines.
    await page.getByRole('radio', { name: 'Light', exact: true }).click()
    await frame.locator('html.light [data-provider-theme=light]').waitFor()
    await page.getByRole('radio', { name: '375 px', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('#viewport-frame').getBoundingClientRect().width === 375)
    const originalSize = page.viewportSize()
    await page.setViewportSize({ width: 805, height: 956 })
    await page.getByRole('radio', { name: '1024 px', exact: true }).click()
    await page.waitForFunction(() => {
      const iframe = document.querySelector('#viewport-content iframe')
      const box = iframe.getBoundingClientRect()
      return !document.querySelector('#viewport-frame[data-tween]') && iframe.contentWindow.innerWidth === 1024 &&
        box.width < innerWidth && Math.abs(box.width / 1024 - box.height / iframe.contentWindow.innerHeight) < 0.002
    }, null, { timeout: 5000 })
    await page.setViewportSize(originalSize)
    await page.getByRole('radio', { name: 'Full width', exact: true }).click()
    // The grid is a switch; its size opens in a menu over the panel.
    await page.getByRole('button', { name: 'Grid size: 8 px', exact: true }).click()
    await page.getByRole('menuitemradio', { name: '16 px', exact: true }).click()
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#grid-overlay')).backgroundSize.trim().endsWith('16px 16px'))
    await page.getByRole('switch', { name: 'Element outlines', exact: true }).click()
    await frame.locator('html[data-show-element-outlines]').waitFor()
    await page.getByRole('switch', { name: 'Element outlines', exact: true }).click()
    await frame.locator('html:not([data-show-element-outlines])').waitFor()
    // Components start centered; Padded and Full are a click away and show in the session.
    await frame.locator('html[data-show-element-layout=centered]').waitFor()
    const offsets = () => frame.locator('button').evaluate((el) => {
      const box = el.getBoundingClientRect()
      return { left: Math.round(box.left), right: Math.round(innerWidth - box.right) }
    })
    const centered = await offsets()
    assert.ok(Math.abs(centered.left - centered.right) <= 1, JSON.stringify(centered))
    // Content larger than the frame starts at the edge instead of being cut off above and to the left.
    await frame.locator('button').evaluate((el) => { el.style.height = '3000px'; el.style.width = '3000px' })
    assert.deepEqual(await frame.locator('button').evaluate((el) => {
      const box = el.getBoundingClientRect()
      return [box.top, box.left]
    }), [24, 24])
    await frame.locator('button').evaluate((el) => el.removeAttribute('style'))
    await page.getByRole('radio', { name: 'Padded', exact: true }).click()
    await frame.locator('html[data-show-element-layout=padded]').waitFor()
    assert.equal((await offsets()).left, 24)
    await page.getByRole('radio', { name: 'Full', exact: true }).click()
    await frame.locator('html[data-show-element-layout=full]').waitFor()
    assert.equal((await (await fetch(first.api)).json()).stage.layout, 'full')
    await page.getByRole('radio', { name: 'Centered', exact: true }).click()
    await frame.locator('html[data-show-element-layout=centered]').waitFor()
    await page.getByRole('button', { name: 'Custom color', exact: true }).click()
    await page.locator('#pm-picker:popover-open').waitFor()
    await page.getByLabel('Custom background color').fill('#304050')
    await frame.locator('html[style*="#304050"]').waitFor()
    await page.getByRole('button', { name: 'Black', exact: true }).click()
    await frame.locator('html[style*="#000000"]').waitFor()
    await page.getByRole('button', { name: 'App background', exact: true }).click()
    await frame.locator('html:not([data-show-element-background])').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Reset stage', exact: true }).isVisible(), true)

    // Switch to Props tab for typed live prop controls (string, enum, string[] tags).
    await page.getByRole('tab', { name: /Props/ }).click()
    const labelInput = page.getByRole('textbox', { name: 'label', exact: true })
    assert.equal(await labelInput.inputValue(), 'Buy')
    const beforeBurst = (await (await fetch(first.api)).json()).revision
    await labelInput.evaluate(input => {
      for (let i = 0; i < 250; i++) {
        input.value = i === 249 ? 'Checkout' : String(i)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await frame.getByRole('button', { name: 'Checkout 2' }).waitFor()
    assert.equal((await (await fetch(first.api)).json()).revision, beforeBurst + 1)
    // An enum's options open in the menu, and picking one updates tone live.
    await page.getByRole('button', { name: 'tone: solid', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'ghost', exact: true }).click()
    await frame.locator('button[data-tone="ghost"]').waitFor()
    // Tag chip editor adds an item onto the default tags array.
    const tagsInput = page.getByRole('textbox', { name: 'tags', exact: true })
    await tagsInput.evaluate(input => {
      for (const value of ['Beta', 'Gamma']) {
        input.value = value
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      }
    })
    await frame.locator('button[data-tags="Alpha,Beta,Gamma"]').waitFor()
    // Clicking inside the component keeps the popover open and updates local hook state.
    await frame.getByRole('button', { name: 'Checkout 2' }).click()
    await frame.getByRole('button', { name: 'Checkout 4' }).waitFor()
    assert.equal(await panel.evaluate((el) => el.matches(':popover-open')), true)
    const jsonMode = page.getByRole('button', { name: 'JSON', exact: true })
    await jsonMode.click()
    const editor = page.getByRole('textbox', { name: 'Props JSON' })
    await editor.fill('{"label":"Draft"}')
    await editor.blur()
    await sendJson(first.api, { props: { label: 'External' } })
    await frame.getByRole('button', { name: 'External 4' }).waitFor()
    assert.equal(await editor.inputValue(), '{"label":"Draft"}')
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
    await frame.getByRole('button', { name: 'Draft 4' }).waitFor()
    await jsonMode.click()
    // Clear restores all props to component defaults.
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await frame.locator('button[data-tone="solid"][data-tags="Alpha"]').waitFor()
    await frame.getByRole('button', { name: 'Save 4' }).waitFor()
    // Remount resets hook state through POST /reset.
    await page.getByRole('button', { name: 'Remount', exact: true }).click()
    await frame.getByRole('button', { name: 'Save 0' }).waitFor()
    await frame.getByRole('button', { name: 'Save 0' }).click()
    await frame.getByRole('button', { name: 'Save 2' }).waitFor()

    // Type edits update the existing panel, preserving hook state and session props.
    const addOption = (await readFile(join(project, target), 'utf8')).replace("'solid' | 'ghost'", "'solid' | 'ghost' | 'accent'")
    await writeFile(join(project, target), addOption)
    await page.waitForFunction(() => window.propStreams.length === 1)
    const tone = page.getByRole('button', { name: 'tone: solid', exact: true })
    await page.getByRole('tab', { name: 'Stage' }).click()
    await page.waitForFunction(() => window.propStreams[0].readyState === EventSource.CLOSED)
    await page.getByRole('tab', { name: 'Props' }).click()
    await page.waitForFunction(() => window.propStreams.length === 2 && window.propStreams[1].received)
    await tone.click()
    await page.getByRole('menuitemradio', { name: 'accent' }).waitFor({ timeout: 4000 })
    await page.keyboard.press('Escape')
    await frame.getByRole('button', { name: 'Save 2' }).waitFor()

    // A terminal stream error should release the watcher and keep live controls usable.
    const fallback = page.waitForResponse(response => response.url().includes('/props?show-element-props=snapshot'))
    await page.evaluate(() => window.propStreams[1].dispatchEvent(new Event('error')))
    const snapshot = await fallback
    assert.equal(snapshot.status(), 204)
    assert.ok(new URL(snapshot.url()).searchParams.get('version'))
    const uncached = await fetch(first.api + '/props?show-element-props=snapshot')
    assert.equal(uncached.status, 200)
    assert.ok(JSON.stringify(await uncached.json()).includes('accent'))
    assert.equal(uncached.headers.get('x-element-props'), new URL(snapshot.url()).searchParams.get('version'))
    await page.waitForFunction(() => window.propStreams[1].readyState === EventSource.CLOSED && window.propStreams[2]?.received)
    await frame.getByRole('button', { name: 'Save 2' }).waitFor()

    // Escape closes the popover.
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('#pm-panel').matches(':popover-open'))
    await page.waitForFunction(() => window.propStreams.every(stream => stream.readyState === EventSource.CLOSED))
    const current = await (await fetch(first.api)).json()
    assert.deepEqual(current.stage, { theme: 'light', grid: 16, background: null, layout: 'centered' })
    assert.deepEqual(current.props, {})
    const invalid = await sendJson(first.api, { props: { label: 'Invalid' }, stage: { grid: -1 } })
    assert.equal(invalid.status, 400)
    assert.equal((await (await fetch(first.api)).json()).revision, current.revision)

    const update = await sendJson(first.api, { props: { label: 'Place order' }, stage: { theme: 'system', grid: 0 } })
    assert.equal(update.status, 200)
    await frame.getByRole('button', { name: 'Place order 2' }).waitFor()
    await page.emulateMedia({ colorScheme: 'dark' })
    await frame.locator('html.dark [data-theme-setting=system][data-provider-theme=dark]').waitFor()
    await page.emulateMedia({ colorScheme: 'light' })
    await frame.locator('html.light [data-theme-setting=system][data-provider-theme=light]').waitFor()
    assert.equal(await overlay.isHidden(), true)
    await writeFile(
      join(project, target),
      (await readFile(join(project, target), 'utf8')).replace('{label} {count}', '{label}! {count}'),
    )
    await frame.getByRole('button', { name: 'Place order! 2' }).waitFor()
    assert.equal((await fetch(first.api + '/reset', { method: 'POST' })).status, 200)
    await frame.getByRole('button', { name: 'Place order! 0' }).waitFor()
    await page.reload()
    assert.equal((await trigger.boundingBox()).x, 94)
    await page.close()
    const second = await startAttached(t, project, [...args, '--export', 'Button'])
    assert.notEqual(first.api, second.api)
    assert.deepEqual((await (await fetch(second.api)).json()).props, { label: 'Buy' })
    await first.stop('SIGKILL')
    await second.stop()
    const recovered = await startAttached(t, project, args)
    assert.equal(
      (await readdir(join(project, 'web'))).filter((name) => name.startsWith('element-preview-')).length,
      1,
    )
    await recovered.stop()
    const unrelated = httpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<script type="module" src="/@vite/client"></script><div>Another app</div>')
    })
    unrelated.listen(0, '127.0.0.1')
    await once(unrelated, 'listening')
    try {
      await assert.rejects(
        startAttached(t, project, [target, '--server', 'http://127.0.0.1:' + unrelated.address().port]),
        /Could not find a running Vite server serving this project/,
      )
    } finally {
      unrelated.closeAllConnections()
      await new Promise((resolve) => unrelated.close(resolve))
    }
    git('restore', '--worktree', target)
    assert.equal(git('status', '--porcelain'), '')
  },
)

test('a running Element project serves attached previews on the same origin', { timeout: 45000 }, async t => {
  const root = await makeTempDir(t, 'element-reuse-')
  await linkDeps(root)
  await writeFiles(root, {
    'package.json': '{"name":"web","dependencies":{"react":"*","react-dom":"*"}}',
    'Button.tsx': 'export default function Button({ label }) { return <button>{label}</button> }',
    'element-preview-other/index.html': '<h1>Unrelated</h1>',
  })
  const server = await startCli(t, root, ['.', '--port', String(await freePort())])
  const preview = await startAttached(t, root, ['Button.tsx', '--props', '{"label":"Confirm"}', '--server', server.url])
  assert.equal(new URL(preview.url).origin, new URL(server.url).origin)
  assert.equal((await fetch(new URL('/element-preview-other/index.html', server.url))).status, 404)
  const page = await newPage(t)
  await page.goto(preview.url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', { name: 'Confirm' }).waitFor()
  await preview.stop()
  assert.equal((await fetch(preview.url)).status, 404)
  assert.equal((await fetch(server.url)).status, 200)
})

test('closing a preview leaves other tabs on the same Vite server mounted', { timeout: 30000 }, async t => {
  const project = await makeTempDir(t, 'element-sibling-')
  await linkDeps(project, ['vite', 'react', 'react-dom', '@vitejs/plugin-react'])
  await writeFiles(project, {
    'package.json': '{"name":"siblings","private":true,"type":"module","devDependencies":{"vite":"*"}}',
    'vite.config.mjs': "import react from '@vitejs/plugin-react'; export default { plugins:[react()], server:{host:'127.0.0.1'} }",
    'Counter.tsx': `import {useState} from 'react'
      export default function Counter(){const [n,set]=useState(0);return <button onClick={()=>set(n+1)}>Count {n}</button>}`,
  })
  const { app, origin } = await startVite(t, project, { root: project, server: { port: await freePort() } })
  const page = await newPage(t)
  const first = await startAttached(t, project, ['Counter.tsx', '--server', origin])
  await page.goto(first.url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Count 0').waitFor()
  const second = await startAttached(t, project, ['Counter.tsx', '--server', origin])
  await page.goto(second.url)
  await frame.getByText('Count 0').click()
  await frame.getByText('Count 1').waitFor()
  const navigations = []
  page.on('framenavigated', f => navigations.push(f.url()))
  const removed = new Promise(resolve => {
    app.watcher.on('unlink', path => { if (path.endsWith('/entry.jsx')) resolve() })
  })
  await first.stop()
  await removed
  await page.waitForTimeout(250)
  assert.deepEqual(navigations, [])
  await frame.getByText('Count 1').waitFor({ timeout: 1000 })
})

test('a Vite src root loads global styles from the package entry and respects its path aliases', { timeout: 30000 }, async t => {
  const project = await makeTempDir(t, 'element-vite-src-')
  await linkDeps(project, ['vite', 'react', 'react-dom', '@vitejs/plugin-react'])
  await writeFiles(project, {
    'package.json': '{"name":"src-root","private":true,"type":"module","devDependencies":{"vite":"*"}}',
    'vite.config.mjs': `
      import react from '@vitejs/plugin-react'
      import { fileURLToPath } from 'node:url'
      export default { root: fileURLToPath(new URL('./src', import.meta.url)), plugins: [react()],
        resolve: { alias: { '@style': fileURLToPath(new URL('./src/theme', import.meta.url)) } },
        server: { port: ${await freePort()} } }
    `,
    'tsconfig.json': '{"compilerOptions":{"paths":{"@style/*":["./src/theme/*"]}}}',
    'src/index.html': '<script type="module" src="/main.tsx"></script>',
    'src/main.tsx': "import '@style/icons.css'",
    'src/theme/icons.css': 'button::before { content: "caret" }',
    'src/Button.tsx': 'export default function Button(){return <button>Details</button>}',
  })
  const { origin } = await startVite(t, project, { logLevel: 'error' })
  const preview = await startAttached(t, project, ['src/Button.tsx', '--server', origin])
  const page = await newPage(t)
  await page.goto(preview.url)
  const button = page.frameLocator('iframe').getByRole('button', { name: /Details/ })
  assert.equal(await button.evaluate(el => getComputedStyle(el, '::before').content), '"caret"')
})
