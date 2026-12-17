import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, freePort, linkDeps, makeReactProject, makeTempDir, sendJson, startCli, startVite } from './helpers.mjs'

const newPage = browserPages()

const variants = `
  /** Solid and full width: the loudest option. */
  export const Solid = ({ label = 'Pay' }) => <button style={{ width: 280 }}>{label} (solid)</button>

  /**
   * Outlined, with the price
   * on a second line.
   */
  export function Outline({ label = 'Pay' }) {
    return <button>{label} (outline)</button>
  }

  export const COLORS = { brand: 'teal' }
  export const API_URL = new URL('https://example.com')
  export const MAX = Math.max(1, 2)
`

const makeProject = (t, files = { '.element/scratch/Cta.tsx': variants }) => makeReactProject(t, 'element-compare-', 'compare-fixture', files)

// Compare opens a browser by default; tests never do.
const compare = (t, project, args) => startCli(t, project, ['compare', ...args, '--no-open'], { withApi: true, stream: 'stderr' })

test('show-element compare shows variants side by side and hands the answer to the agent', { timeout: 90000 }, async (t) => {
  const project = await makeProject(t)
  const run = await compare(t, project, ['.element/scratch/Cta.tsx', '--keep', '--question', 'Which checkout button?', '--props', '{"label":"Buy"}'])

  const session = await (await fetch(run.api)).json()
  assert.deepEqual(session.variants.map(({ id, caption }) => [id, caption]), [
    ['Solid', 'Solid and full width: the loudest option.'],
    ['Outline', 'Outlined, with the price\non a second line.'],
  ])
  assert.equal((await fetch(run.api + '/choice')).status, 204)

  const page = await newPage(t)
  await page.goto(run.url)
  await page.getByRole('heading', { name: 'Which checkout button?' }).waitFor()
  await page.frameLocator('iframe[title="Variant Solid"]').getByRole('button', { name: 'Buy (solid)' }).waitFor()
  await page.frameLocator('iframe[title="Variant Outline"]').getByRole('button', { name: 'Buy (outline)' }).waitFor()
  // Artboards fit their content: a button gets a short board, not a page-sized one.
  const height = await page.locator('.cmp-board[data-id="Solid"]').evaluate((el) => parseFloat(el.style.height))
  assert.ok(height >= 280 && height < 400, String(height))

  assert.equal(await page.locator('#menu').isHidden(), true)
  // Without --states there is no state to switch.
  assert.equal(await page.locator('.cmp-states button').count(), 0)

  // The canvas is only as big as the artboards: zooming out stops where they fit, and a pan never loses them.
  const canvasBox = await page.locator('.cmp-canvas').boundingBox()
  const center = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 }
  const zoom = () => page.locator('.cmp-canvas').evaluate((el) => Number(el.style.getPropertyValue('--k')))
  const fitted = await zoom()
  await page.mouse.move(center.x, center.y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 2000)
  await page.keyboard.up('Control')
  assert.equal(await zoom(), fitted)
  await page.mouse.wheel(4000, 4000)
  const solidBox = await page.locator('.cmp-board[data-id="Solid"]').boundingBox()
  assert.ok(solidBox.x >= canvasBox.x && solidBox.y >= canvasBox.y && solidBox.y < canvasBox.y + canvasBox.height, JSON.stringify(solidBox))

  // Opening a variant tries it full size: live, filling the space beside the side panel.
  await page.locator('.cmp-board[data-id="Solid"] .cmp-cover').click()
  await page.locator('#compare[data-try] .cmp-board[data-id="Solid"][data-live]').waitFor()
  const [board, slot] = await page.evaluate(() => [
    parseFloat(document.querySelector('.cmp-board[data-live]').style.width),
    document.querySelector('.cmp-slot').getBoundingClientRect().width,
  ])
  assert.ok(Math.abs(board - slot) < 1, `${board} vs ${slot}`)
  await page.frameLocator('iframe[title="Variant Solid"]').getByRole('button', { name: 'Buy (solid)' }).click()
  // The theme button cycles Auto → Light → Dark for every variant.
  await page.getByRole('button', { name: 'Theme: Auto' }).click()
  await page.getByRole('button', { name: 'Theme: Light' }).click()
  await page.frameLocator('iframe[title="Variant Solid"]').locator('html.dark').waitFor()
  await page.frameLocator('iframe[title="Variant Outline"]').locator('html.dark').waitFor()

  // Tabs and arrows switch in place.
  await page.keyboard.press('ArrowRight')
  await page.locator('.cmp-board[data-id="Outline"][data-live]').waitFor()
  await page.getByRole('tab', { name: 'Solid' }).click()
  await page.locator('.cmp-board[data-id="Solid"][data-live]').waitFor()

  // The reply: one click picks, the words are optional, and the button says what will happen.
  const send = page.locator('.cmp-submit')
  assert.equal(await send.isDisabled(), true)
  const waiting = fetch(run.api + '/choice?wait=30').then((res) => res.json())
  await page.getByRole('radio', { name: 'Outline' }).click()
  assert.equal(await send.textContent(), 'Go with Outline')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('#compare[data-try]'))
  await page.locator('.cmp-board[data-id="Outline"][data-picked]').waitFor()
  await page.getByRole('textbox', { name: 'Note for the agent' }).fill('but keep the price visible')
  assert.equal(await send.textContent(), 'Send')
  await page.keyboard.press('Enter')

  const answer = await waiting
  assert.deepEqual(answer, { go: 'Outline', comment: 'but keep the price visible', viewing: { device: 'desktop', theme: 'dark', state: null } })
  await page.getByRole('status').filter({ hasText: 'Sent: go with Outline.' }).waitFor()
  assert.deepEqual(JSON.parse(run.stdout().trim()), { file: '.element/scratch/Cta.tsx', ...answer })
  const duplicate = await sendJson(run.api + '/choice', { go: 'Solid' }, 'POST')
  assert.equal(duplicate.status, 409)
  assert.deepEqual(await (await fetch(run.api + '/choice')).json(), answer)

  // Editing the file is the next round: a new artboard appears and the answer starts over.
  await writeFile(join(project, '.element/scratch/Cta.tsx'), variants + '\n/** Text only. */\nexport const Quiet = () => <a href="#">Pay quietly</a>\n')
  await page.frameLocator('iframe[title="Variant Quiet"]').getByRole('link', { name: 'Pay quietly' }).waitFor()
  const stale = await sendJson(run.api + '/choice', { go: 'Solid', round: 0 }, 'POST')
  assert.equal(stale.status, 409)
  await page.waitForFunction(() => document.querySelector('.cmp-comment').placeholder === 'Not quite? Say what to try next…')
  assert.equal((await fetch(run.api + '/choice')).status, 204)

  const invalid = await sendJson(run.api + '/choice', { go: 'Nope' }, 'POST')
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).error, /go must be one of: Solid, Outline, Quiet/)

  // A variant can disappear while someone is trying it.
  await page.locator('.cmp-board[data-id="Quiet"] .cmp-cover').click()
  await page.locator('#compare[data-try] .cmp-board[data-id="Quiet"][data-live]').waitFor()
  await writeFile(join(project, '.element/scratch/Cta.tsx'), variants)
  await page.locator('#compare:not([data-try]) .cmp-board[data-id="Solid"]').waitFor()
  assert.equal(await page.locator('.cmp-board').count(), 2)
})

test('Try keeps tab focus, redirects a moving highlight and respects reduced motion', { timeout: 60000 }, async t => {
  const names = ['Current', 'DarkerGray', 'SelectedToken', 'HairlineBorder']
  const project = await makeProject(t, {
    'Options.tsx': names.map(name => 'export const ' + name + ' = () => <button>' + name + '</button>').join('\n'),
  })
  const run = await compare(t, project, ['Options.tsx', '--keep'])
  const page = await newPage(t)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id="Current"] .cmp-cover').click()
  const tabs = page.getByRole('tablist')
  const thumb = tabs.locator('.cmp-thumb')
  await page.getByRole('tab', { name: 'DarkerGray' }).click()
  const result = await tabs.evaluate(list => {
    const marker = list.querySelector('.cmp-thumb')
    const buttons = [...list.querySelectorAll('button')]
    const reply = document.querySelector('.cmp-go-option')
    const switchTo = index => buttons[index].dispatchEvent(new MouseEvent('click', { detail: 1 }))
    switchTo(3)
    const slide = marker.getAnimations()[0]
    slide.pause()
    slide.currentTime = 60
    const before = marker.getBoundingClientRect()
    switchTo(0)
    const after = marker.getBoundingClientRect()
    return {
      stayed: buttons.every(button => button.isConnected) && reply.isConnected,
      jump: Math.max(Math.abs(before.left - after.left), Math.abs(before.right - after.right)),
      live: document.querySelector('.cmp-board[data-live]').dataset.id,
      moving: marker.getAnimations().length,
    }
  })
  assert.equal(result.stayed, true)
  assert.ok(result.jump < 1, JSON.stringify(result))
  assert.equal(result.live, 'Current')
  assert.equal(result.moving, 1)
  await page.setViewportSize({ width: 340, height: 720 })
  for (const [key, name] of [['ArrowLeft', 'HairlineBorder'], ['Home', 'Current'], ['End', 'HairlineBorder'], ['ArrowRight', 'Current']]) {
    await page.keyboard.press(key)
    assert.equal(await tabs.locator('[tabindex="0"][aria-selected="true"]:focus').textContent(), name)
    assert.equal(await thumb.evaluate(el => el.getAnimations().length), 0)
    const box = await thumb.boundingBox()
    const strip = await tabs.boundingBox()
    assert.ok(box.x >= strip.x - 1 && box.x + box.width <= strip.x + strip.width + 1)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const target = page.getByRole('tab', { name: 'SelectedToken' })
  await target.click()
  assert.equal(await thumb.evaluate(el => el.getAnimations().length), 0)
  assert.deepEqual(await thumb.boundingBox(), await target.boundingBox())
})

test('dragging previews live variants, preserves the pick and keeps controls visible in a docked pane', { timeout: 60000 }, async t => {
  const names = ['Current', 'DarkerGray', 'SelectedToken', 'HairlineBorder']
  const project = await makeProject(t, {
    'Options.tsx': names.map(name => 'export const ' + name + ' = () => <input defaultValue="' + name + '"/>').join('\n'),
  })
  const run = await compare(t, project, ['Options.tsx', '--keep', '--states', '{"Empty":{},"Selected":{},"Loading":{},"Longer label":{}}'])
  const page = await newPage(t)
  await page.setViewportSize({ width: 805, height: 720 })
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id=Current] .cmp-cover').waitFor()
  await page.getByRole('radio', { name: 'DarkerGray' }).click()
  await page.keyboard.press('1')
  const tab = name => page.getByRole('tab', { name })
  const live = () => page.locator('.cmp-board[data-live]').getAttribute('data-id')
  const field = page.frameLocator('.cmp-board[data-live] iframe').getByRole('textbox')
  await field.fill('kept')
  await tab('Current').hover()
  await page.mouse.down()
  for (const name of ['DarkerGray', 'SelectedToken', 'HairlineBorder']) {
    const box = await tab(name).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    assert.equal(await live(), name)
  }
  await page.mouse.up()
  await tab('Current').click()
  assert.equal(await field.inputValue(), 'kept')
  await page.keyboard.press('Backslash')
  assert.equal(await live(), 'HairlineBorder')
  await page.keyboard.press('Backslash')
  assert.equal(await live(), 'Current')
  assert.equal(await page.getByRole('radio', { name: 'DarkerGray' }).getAttribute('aria-checked'), 'true')
  assert.equal((await fetch(run.api + '/choice')).status, 204)
  for (const width of [805, 375, 320, 1150]) {
    await page.setViewportSize({ width, height: 720 })
    for (const selector of ['.cmp-theme', '.cmp-device', '.cmp-view .cmp-states', '.cmp-tabs']) {
      const visible = await page.locator(selector).evaluate(el => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.width > 42 - (el.matches('.cmp-theme') ? 12 : 0)
          && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })
      assert.ok(visible, selector + ' at ' + width)
    }
  }
  await page.getByRole('radio', { name: 'Phone' }).click()
  assert.equal(await page.locator('.cmp-device [aria-checked=true]').getAttribute('aria-label'), 'Phone')
  await page.getByRole('button', { name: 'All options' }).click()
  await page.locator('.cmp-head').waitFor()
})

test('a narrow comparison keeps the live frame and reply inside the pane', { timeout: 60000 }, async t => {
  const names = ['Current', 'DarkerGray', 'SelectedToken', 'HairlineBorder']
  const project = await makeProject(t, {
    'Options.tsx': names.map(name => 'export function ' + name + '() { return <input defaultValue="' + name + '" /> }').join('\n'),
  })
  const run = await compare(t, project, ['Options.tsx', '--keep'])
  const page = await newPage(t)
  await page.setViewportSize({ width: 805, height: 956 })
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id="HairlineBorder"] .cmp-cover').click()
  await page.locator('.cmp-board[data-live]').waitFor()
  const input = page.frameLocator('.cmp-board[data-live] iframe').getByRole('textbox')
  await input.press('ArrowLeft')
  assert.equal(await input.inputValue(), 'HairlineBorder')
  for (const width of [805, 375, 1100]) {
    await page.setViewportSize({ width, height: 956 })
    await page.waitForFunction(() => {
      const frame = document.querySelector('.cmp-board[data-live] iframe').getBoundingClientRect()
      const slot = document.querySelector('.cmp-slot').getBoundingClientRect()
      return Math.abs(frame.width - slot.width) < 1 && Math.abs(frame.height - slot.height) < 1
    }, null, { timeout: 5000 })
    for (const selector of ['.cmp-theme', '.cmp-device', '.cmp-comment', '.cmp-submit', '.cmp-tabs']) {
      const box = await page.locator(selector).boundingBox()
      assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width, selector + ' at ' + width)
    }
    if (width === 375) {
      await page.getByRole('radio', { name: 'Tablet' }).click()
      await page.waitForFunction(() => {
        const frame = document.querySelector('.cmp-board[data-live] iframe')
        const box = frame.getBoundingClientRect()
        return frame.contentWindow.innerWidth === 768 && Math.abs(box.width - 343) < 1 &&
          Math.abs(box.width / 768 - box.height / frame.contentWindow.innerHeight) < 0.002
      }, null, { timeout: 5000 })
      await page.getByRole('radio', { name: 'Desktop' }).click()
    }
  }
})

test('single capitals are variants; capitalised constants are not', async (t) => {
  const { readVariants } = await tsImport('../engine/variants.ts', import.meta.url)
  const dir = await makeTempDir(t, 'element-variants-')
  const file = join(dir, 'V.tsx')
  await writeFile(file, variants + '\n/** The first. */\nexport const A = () => <p />\nexport const B = memo(() => <p />)\nexport const CTA = () => <p />\n')
  assert.deepEqual((await readVariants(file)).map((variant) => variant.id), ['Solid', 'Outline', 'A', 'B', 'CTA'])
})

test('re-exports are variants, captioned when the statement exports one name', async (t) => {
  const { readVariants } = await tsImport('../engine/variants.ts', import.meta.url)
  const dir = await makeTempDir(t, 'element-variants-')
  const file = join(dir, 'V.tsx')
  await writeFile(file, `
    /** What ships today. */
    export { Nav as Current } from '../../src/Nav'
    export { Header } from './Header'
    export { API_URL, B as Bold } from './values'
    export * from './everything'
    export type { NavProps } from '../../src/Nav'
    const Local = () => <p />
    const Other = () => <p />
    /** Two names: no caption. */
    export { Local, Other as Renamed }
  `)
  assert.deepEqual((await readVariants(file)).map(({ id, export: name, caption }) => [id, name, caption]), [
    ['Current', 'Current', 'What ships today.'],
    ['Header', 'Header', null],
    ['Bold', 'Bold', null],
    ['Local', 'Local', null],
    ['Renamed', 'Renamed', null],
  ])
})

test('show-element compare renders re-exported variants and tells the agent which variants fail', { timeout: 60000 }, async (t) => {
  const project = await makeProject(t, {
    'src/Nav.tsx': 'export function Nav() {\n  return <nav>Shipping nav</nav>\n}\n',
    'src/scratch/Nav.tsx': `
      /** The nav as it ships. */
      export { Nav as Current } from '../Nav'

      /** Reads a prop nobody passes. */
      export const Broken = ({ items }) => <nav>{items.map((item) => item)}</nav>

      /** Fine. */
      export const Quiet = () => <nav>Quiet nav</nav>
    `,
  })
  const run = await compare(t, project, ['src/scratch/Nav.tsx', '--keep'])
  const session = await (await fetch(run.api)).json()
  assert.deepEqual(session.variants.map(({ id, caption }) => [id, caption]), [
    ['Current', 'The nav as it ships.'],
    ['Broken', 'Reads a prop nobody passes.'],
    ['Quiet', 'Fine.'],
  ])

  const page = await newPage(t)
  const reports = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/error')) reports.push(request.postDataJSON())
  })
  await page.goto(run.url)
  // One variant throwing leaves the others rendering: each board is its own frame.
  await page.frameLocator('iframe[title="Variant Current"]').getByText('Shipping nav').waitFor()
  await page.frameLocator('iframe[title="Variant Quiet"]').getByText('Quiet nav').waitFor()
  await page.frameLocator('iframe[title="Variant Broken"]').getByRole('alert').waitFor()
  await page.locator('.cmp-board[data-id="Broken"][data-error] .cmp-badge[data-error]').waitFor()
  assert.equal(await page.locator('.cmp-board[data-error]').count(), 1)

  const failure = /^element compare: Broken failed: TypeError: .+$/m
  const until = async (done) => {
    for (const deadline = Date.now() + 10000; !done() && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await until(() => failure.test(run.output()))
  assert.match(run.output(), failure)
  // Re-rendering (a theme change) reports again; the agent hears of it once a round.
  await sendJson(run.api, { stage: { theme: 'light' } })
  await page.frameLocator('iframe[title="Variant Broken"]').locator('html.light').waitFor()
  const brokenReports = () => reports.filter((report) => report.variant === 'Broken' && report.error).length
  await until(() => brokenReports() >= 2)
  assert.ok(brokenReports() >= 2, JSON.stringify(reports))
  assert.equal(run.output().match(/element compare: \w+ failed/g).length, 1)
  assert.equal(run.stdout(), '')

  // Try shows the frame's own error panel.
  await page.locator('.cmp-board[data-id="Broken"] .cmp-cover').click()
  await page.locator('.cmp-board[data-id="Broken"][data-live]').waitFor()
  await page.frameLocator('iframe[title="Variant Broken"]').getByRole('alert').getByText('needs props to render').waitFor()
  await page.keyboard.press('Escape')

  // Fixing it clears the badge.
  await writeFile(join(project, 'src/scratch/Nav.tsx'), "export { Nav as Current } from '../Nav'\nexport const Broken = () => <nav>Fixed nav</nav>\n")
  await page.frameLocator('iframe[title="Variant Broken"]').getByText('Fixed nav').waitFor()
  await page.waitForFunction(() => !document.querySelector('.cmp-board[data-error]'))
})

test('show-element compare --states renders one export in named prop sets and exits with the answer', { timeout: 60000 }, async (t) => {
  const project = await makeProject(t)
  const run = await compare(t, project, ['.element/scratch/Cta.tsx', '--export', 'Outline', '--states', '{"Short":{"label":"Pay"},"Long":{"label":"Complete purchase and pay now"}}'])
  const session = await (await fetch(run.api)).json()
  assert.deepEqual(session.variants.map((variant) => [variant.id, variant.export, variant.props]), [
    ['Short', 'Outline', { label: 'Pay' }],
    ['Long', 'Outline', { label: 'Complete purchase and pay now' }],
  ])
  const waiting = fetch(run.api + '/choice?wait=30').then((res) => res.json())
  const res = await sendJson(run.api + '/choice', { go: 'Long' }, 'POST')
  assert.equal(res.status, 200)
  assert.equal((await waiting).go, 'Long')
  const [code] = await run.exited
  assert.equal(code, 0)
  // Posted by hand, without saying what was on screen.
  assert.deepEqual(JSON.parse(run.stdout()), { file: '.element/scratch/Cta.tsx', go: 'Long', comment: '', viewing: null })
})

test('show-element compare --states without --export shows every variant in every state', { timeout: 90000 }, async (t) => {
  const items = Array.from({ length: 12 }, (_, index) => 'Item ' + (index + 1))
  const project = await makeProject(t, {
    'src/scratch/Inbox.tsx': `
      /** A plain list. */
      export const List = ({ title, items = [] }) => (
        <section><h2>{title} list</h2><ul>{items.length ? items.map((item) => <li key={item}>{item}</li>) : <li>Nothing yet</li>}</ul></section>
      )
      /** Cards. */
      export const Cards = ({ title, items = [] }) => (
        <section><h2>{title} cards</h2>{items.length ? items.map((item) => <p key={item}>{item} card</p>) : <p>No cards</p>}</section>
      )
    `,
  })
  const states = { Empty: { items: [] }, One: { items: ['Only item'] }, Full: { items } }
  const run = await compare(t, project, ['src/scratch/Inbox.tsx', '--keep', '--props', '{"title":"Inbox","items":["From props"]}', '--states', JSON.stringify(states)])
  const session = await (await fetch(run.api)).json()
  assert.deepEqual(session.variants.map((variant) => [variant.id, variant.export]), [['List', 'List'], ['Cards', 'Cards']])
  assert.deepEqual(session.states, Object.entries(states).map(([name, props]) => ({ name, props })))

  const page = await newPage(t)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(run.url)
  const list = page.frameLocator('iframe[title="Variant List"]')
  const cards = page.frameLocator('iframe[title="Variant Cards"]')
  const shown = (locator) => locator.locator('[aria-checked=true]').textContent()
  const head = page.locator('.cmp-head .cmp-states')
  // The first state, with its props laid over the session's: --props' title stays, its items don't.
  await list.getByText('Nothing yet').waitFor()
  await list.getByRole('heading', { name: 'Inbox list' }).waitFor()
  await cards.getByText('No cards').waitFor()
  assert.equal(await shown(head), 'Empty')
  const listHeight = () => page.locator('.cmp-board[data-id="List"]').evaluate((el) => parseFloat(el.style.height))
  const emptyHeight = await listHeight()

  // The control switches every board at once, and the artboards refit to the new content.
  await head.getByRole('radio', { name: 'Full' }).click()
  await list.getByText('Item 12').waitFor()
  await cards.getByText('Item 12 card').waitFor()
  await page.waitForFunction((before) => parseFloat(document.querySelector('.cmp-board[data-id="List"]').style.height) > before + 100, emptyHeight)

  // ↑/↓ step through the states, wrapping around.
  await page.keyboard.press('ArrowDown')
  await list.getByText('Nothing yet').waitFor()
  await cards.getByText('No cards').waitFor()
  assert.equal(await shown(head), 'Empty')
  await page.keyboard.press('ArrowDown')
  await cards.getByText('Only item card').waitFor()
  assert.equal(await shown(head), 'One')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await cards.getByText('Item 12 card').waitFor()
  assert.equal(await shown(head), 'Full')
  await page.waitForFunction((before) => parseFloat(document.querySelector('.cmp-board[data-id="List"]').style.height) > before + 100, emptyHeight)

  // Try keeps the state and has the same control; ↑/↓ work there too, for every variant.
  await page.keyboard.press('2')
  await page.locator('.cmp-board[data-id="Cards"][data-live]').waitFor()
  const bar = page.locator('.cmp-trybar .cmp-states')
  assert.equal(await shown(bar), 'Full')
  await page.keyboard.press('ArrowDown')
  await cards.getByText('No cards').waitFor()
  await list.getByText('Nothing yet').waitFor()
  assert.equal(await shown(bar), 'Empty')
  await bar.getByRole('radio', { name: 'One' }).click()
  await cards.getByText('Only item card').waitFor()
  await page.keyboard.press('ArrowLeft')
  await page.locator('.cmp-board[data-id="List"][data-live]').waitFor()
  await list.getByText('Only item').waitFor()
  assert.equal(await shown(bar), 'One')

  // You pick a variant, not a cell; the answer says what you were looking at.
  await page.getByRole('radio', { name: 'Phone' }).click()
  const waiting = fetch(run.api + '/choice?wait=30').then((res) => res.json())
  await page.locator('.cmp-reply').getByRole('radio', { name: 'Cards' }).click()
  await page.getByRole('textbox', { name: 'Note for the agent' }).fill('feels cramped')
  await page.locator('.cmp-submit').click()
  const answer = await waiting
  assert.deepEqual(answer, { go: 'Cards', comment: 'feels cramped', viewing: { device: 'phone', theme: 'dark', state: 'One' } })
  await page.getByRole('status').filter({ hasText: 'Sent: go with Cards.' }).waitFor()
  assert.deepEqual(JSON.parse(run.stdout().trim()), { file: 'src/scratch/Inbox.tsx', ...answer })
})

test('an answer says what the person was looking at, or nothing', async () => {
  const { parseChoice } = await tsImport('../engine/variants.ts', import.meta.url)
  const variants = [{ id: 'A' }, { id: 'B' }]
  const states = [{ name: 'Empty', props: {} }, { name: 'Full', props: {} }]
  const viewing = { device: 'tablet', theme: 'light', state: 'Full' }
  assert.deepEqual(parseChoice({ go: 'A', viewing }, variants, states), { go: 'A', comment: '', viewing })
  assert.deepEqual(parseChoice({ go: 'A' }, variants, states).viewing, null)
  assert.deepEqual(parseChoice({ go: 'A', viewing: { device: 'phone', theme: 'dark' } }, variants).viewing, { device: 'phone', theme: 'dark', state: null })
  assert.throws(() => parseChoice({ go: 'A', viewing: { device: 'watch', theme: 'light', state: null } }, variants), /viewing.device/)
  assert.throws(() => parseChoice({ go: 'A', viewing: { device: 'phone', theme: 'system', state: null } }, variants), /viewing.theme/)
  assert.throws(() => parseChoice({ go: 'A', viewing: { ...viewing, state: 'Loading' } }, variants, states), /viewing.state must be one of: Empty, Full/)
  assert.throws(() => parseChoice({ go: 'A', viewing }, variants), /viewing.state must be null/)
  assert.throws(() => parseChoice({ go: 'A', viewing: { ...viewing, auth: { user: 'unexpected' } } }, variants, states), /viewing.auth/)
  assert.throws(() => parseChoice({ go: 'A', viewing: 'phone' }, variants), /viewing must be/)
})

test('leaving a variant pauses its media without resetting playback position', { timeout: 30000 }, async t => {
  const project = await makeProject(t, {
    'Options.tsx': `export const First = () => <video muted/>
      export const Second = () => <audio/>`,
  })
  const run = await compare(t, project, ['Options.tsx'])
  const page = await newPage(t)
  await page.goto(run.url)
  const video = page.frameLocator('iframe[title="Variant First"]').locator('video')
  const audio = page.frameLocator('iframe[title="Variant Second"]').locator('audio')
  // Generate ten seconds of silent 8-bit PCM for real browser playback.
  const wav = Buffer.alloc(44 + 80000, 128)
  wav.write('RIFF', 0)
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
  wav.writeUInt32LE(80000, 40)
  for (const media of [video, audio]) {
    await media.evaluate(async (el, url) => {
      el.muted = true
      el.src = url
      await el.play()
      el.currentTime = 4
    }, 'data:audio/wav;base64,' + wav.toString('base64'))
  }
  await page.locator('.cmp-board[data-id=First] .cmp-cover').click()
  assert.equal(await video.evaluate(el => el.paused), false)
  assert.equal(await audio.evaluate(el => el.paused), true)
  await page.getByRole('tab', { name: 'Second' }).click()
  assert.ok(await video.evaluate(el => el.paused && el.currentTime >= 4))
  await video.evaluate(el => el.play().catch(() => {}))
  assert.equal(await video.evaluate(el => el.paused), true)
  await audio.evaluate(el => el.play())
  await page.locator('.cmp-back').click()
  assert.equal(await audio.evaluate(el => el.paused), true)
})

test('overflowing tabs respond to a mouse wheel and continued edge dragging without changing the pick', { timeout: 30000 }, async t => {
  const names = ['Current', 'DarkerGray', 'SelectedToken', 'HairlineBorder', 'RoundedCorners', 'LargeThumbnail', 'CompactLayout']
  const project = await makeProject(t, {
    'Variants.tsx': names.map(name => 'export const ' + name + ' = () => <p>' + name + '</p>').join('\n'),
  })
  const run = await compare(t, project, ['Variants.tsx', '--keep'])
  const page = await newPage(t)
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto(run.url)
  await page.getByRole('radio', { name: 'SelectedToken' }).click()
  await page.keyboard.press('1')
  const tabs = page.getByRole('tablist', { name: 'Variants' })
  const live = () => page.locator('[data-live]').getAttribute('data-id')
  await tabs.hover()
  await page.mouse.wheel(0, 110)
  await page.waitForFunction(() => document.querySelector('.cmp-tabs').scrollLeft > 50, null, { timeout: 2000 })
  assert.equal(await live(), 'Current')
  await page.mouse.wheel(0, -200)
  await page.waitForFunction(() => document.querySelector('.cmp-tabs').scrollLeft === 0)
  const box = await tabs.boundingBox()
  await page.getByRole('tab', { name: 'Current' }).hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2)
  await page.locator('[data-live][data-id=CompactLayout]').waitFor({ timeout: 3000 })
  await page.mouse.move(box.x + 3, box.y + box.height / 2)
  await page.locator('[data-live][data-id=Current]').waitFor({ timeout: 3000 })
  await page.mouse.up()
  assert.equal(await live(), 'Current')
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)
  await page.mouse.up()
  assert.equal(await page.locator('[data-live]').count(), 0)
  assert.equal(await page.getByRole('radio', { name: 'SelectedToken' }).getAttribute('aria-checked'), 'true')
  assert.equal((await fetch(run.api + '/choice')).status, 204)
})

test('comparison shortcuts respect the keyboard controls inside a variant', { timeout: 30000 }, async t => {
  const project = await makeProject(t, {
    'Variants.tsx': `export const First = () => <><input type="range" defaultValue="4" max="10"/><div role="slider" tabIndex={0}/><button>Done</button></>
      export const Second = () => <p>Second</p>`,
  })
  const run = await compare(t, project, ['Variants.tsx'])
  const page = await newPage(t)
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id=First] .cmp-cover').click()
  const frame = page.frameLocator('iframe[title="Variant First"]')
  const range = frame.locator('input')
  await range.press('ArrowRight')
  assert.equal(await range.inputValue(), '5')
  assert.equal(await page.locator('[data-live]').getAttribute('data-id'), 'First')
  await frame.locator('[role=slider]').press('ArrowLeft')
  assert.equal(await page.locator('[data-live]').getAttribute('data-id'), 'First')
  await frame.getByText('Done').press('ArrowRight')
  await page.locator('[data-live][data-id=Second]').waitFor({ timeout: 3000 })
})

test('refresh restores an unsent comparison in the same tab without submitting or carrying a draft across rounds', { timeout: 30000 }, async t => {
  const app = await makeProject(t)
  const run = await compare(t, app, ['.element/scratch/Cta.tsx', '--keep', '--states', '{"Empty":{},"Full":{"label":"Ready"}}'])
  const page = await newPage(t)
  const note = page.locator('.cmp-comment')
  const picked = page.locator('.cmp-go-option[aria-checked=true]')
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id=Outline] .cmp-cover').click()
  await page.getByRole('radio', { name: 'Full' }).click()
  await page.getByRole('radio', { name: 'Phone' }).click()
  await page.getByRole('radio', { name: 'Solid' }).click()
  await note.fill('  Keep this spacing ✨  ')
  await page.reload()
  await page.locator('[data-live][data-id=Outline]').waitFor({ timeout: 5000 })
  await page.frameLocator('[data-live] iframe').getByText('Ready (outline)').waitFor()
  assert.equal(await page.locator('.cmp-device [aria-checked=true]').getAttribute('data-device'), 'phone')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), 'Outline')
  assert.equal(await picked.textContent(), 'Solid')
  assert.equal(await note.inputValue(), '  Keep this spacing ✨  ')
  assert.equal((await fetch(run.api + '/choice')).status, 204)
  const second = await page.context().newPage()
  await second.goto(run.url)
  await second.locator('.cmp-board[data-id=Outline]').waitFor()
  assert.equal(await second.locator('[data-live]').count(), 0)
  assert.equal(await second.locator('.cmp-comment').inputValue(), '')
  assert.equal(await second.locator('.cmp-go-option[aria-checked=true]').count(), 0)
  await page.goto('about:blank')
  await sendJson(run.api, { question: 'New round?' })
  await page.goto(run.url)
  await page.getByText('New round?').waitFor()
  assert.equal(await note.inputValue(), '')
  assert.equal(await picked.count(), 0)
  assert.equal(await page.locator('[data-live]').count(), 0)
  await note.fill('Second draft')
  await page.reload()
  await page.locator('.cmp-board[data-id=Outline]').waitFor()
  assert.equal(await note.inputValue(), 'Second draft')
  await page.goto('about:blank')
  await sendJson(run.api + '/choice', { go: 'Outline', comment: 'Confirmed elsewhere' }, 'POST')
  await page.goto(run.url)
  await page.locator('.cmp-reply[data-sent]').waitFor()
  assert.equal(await note.inputValue(), 'Confirmed elsewhere')
  assert.equal(await picked.textContent(), 'Outline')
  assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes('Second draft')), false)
})

test('blocked storage leaves comparison controls usable', { timeout: 30000 }, async t => {
  const run = await compare(t, await makeProject(t), ['.element/scratch/Cta.tsx', '--keep'])
  const page = await newPage(t)
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
    get() { throw new DOMException('Blocked', 'SecurityError') },
  }))
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(run.url)
  await page.getByRole('radio', { name: 'Solid' }).click()
  await page.reload()
  await page.getByRole('radio', { name: 'Outline' }).click()
  await page.locator('.cmp-submit').click()
  await page.locator('.cmp-reply[data-sent]').waitFor()
  assert.deepEqual(errors, [])
})

test('a live variant edit between pointer down and up keeps the tab clickable and focused', { timeout: 30000 }, async t => {
  const source = names => names.map(name => 'export function ' + name + '() { return <p>' + name + '</p> }').join('\n')
  const project = await makeProject(t, { 'Options.tsx': source(['First', 'Second', 'Third']) })
  const run = await compare(t, project, ['Options.tsx', '--keep'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id=First] .cmp-cover').click()
  const tab = name => page.getByRole('tab', { name, exact: true })
  const held = await tab('Second').elementHandle()
  const option = await page.locator('.cmp-go-option', {hasText:'Second'}).elementHandle()
  await tab('Second').hover()
  await page.mouse.down()
  try {
    // Equal-width neighbours swap places without moving the pressed tab.
    await writeFile(join(project,'Options.tsx'), source(['Third', 'Second', 'First']))
    await page.waitForFunction(() => document.querySelector('.cmp-tab')?.dataset.id === 'Third')
    assert.ok(await held.evaluate(el => el.isConnected && document.activeElement === el))
    assert.ok(await option.evaluate(el => el.isConnected))
  } finally {
    await page.mouse.up()
  }
  await page.locator('.cmp-board[data-id=Second][data-live]').waitFor()
  await writeFile(join(project,'Options.tsx'), source(['Second', 'First', 'Fourth']))
  await tab('Fourth').waitFor()
  assert.ok(await held.evaluate(el => el.isConnected && el === document.activeElement))
  assert.equal(await page.locator('.cmp-tabs .cmp-thumb').count(), 1)
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('.cmp-tab[aria-selected=true]:focus').textContent(), 'First')
  assert.equal(await page.locator('.cmp-board[data-live]').getAttribute('data-id'), 'First')
})

test('a narrow comparison keeps a scrolled-to tab under the pointer during a live edit', {timeout:30000}, async t => {
  const names = ['Original', 'Quiet', 'DarkerGray', 'SelectedToken', 'HairlineBorder', 'LargeThumbnail', 'CompactLayout']
  const source = names => names.map(name => 'export function ' + name + '(){return <p>' + name + '</p>}').join('\n')
  const project = await makeProject(t, { 'Options.tsx': source(names) })
  const run = await compare(t, project, ['Options.tsx', '--keep'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.setViewportSize({width:320,height:740})
  await page.goto(run.url)
  await page.locator('.cmp-board[data-id=Original] .cmp-cover').click()
  const tabs = page.getByRole('tablist')
  const last = page.getByRole('tab',{name:'CompactLayout'})
  await tabs.hover()
  await page.mouse.wheel(0,1000)
  await page.waitForFunction(() => document.querySelector('.cmp-tabs').scrollLeft > 200)
  await last.hover()
  await page.mouse.down()
  try {
    await writeFile(join(project,'Options.tsx'), source(['Quiet', 'Original', ...names.slice(2)]))
    await page.waitForFunction(() => document.querySelector('.cmp-tab')?.dataset.id === 'Quiet')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await last.evaluate(el => el.matches(':hover') && el === document.activeElement))
  } finally {
    await page.mouse.up()
  }
  await page.locator('.cmp-board[data-id=CompactLayout][data-live]').waitFor()
})

test('long comparison labels keep the selected tab and reply visible through resizing and keyboard jumps', {timeout:30000}, async t => {
  const base = 'MeetingRecordingClipAlignmentDetailPanelWithCompactPlayerAnd'
  const names = ['Current', base+'DarkBorder', base+'LightBorder']
  const app = await makeProject(t, {
    'Long.tsx':names.map(name=>'export const '+name+' = () => <p>Preview</p>').join('\n'),
  })
  const run = await compare(t,app,['Long.tsx','--keep'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.setViewportSize({width:375,height:720})
  await page.goto(run.url)
  await page.locator(".cmp-board[data-id=Current] .cmp-cover").click()
  const tab = i => page.getByRole('tab',{name:names[i],exact:true})
  const pick = page.getByRole('radio',{name:names[1],exact:true})
  await tab(0).focus()
  await page.keyboard.press('End')
  await tab(2).waitFor()
  await pick.click()
  async function fits(button) {
    const [left,right] = await button.evaluate(el=>{
      const box = el.getBoundingClientRect(),strip=el.parentElement.getBoundingClientRect()
      return [box.left-strip.left,strip.right-box.right]
    })
    assert.ok(left>=-1&&right>=-1,'selected button extends outside its strip '+[left,right])
  }
  for (const width of [375,320,820,1200]) {
    await page.setViewportSize({width,height:720})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    await fits(tab(2))
    await fits(pick)
    for (const button of [tab(2),pick]) {
      const suffix = button.locator('.cmp-strip-label > span:last-child')
      assert.ok(await suffix.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth))
    }
    assert.equal(await page.locator('.cmp-submit').textContent(), 'Send')
    assert.equal(await page.locator('.cmp-submit').getAttribute('title'), 'Send choice: ' + names[1])
    assert.equal(await tab(2).getAttribute('aria-selected'),'true')
    assert.equal(await pick.getAttribute('aria-checked'),'true')
  }
  await tab(2).press('Home')
  await fits(tab(0))
})

test('comparison samples stay local to each export and refresh without replacing the selection or input', { timeout: 30000 }, async t => {
  const samples = name => JSON.stringify({
    autoFill: ['Options.tsx'],
    props: { subtitle: 'Shared' },
    presets: { 'Options.tsx': { Solid: { name, title: 'Fixture', count: 1 }, Outline: { name: 'Other' } } },
  })
  const app = await makeProject(t, {
    'Options.tsx': ['Solid', 'Outline', 'Plain'].map(name => `
      export function ${name}({ name, title, count, subtitle }: { name: string, title: string, count: number, subtitle: string }) {
        return <div><p>{[name, title, count, subtitle].join('/')}</p><input /></div>
      }`).join('\n'),
    'samples.json': samples('First'),
  })
  const run = await compare(t, app, ['Options.tsx', '--keep', '--samples', 'samples.json',
    '--props', '{"title":"Explicit"}', '--states', '{"One":{"count":5},"Two":{"count":6}}'])
  const page = await newPage(t)
  page.setDefaultTimeout(4000)
  await page.goto(run.url)
  const variant = name => page.frameLocator('iframe[title="Variant ' + name + '"]')
  const solid = variant('Solid')
  await solid.getByText('First/Explicit/5/Shared', { exact: true }).waitFor()
  await variant('Outline').getByText('Other/Explicit/5/Shared', { exact: true }).waitFor()
  await variant('Plain').getByText('/Explicit/5/', { exact: true }).waitFor()
  await page.locator('.cmp-board[data-id=Solid] .cmp-cover').click()
  await page.locator('.cmp-view .cmp-states').getByText('Two').click()
  await solid.getByText('First/Explicit/6/Shared').waitFor()
  await solid.getByRole('textbox').fill('Keep this')
  await page.getByRole('radio', { name: 'Outline', exact: true }).click()
  const revision = () => variant('Outline').locator('html').getAttribute('data-show-element-rendered')
  await variant('Outline').getByText('Other/Explicit/6/Shared').waitFor({ state: 'attached' })
  const before = await revision()
  await writeFile(join(app, 'samples.json'), samples('Updated'))
  await solid.getByText('Updated/Explicit/6/Shared').waitFor()
  assert.equal(await solid.getByRole('textbox').inputValue(), 'Keep this')
  assert.equal(await revision(), before)
  assert.equal(await page.locator('.cmp-board[data-live]').getAttribute('data-id'), 'Solid')
  assert.equal(await page.getByRole('radio', { name: 'Outline', exact: true }).getAttribute('aria-checked'), 'true')
  const session = await (await fetch(run.api)).json()
  assert.deepEqual(session.props, { title: 'Explicit' })
})

test('attached compare resolves one automatic export for all named states and removes stale sample values', { timeout: 30000 }, async t => {
  const app = await makeProject(t, {
    'vite.config.mjs': `import react from '@vitejs/plugin-react'
      export default {plugins:[react()],server:{host:'127.0.0.1', port:${await freePort()}, strictPort:true}}`,
    'index.html': '<div>Original app</div>',
    'model.ts': 'export type Props = {name: string, label: string}',
    'Button.tsx': `import type { Props } from './model'
    export function Button({name, label}: Props){
      return <button>{label} {name}</button>
    }`,
    'samples.json': JSON.stringify({ autoFill: ['Button.tsx'], props: { name: 'Robin' } }),
  })
  await linkDeps(app, ['vite', '@vitejs/plugin-react'])
  const { origin } = await startVite(t, app, { root: app, logLevel: 'error' })
  const run = await startCli(t, app, ['compare', 'Button.tsx', '--keep', '--server', origin, '--samples', 'samples.json',
    '--states', '{"Short":{"label":"Hi"},"Long":{"label":"Welcome"}}'], {
    stream: 'stderr', pattern: /Preview\s+(http:\/\/\S+)\s+API\s+(http:\/\/\S+)\n/,
  })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(run.url)
  const button = (name, text) => page.frameLocator('iframe[title="Variant ' + name + '"]').getByRole('button', { name: text, exact: true })
  await button('Short', 'Hi Robin').waitFor()
  await button('Long', 'Welcome Robin').waitFor()
  await writeFile(join(app, 'model.ts'), 'export type Props = {name?: string, label: string}')
  await button('Short', 'Hi').waitFor()
  await button('Long', 'Welcome').waitFor()
  await writeFile(join(app, 'model.ts'), 'export type Props = {name: string, label: string}')
  await button('Long', 'Welcome Robin').waitFor()
  await writeFile(join(app, 'samples.json'), JSON.stringify({ autoFill: ['Button.tsx'], presets: { 'Button.tsx': { Other: { name: 'Unrelated' } } } }))
  await button('Short', 'Hi').waitFor()
  await button('Long', 'Welcome').waitFor()
})

test('a comparison does not inject presets from a file outside autoFill', { timeout: 20000 }, async t => {
  const app = await makeProject(t, {
    'Card.tsx': 'export default function Card({name = "Original"}) { return <p>{name}</p> }',
    'samples.json': JSON.stringify({ presets: { 'Card.tsx': { default: { name: 'Injected' } } } }),
  })
  const run = await compare(t, app, ['Card.tsx', '--samples', 'samples.json', '--keep'])
  const page = await newPage(t)
  await page.goto(run.url)
  await page.frameLocator('iframe[title="Variant default"]').getByText('Original').waitFor({ timeout: 5000 })
})

test('comparison defaults follow type-only changes without restarting unrelated variants', { timeout: 30000 }, async t => {
  const app = await makeProject(t, {
    'Options.tsx': `import type { Props } from './model'
      export function First({title, count}: Props){ return <div><input/><p>{title ?? '-'} / {count ?? '-'}</p></div> }
      export function Second({title}: {title: string}){ return <p>{title}</p> }`,
    'model.ts': 'export type Props = {title: string, count?: number}',
    'samples.json': JSON.stringify({ autoFill: ['Options.tsx'], props: { title: 'Ready', count: 7 } }),
  })
  const run = await compare(t, app, ['Options.tsx', '--keep', '--samples', 'samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(4000)
  await page.goto(run.url)
  const first = page.frameLocator('iframe[title="Variant First"]')
  const second = page.frameLocator('iframe[title="Variant Second"]')
  await first.getByText('Ready / -').waitFor()
  await second.getByText('Ready').waitFor()
  const original = await second.locator('p').elementHandle()
  await page.locator('.cmp-board[data-id=First] .cmp-cover').click()
  await first.getByRole('textbox').fill('Still here')
  await writeFile(join(app, 'model.ts'), 'export type Props = {title?: string, count: number}')
  await first.getByText('- / 7').waitFor()
  assert.equal(await first.getByRole('textbox').inputValue(), 'Still here')
  assert.ok(await original.evaluate(el => el.isConnected && el.textContent === 'Ready'))
  assert.equal(await page.locator('.cmp-board[data-live]').getAttribute('data-id'), 'First')
})
