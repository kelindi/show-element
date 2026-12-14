import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { browserPages, makeReactProject, makeTempDir, sendJson, startCli } from './helpers.mjs'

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

  // Editing the file is the next round: a new artboard appears and the answer starts over.
  await writeFile(join(project, '.element/scratch/Cta.tsx'), variants + '\n/** Text only. */\nexport const Quiet = () => <a href="#">Pay quietly</a>\n')
  await page.frameLocator('iframe[title="Variant Quiet"]').getByRole('link', { name: 'Pay quietly' }).waitFor()
  await page.waitForFunction(() => document.querySelector('.cmp-comment').placeholder === 'Not quite? Say what to try next…')
  assert.equal((await fetch(run.api + '/choice')).status, 204)

  const invalid = await sendJson(run.api + '/choice', { go: 'Nope' }, 'POST')
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).error, /go must be one of: Solid, Outline, Quiet/)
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
  assert.throws(() => parseChoice({ go: 'A', viewing: 'phone' }, variants), /viewing must be/)
})
