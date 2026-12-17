import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserPages, fakeOpener, makeReactProject, makeTempDir, startCli, writeFiles } from './helpers.mjs'

const newPage = browserPages()
const component = (name) => `export function ${name}() { return <p data-testid="shown">${name}</p> }\n`

/** A plain React project with components at several depths, and files the tree leaves out. */
async function makeProject(t) {
  const project = await makeReactProject(t, 'element-tree-', 'tree-fixture', {
    'src/App.tsx': 'export default function App() { return <p data-testid="shown">App</p> }\n',
    'src/components/ui/Badge.tsx': component('Badge'),
    'src/components/ui/Button.tsx': component('PrimaryButton') + component('GhostButton') + 'export const SIZES = ["sm", "md"]\n',
    'src/components/ui/forms/Field.jsx': component('Field'),
    // A default export that repeats a named one is listed once; one with its own name goes by that name.
    'src/components/ui/Card.tsx': component('Card') + component('CardHeader') + 'export default Card\n',
    'src/components/ui/Dialog.tsx': 'export default function Dialog() { return <p data-testid="shown">Dialog</p> }\n' + component('DialogTitle'),
    'src/features/billing/invoices/Invoice.tsx': component('Invoice'),
    // No component export: an entry file, a hook, a utility.
    'src/main.tsx': `import App from './App'\nconsole.log(<App />)\n`,
    'src/hooks/useCart.tsx': 'export function useCart() { return [] }\n',
    // A default-exported hook and a context are not components either.
    'src/hooks/useTheme.tsx': `import { createContext } from 'react'\nexport const ThemeContext = createContext('light')\nexport default function useTheme() { return 'light' }\n`,
    'src/lib/format.tsx': 'export const formatPrice = (cents: number) => String(cents)\n',
    // Tests, stories and config files, whatever they export.
    'src/components/ui/Button.test.tsx': component('ButtonTest'),
    'src/components/ui/Button.spec.jsx': component('ButtonSpec'),
    'src/components/ui/Button.stories.tsx': component('ButtonStory'),
    'vitest.config.tsx': 'export default function Config() { return null }\n',
    'src/types.d.ts': 'export declare function Typed(): null\n',
    // Ignored directories and dot-directories.
    'dist/Built.tsx': component('Built'),
    'src/vendor/Vendored.tsx': component('Vendored'),
    '.cache/Cached.tsx': component('Cached'),
    'node_modules/pkg/Packaged.tsx': component('Packaged'),
  })
  // Symlinked directories are not followed.
  await symlink(join(project, 'src/components'), join(project, 'src/linked'))
  return project
}

const texts = (locator) => locator.evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility()).map((node) => node.textContent))

test('plain JavaScript views render from the tree without running unrelated helpers', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-js-tree-', 'js-tree', {
    'src/Legacy.js': `
      export default function format() { throw Error('helper selected') }
      export const Metadata = { title: 'Metadata' }
      export function Bootstrap(){ root.render(<Label/>); return () => root.unmount() }
      export function Label({text = 'Legacy label'}) { return <button>{text}</button> }
    `,
    'src/Factories.js': `
      import R, {createElement as h, memo} from 'react'
      const Local = () => h('p', null, 'Local factory')
      export {Local as View}
      export const Wrapped = memo(Local)
      export const CTA = memo(() => <button>Continue</button>)
      export class Panel extends R.Component { render() { return R.createElement('p', null, 'Class view') } }
      export function Compute() { return 3 }
    `,
    'src/Fragment.js': 'export default () => <><span>Fragment view</span></>',
    'src/Entry.js': 'export default function main() { root.render(<App/>) }',
    'src/Template.js': 'export const Template = () => { const item = <b>Template view</b>; return item }',
    'src/Helper.js': 'export default function helper(){return document.createElement("div")}',
    'src/Data.js': 'export const Thing = () => "<html/>"',
    'src/Theme.js': 'export default { label: "<Name/>" }',
    'src/Test.test.js': 'export function Excluded(){return <div/>}',
    'src/Theme.stories.js': 'export function Demo(){return <div/>}',
    'src/pages/_document.js': "import Document from 'next/document'; export default () => <Document/>",
    'src/Widget.js': 'export const Widget = () => 42',
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const links = page.getByRole('link')
  assert.deepEqual((await links.allTextContents()).sort(), ['CTA','Factories.js','Fragment.js','Legacy.js','Panel','Template.js','View','Wrapped'])
  const open = name => page.getByRole('link', { name, exact: true }).click()
  await open('Legacy.js')
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Legacy label').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('export'), 'Label')
  await open('Factories.js')
  await frame.getByText('Local factory').waitFor()
  assert.equal(await page.locator('#files a[aria-current]').innerText(), 'View')
  await open('CTA')
  await frame.getByRole('button', { name:'Continue' }).waitFor()
  await open('Panel')
  await frame.getByText('Class view').waitFor()
  await open('Wrapped')
  await frame.getByText('Local factory').waitFor()
  await open('Template.js')
  await frame.getByText('Template view').waitFor()
  await open('Fragment.js')
  await frame.getByText('Fragment view').waitFor()
  await writeFiles(project, { 'src/Widget.js': 'export const Widget = () => <p>Now visible</p>' })
  await open('Widget.js')
  await frame.getByText('Now visible').waitFor()
  await writeFiles(project, { 'src/Legacy.js': 'export const Label = () => 42' })
  await page.getByRole('link', { name: 'Legacy.js' }).waitFor({ state: 'detached' })
  await frame.getByText('Now visible').waitFor()
})

test('tree and sidebar search local public names without mounting the re-export module', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-public-names-', 'public-names', {
    'ui/card/index.tsx': 'export default function ProfileCard() { return <button>Profile</button> }',
    'ui/options.jsx': component('Muted') + component('Loud'),
    'ui/shapes.js': 'export function Circle(){return <strong>Round</strong>} export default Circle',
    'ui/index.ts': `
      export {default as Member} from './card'
      export {default as Shape} from './shapes'
      export * from './cycle'
      export * from './options'
      export type {Loud as JustType} from './options'
    `,
    'ui/cycle.js': "export * from './index'",
    'public.js': `
      throw Error('must not run')
      import { Member as View } from './ui'
      export { View as Person }
      export { Loud as Attention } from './ui'
      export { Missing as Ghost } from './ui/cycle'
      export { Button as External } from 'other-package'
    `,
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const list = page.getByRole('link')
  assert.equal(await list.count(), 5)
  const filter = page.getByPlaceholder('Filter components')
  for (const query of ['Ghost','JustType','External']) {
    await filter.fill(query)
    assert.equal(await list.count(), 0)
  }
  for (const query of ['ProfileCard','Member','person public.js']) {
    await filter.fill(query)
    assert.deepEqual(await list.allTextContents(), ['index.tsx'])
  }
  assert.match(await list.evaluate(el => getComputedStyle(el, '::after').content), /Person/)
  await filter.press('Enter')
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', {name:'Profile'}).waitFor()
  const input = page.locator('#files input')
  await input.fill('Attention')
  await input.press('Enter')
  await frame.getByText('Loud').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('export'), 'Loud')
  await input.fill('Shape')
  await input.press('Enter')
  await frame.getByText('Round').waitFor()
  await input.fill('Renamed')
  await writeFiles(project, { 'public.js': "export { Muted as Renamed } from './ui'" })
  await page.getByRole('link', {name:'Muted'}).waitFor()
  await input.press('Enter')
  await frame.getByText('Muted').waitFor()
  await input.fill('Attention')
  assert.equal(await page.locator('.files-rows').getByRole('link').count(), 0)
})

test('deep components beyond 2,000 candidates stay searchable, auditable and live', { timeout: 30000 }, async t => {
  const path = 'packages/ui/src/DeepCard.tsx'
  const project = await makeReactProject(t, 'element-large-tree-', 'large-tree', {
    [path]: component('Compact') + component('Expanded'),
    'packages/ui/src/empty/Nested.tsx': 'export const id = 1',
  })
  // The previous breadth-first limit counted non-components before filtering.
  for (let i = 0; i < 2000; i += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, n) =>
      writeFile(join(project, 'helper' + (i + n) + '.tsx'), 'export const id = 1')))
  }
  const { url } = await startCli(t, project, [])
  const rows = await (await fetch(new URL('/__show_element__/?rows', url))).text()
  assert.match(rows, /DeepCard.tsx&amp;tree=1&amp;export=Expanded/)
  assert.doesNotMatch(rows, /helper|Nested.tsx/)
  const page = await newPage(t)
  page.setDefaultTimeout(7000)
  await page.goto(url)
  const filter = page.getByPlaceholder('Filter components')
  await filter.fill('DeepCard expanded')
  await filter.press('Enter')
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByText('Expanded').waitFor()
  const sidebar = page.locator('#files')
  const input = sidebar.getByPlaceholder('Filter components')
  await input.fill('nested')
  await writeFiles(project, { 'packages/ui/src/empty/Nested.tsx': component('Nested') })
  await sidebar.getByRole('link', { name: 'Nested.tsx' }).click()
  await frame.getByText('Nested').waitFor()
  assert.equal(await input.inputValue(), 'nested')
})

test('a project opens on a tree of its components: filter, keys, previews and the way back', { timeout: 90000 }, async (t) => {
  const project = await makeProject(t)
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  await page.goto(server.url)
  const rows = page.locator('.tree a')
  const folders = page.locator('.tree span')
  await rows.first().waitFor()

  // The page is headed by the directory's name.
  const name = await page.locator('h1').innerText()
  assert.match(name, /^element-tree-/)
  assert.equal(await page.title(), name + ' · Element')
  // Every component at every depth, folders before files; a file with several exports lists them beneath it.
  assert.deepEqual(await texts(rows), ['Field.jsx', 'Badge.tsx', 'Button.tsx', 'PrimaryButton', 'GhostButton', 'Card.tsx', 'Card', 'CardHeader', 'Dialog.tsx', 'Dialog', 'DialogTitle', 'Invoice.tsx', 'App.tsx'])
  // Chains of single-child folders are one row.
  assert.deepEqual(await texts(folders), ['src', 'components/ui', 'forms', 'features/billing/invoices'])
  assert.equal(await page.getByRole('link', { name: 'GhostButton' }).getAttribute('href'), '?path=src%2Fcomponents%2Fui%2FButton.tsx&tree=1&export=GhostButton')
  assert.equal(await page.getByRole('link', { name: 'Dialog', exact: true }).getAttribute('href'), '?path=src%2Fcomponents%2Fui%2FDialog.tsx&tree=1&export=default')

  // Typing anywhere goes to the filter, which narrows the tree without moving the page.
  const filter = page.getByRole('textbox', { name: 'Filter components' })
  const before = { box: await filter.boundingBox(), height: await page.evaluate(() => document.documentElement.scrollHeight) }
  await page.keyboard.type('ghost')
  assert.equal(await filter.inputValue(), 'ghost')
  assert.deepEqual(await texts(rows), ['Button.tsx', 'GhostButton'])
  assert.deepEqual(await texts(folders), ['src', 'components/ui'])
  assert.deepEqual(await filter.boundingBox(), before.box)
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), before.height)
  // A folder's name finds everything in it; nothing found says so.
  await filter.fill('billing')
  assert.deepEqual(await texts(rows), ['Invoice.tsx'])
  await filter.fill('nothing here')
  assert.deepEqual(await texts(rows), [])
  assert.equal(await page.getByText('No matching components.').isVisible(), true)
  // Escape clears; `/` focuses; arrows move between rows and back to the filter.
  await page.keyboard.press('Escape')
  assert.equal((await texts(rows)).length, 13)
  await page.evaluate(() => document.activeElement.blur())
  await page.keyboard.press('/')
  assert.equal(await filter.evaluate((el) => el === document.activeElement && el.value === ''), true)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Badge.tsx')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  assert.equal(await filter.evaluate((el) => el === document.activeElement), true)

  // Enter opens the first match: here an export, in its preview.
  await page.keyboard.type('ghost')
  await filter.dispatchEvent('keydown', {key:'Enter', isComposing:true})
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'GhostButton')
  await page.keyboard.press('ArrowUp')
  assert.ok(await filter.evaluate(el => el === document.activeElement))
  await filter.fill('ghost button')
  await filter.fill('ghost')
  await page.keyboard.press('Enter')
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByTestId('shown').getByText('GhostButton').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('export'), 'GhostButton')

  // The components stay beside the preview, this one marked, and move to the next one.
  const files = page.getByRole('navigation', { name: 'Components' })
  await files.locator('a[aria-current]').waitFor()
  assert.deepEqual(await texts(files.locator('a[aria-current]')), ['GhostButton'])
  assert.equal((await texts(files.locator('.files-rows a'))).length, 13)
  await files.getByRole('link', { name: 'Invoice.tsx' }).click()
  await frame.getByTestId('shown').getByText('Invoice').waitFor()
  await files.locator('a[aria-current]').waitFor()
  assert.deepEqual(await texts(files.locator('a[aria-current]')), ['Invoice.tsx'])
  // Its own filter narrows it, and Enter opens the first match.
  await files.getByRole('textbox', { name: 'Filter components' }).fill('badge')
  assert.deepEqual(await texts(files.locator('.files-rows a')), ['Badge.tsx'])
  await page.keyboard.press('Enter')
  await frame.getByTestId('shown').getByText('Badge').waitFor()

  // S hides it, and it stays hidden; the panel's Components button brings it back.
  await files.locator('a[aria-current]').waitFor()
  await page.keyboard.press('s')
  assert.equal(await files.isHidden(), true)
  await page.reload()
  await frame.getByTestId('shown').getByText('Badge').waitFor()
  assert.equal(await files.isHidden(), true)
  await page.route(/\?(rows|tree-events)=/, route => route.abort(), { times: 2 })
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('button', { name: 'Components', exact: true }).click()
  await files.getByText(/Could not load components/).waitFor()
  await page.keyboard.press('s')
  await page.keyboard.press('s')
  await files.locator('a[aria-current]').waitFor()

  // Its heading goes back to the whole tree.
  await files.getByRole('link', { name: /^element-tree-/ }).click()
  await page.locator('.tree a').first().waitFor()
  assert.equal(new URL(page.url()).pathname, '/__show_element__/')

  // A subdirectory has its own tree.
  await page.goto(new URL('/__show_element__/?path=src/components', server.url).href)
  await rows.first().waitFor()
  assert.deepEqual(await texts(rows), ['Field.jsx', 'Badge.tsx', 'Button.tsx', 'PrimaryButton', 'GhostButton', 'Card.tsx', 'Card', 'CardHeader', 'Dialog.tsx', 'Dialog', 'DialogTitle'])

  // Element pre-bundles into its own cache, not the one the project's dev server uses.
  assert.equal(existsSync(join(project, 'node_modules/.vite/show-element/deps')), true)
  assert.equal(existsSync(join(project, 'node_modules/.vite/deps')), false)
})

test('a file preview on the standalone server can list the components beside it; a comparison does not', { timeout: 90000 }, async (t) => {
  const project = await makeProject(t)
  const preview = await startCli(t, project, ['src/components/ui/Badge.tsx'])
  const page = await newPage(t)
  await page.goto(preview.url)
  // A run on one file starts on that file alone.
  const files = page.getByRole('navigation', { name: 'Components' })
  await page.frameLocator('iframe[title="Component preview"]').getByTestId('shown').waitFor()
  assert.equal(await files.isHidden(), true)
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('button', { name: 'Components', exact: true }).click()
  await files.getByRole('link', { name: 'Invoice.tsx' }).waitFor()
  assert.deepEqual(await texts(files.locator('a[aria-current]')), ['Badge.tsx'])

  const comparison = await startCli(t, project, ['compare', 'src/components/ui/Button.tsx'], { stream: 'stderr' })
  await page.goto(comparison.url)
  await page.locator('#compare:not([hidden])').waitFor()
  assert.equal(await page.locator('.pm-all').isHidden(), true)
})

test('a hidden folder allows only the component selected on the command line', { timeout: 60000 }, async (t) => {
  const project = await makeProject(t)
  await writeFiles(project, { '.cache/Other.tsx': component('Other') })
  const outside = await makeTempDir(t, 'element-outside-')
  await writeFiles(outside, { 'Outside.tsx': component('Outside') })
  await symlink(outside, join(project, 'linked'), 'junction')
  const preview = await startCli(t, project, ['.cache/Cached.tsx'])
  const page = await newPage(t)
  const response = await page.goto(preview.url)
  assert.equal(response.status(), 200)
  assert.equal(await page.frameLocator('iframe[title="Component preview"]').getByTestId('shown').textContent(), 'Cached')

  const route = (path) => new URL('/__show_element__/?path=' + encodeURIComponent(path), preview.url)
  for (const path of ['.cache', '.cache/Other.tsx', 'dist/Built.tsx', 'linked/Outside.tsx']) {
    assert.equal((await fetch(route(path))).status, 404, path)
  }
  const tree = await (await fetch(route(''))).text()
  assert.doesNotMatch(tree, /Cached\.tsx|Other\.tsx/)
})

test('a directory opens in the browser unless --no-open; one without components says so', { timeout: 60000 }, async (t) => {
  const project = await makeTempDir(t, 'element-tree-empty-')
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'empty', private: true }),
    'src/main.tsx': 'console.log(<p />)\n',
  })
  const opener = await fakeOpener(t)
  const server = await startCli(t, project, [], { opener })
  assert.equal(await opener.opened(), server.url)

  const page = await newPage(t)
  await page.goto(server.url)
  assert.equal(await page.locator('main').innerText(), 'No components to preview in this directory.')
  assert.equal(await page.getByRole('textbox').count(), 0)

  const quiet = await fakeOpener(t)
  await startCli(t, project, ['.', '--no-open'], { opener: quiet })
  assert.equal(await quiet.opened(1500), null)
})

test('opening a tree link keeps files visible at desktop, terminal and phone widths', { timeout: 45000 }, async t => {
  const project = await makeProject(t)
  const server = await startCli(t, project, ['src/components'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const files = page.getByRole('navigation', { name: 'Components' })
  const frame = page.locator('iframe[title="Component preview"]')
  for (const width of [1080, 620, 375]) {
    await page.setViewportSize({ width, height: 750 })
    await page.goto(server.url)
    await page.evaluate(() => localStorage.setItem('element:files', '0'))
    await page.getByRole('link', { name: 'Badge.tsx' }).click()
    await files.locator('a[aria-current]').waitFor()
    const nav = await files.boundingBox()
    const preview = await frame.boundingBox()
    assert.ok(nav.width > 0 && nav.height > 0 && preview.width >= 300 && preview.height >= 300)
    assert.ok(nav.x + nav.width <= preview.x || nav.y + nav.height <= preview.y)
    const filter = files.getByRole('textbox', { name: 'Filter components' })
    await filter.fill('card')
    await files.getByRole('link', { name: 'CardHeader' }).click()
    await files.locator('a[aria-current]').filter({ hasText: 'CardHeader' }).waitFor()
    assert.equal(await filter.inputValue(), 'card')
    await page.reload()
    await files.locator('a[aria-current]').filter({ hasText: 'CardHeader' }).waitFor()
    assert.equal(await filter.inputValue(), 'card')
    await files.getByRole('button', { name: 'Hide components' }).click()
    await page.reload()
    await frame.waitFor()
    assert.ok(await files.isHidden())
  }
})

test('tree navigation restores applied props and sample undo independently for each export', { timeout: 45000 }, async t => {
  const project = await makeProject(t)
  await writeFiles(project, {
    'Profiles.tsx': `
      export function Member({name, role}: {name: string, role: 'Admin'|'Editor'}) {
        return <p>{name || 'Unnamed'} / {role || 'Unknown'}</p>
      }
      export function Guest({name}: {name?: string}) { return <p>{name || 'Guest'}</p> }
    `,
  })
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  const link = name => page.getByRole('link', { name, exact: true })
  const button = name => page.getByRole('button', { name, exact: true })
  const props = async () => {
    await button('Element controls').click()
    await page.getByRole('tab', { name: 'Props' }).click()
  }
  await link('Member').click()
  await frame.getByText('Unnamed / Unknown').waitFor()
  await props()
  await button('Fill samples').click()
  await page.getByRole('textbox', { name: 'name', exact: true }).fill('Taylor')
  await frame.getByText('Taylor / Admin').waitFor()
  await page.keyboard.press('Escape')
  await link('Guest').click()
  await frame.getByText('Guest').waitFor()
  await link('Member').click()
  await frame.getByText('Taylor / Admin').waitFor()
  await props()
  await button('Undo samples').click()
  await frame.getByText('Taylor / Unknown').waitFor()
  await button('JSON').click()
  const editor = page.getByRole('textbox', { name: 'Props JSON' })
  await editor.fill('{"name":"Draft"}')
  await button('Component export: Member').click()
  await page.getByRole('menuitemradio', { name: 'Guest' }).click()
  await frame.getByText('Guest').waitFor()
  assert.deepEqual(JSON.parse(await editor.inputValue()), {})
  await button('JSON').click()
  await page.getByRole('textbox', { name: 'name', exact: true }).fill('River')
  await page.reload()
  await frame.getByText('River').waitFor()
  await link('Member').click()
  await frame.getByText('Taylor / Unknown').waitFor()
  await props()
  await button('JSON').click()
  assert.equal(await editor.inputValue(), '{"name":"Draft"}')
  await button('Apply').click()
  await frame.getByText('Draft / Unknown').waitFor()
  await button('JSON').click()
  await button('Clear').click()
  await page.reload()
  await frame.getByText('Unnamed / Unknown').waitFor()
  await link('Guest').click()
  await frame.getByText('River').waitFor()
})

test('tree restores scroll and keeps unapplied drafts separate from the live preview and other tabs', { timeout: 40000 }, async t => {
  const project = await makeReactProject(t, 'element-tree-restore-', 'tree', Object.fromEntries(
    Array.from({ length: 36 }, (_, i) => ['File' + i + '.tsx', 'export default function Item({label = "Initial"}) { return <p>{label}</p> }']),
  ))
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.setViewportSize({width: 980, height: 490})
  await page.goto(server.url)
  const open = name => page.getByRole('link', {name, exact:true}).click()
  const here = page.locator('#files [aria-current]')
  const scroll = () => page.locator('.files-rows').evaluate(el => el.scrollTop)
  await open('File24.tsx')
  await here.waitFor()
  const y = (await here.boundingBox()).y
  await writeFiles(project, { 'Before.tsx': component('Before') })
  await page.locator('#files a[href*="Before.tsx"]').waitFor({ state: 'attached' })
  assert.equal((await here.boundingBox()).y, y)
  const top = await scroll()
  assert.ok(top > 0)
  await open('File25.tsx')
  await here.filter({hasText:'File25'}).waitFor()
  assert.equal(await scroll(), top)
  const preview = page.frameLocator('iframe').getByText('Initial')
  await preview.waitFor()
  const showEditor = async () => {
    await page.getByRole('button', {name:'Element controls'}).click()
    await page.getByRole('tab', {name:'Props'}).click()
    await page.getByRole('button', { name: 'JSON', exact:true }).click()
  }
  await showEditor()
  const editor = page.getByRole('textbox', { name:'Props JSON' })
  await editor.fill('{"label":"Incomplete')
  await page.keyboard.press('Escape')
  await open('File1.tsx')
  await here.filter({hasText:'File1.'}).waitFor()
  await preview.waitFor()
  const reopen = async () => {
    await page.getByRole('button', {name:'Element controls'}).click()
    await page.getByRole('tab', {name:'Props'}).click()
    await editor.waitFor()
  }
  await reopen()
  assert.deepEqual(JSON.parse(await editor.inputValue()), {})
  await editor.fill('{"label":"Other"}')
  await page.getByRole('button', { name:'Apply', exact:true }).click()
  await page.frameLocator('iframe').getByText('Other').waitFor()
  await page.keyboard.press('Escape')
  await page.goBack()
  await here.filter({hasText:'File25'}).waitFor()
  await preview.waitFor()
  assert.ok(await here.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
  const restoredTop = await scroll()
  await reopen()
  assert.equal(await editor.inputValue(), '{"label":"Incomplete')
  await page.reload()
  await preview.waitFor()
  await here.waitFor()
  assert.equal(await scroll(), restoredTop)
  await showEditor()
  assert.equal(await editor.inputValue(), '{"label":"Incomplete')
  await editor.fill('{"label":"Edited"}')
  await page.getByRole('button', { name:'Apply', exact:true }).click()
  await page.frameLocator('iframe').getByText('Edited').waitFor()
  await page.reload()
  await page.frameLocator('iframe').getByText('Edited').waitFor()
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.frameLocator('iframe').getByText('Initial').waitFor({timeout:5000})
})

test('open directory and sidebar follow added, renamed and removed components without losing focus or remounting', { timeout: 45000 }, async t => {
  const project = await makeReactProject(t, 'element-live-tree-', 'live-tree', {
    'src/Host.tsx': `import { useState } from 'react'
      export default function Host() { const [n, set] = useState(0); return <button onClick={() => set(n+1)}>Count {n}</button> }`,
    'src/new/empty.tsx': 'export const value = 1',
  })
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(new URL('/__show_element__/?path=src/new', server.url).href)
  await page.getByText('No components to preview in this directory.').waitFor()
  const file = 'src/new/First.tsx'
  await writeFiles(project, { [file]: component('First') })
  const link = name => page.getByRole('link', { name, exact: true })
  await link('First.tsx').waitFor()
  assert.equal(await link('Host.tsx').count(), 0)
  await rename(join(project, file), join(project, 'src/new/Second.tsx'))
  await link('Second.tsx').waitFor()
  assert.equal(await link('First.tsx').count(), 0)
  const rootSearch = page.locator('.tree-head input')
  await rootSearch.fill('second')
  await link('Second.tsx').focus()
  await unlink(join(project, 'src/new/Second.tsx'))
  await page.getByText('No components to preview in this directory.').waitFor()
  assert.ok(await rootSearch.evaluate(el => el === document.activeElement))
  await rootSearch.press('Escape')
  assert.equal(await rootSearch.inputValue(), '')
  await rootSearch.fill('third')
  await writeFiles(project, { [file]: component('First'), 'src/new/Third.tsx': component('Third') })
  await link('Third.tsx').waitFor()
  assert.equal(await rootSearch.inputValue(), 'third')
  assert.equal(await link('First.tsx').count(), 0)
  await unlink(join(project, file))
  await unlink(join(project, 'src/new/Third.tsx'))
  await page.getByText('No components to preview in this directory.').waitFor()
  await page.goto(server.url)
  const original = await link('Host.tsx').elementHandle()
  await writeFiles(project, { 'src/Before.tsx': component('Before') })
  await link('Before.tsx').waitFor()
  assert.ok(await original.evaluate(el => el.isConnected))
  await unlink(join(project, 'src/Before.tsx'))
  await link('Before.tsx').waitFor({state:'detached'})
  assert.ok(await original.evaluate(el => el.isConnected))
  await link('Host.tsx').click()
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('button', { name:'Count 0' }).click()
  const search = page.locator('#files input')
  await search.fill('src')
  await search.evaluate(el => el.setSelectionRange(1, 2))
  await writeFiles(project, { [file]: component('First') + component('Other') })
  await link('Other').waitFor()
  assert.deepEqual(await search.evaluate(el => [document.activeElement === el, el.value, el.selectionStart, el.selectionEnd]), [true, 'src', 1, 2])
  const row = await link('Other').elementHandle()
  await writeFiles(project, { [file]: component('First') + component('Other') + '// body edit' })
  // Let the watcher's edit batch settle. No new list should be published.
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await row.evaluate(el => el.isConnected), true)
  await link('Other').focus()
  await writeFiles(project, { [file]: component('Next') + component('Other') })
  await link('Next').waitFor()
  assert.equal(await link('Other').evaluate(el => document.activeElement === el), true)
  await unlink(join(project, file))
  await link('Next').waitFor({state:'detached'})
  assert.equal(await search.evaluate(el => document.activeElement === el), true)
  assert.equal(await page.locator('#files a[aria-current]').innerText(), 'Host.tsx')
  await page.getByRole('button', { name: 'Hide components' }).click()
  await writeFiles(project, { [file]: component('Reopened') })
  await page.keyboard.press('s')
  await link('First.tsx').waitFor()
  assert.equal(await search.inputValue(), 'src')
  await frame.getByRole('button', { name:'Count 1' }).waitFor()
})

test('an open file can follow a verified rename with the selected export, applied props and draft', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-moved-','moved',{
    'Old.tsx':`
      export function Member({name}:{name:string}) {return <p>{name || 'Member'}</p>}
      export function Guest() {return <p>Guest</p>}`,
    'Start.tsx':'export default function Start(){return <p>Welcome</p>}',
  })
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link',{name:'Start.tsx'}).click()
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  await frame.getByText('Welcome').waitFor()
  await files.getByRole('textbox').fill('Old')
  await files.getByRole('link',{name:'Member'}).click()
  await frame.getByText('Member').waitFor()
  const props = async () => {
    await page.getByRole('button',{name:'Element controls'}).click()
    await page.getByRole('tab',{name:'Props'}).click()
  }
  await props()
  await page.getByRole('textbox',{name:'name',exact:true}).fill('Edited')
  await frame.getByText('Edited').waitFor()
  await page.getByRole('button',{name:'JSON',exact:true}).click()
  const draft = page.getByRole('textbox',{name:'Props JSON'})
  await draft.fill('{"name":')
  await page.keyboard.press('Escape')
  await rename(join(project,'Old.tsx'),join(project,'New.tsx'))
  await files.getByText('Moved to New.tsx').waitFor()
  await frame.getByText('Edited').waitFor()
  await files.getByRole('button',{name:'Open',exact:true}).click()
  await page.waitForURL(u=>u.searchParams.get('path')==='New.tsx' && u.searchParams.get('export')==='Member')
  await frame.getByText('Edited').waitFor()
  assert.equal(await files.getByRole('textbox').inputValue(),'')
  assert.equal(await files.locator('[aria-current]').innerText(),'Member')
  await props()
  if (!await draft.isVisible()) await page.getByRole('button',{name:'JSON',exact:true}).click()
  assert.equal(await draft.inputValue(),'{"name":')
  await page.goBack()
  await frame.getByText('Welcome').waitFor()
  await page.goForward()
  await frame.getByText('Edited').waitFor()
})

test('the open preview follows a rename after consecutive atomic editor saves', {timeout:30000}, async t => {
  const source = label => `export default function Card(){return <p>${label}</p>}`
  const project = await makeReactProject(t,'element-save-rename-','save-rename',{
    'Card.tsx':source('Original'),
    'Other.tsx':source('Unrelated'),
  })
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  const received = tab => {
    const ids = []
    tab.on('websocket',ws=>ws.on('framereceived',({payload})=>{
      if (typeof payload !== 'string' || !payload.includes('show-element:file-id')) return
      const packet = JSON.parse(payload)
      if (packet.event === 'show-element:file-id') ids.push(packet.data)
    }))
    return ids
  }
  const updates = received(page)
  const other = await newPage(t)
  const unrelated = received(other)
  await other.goto(url)
  await other.getByRole('link',{name:'Other.tsx'}).click()
  await other.frameLocator('iframe').getByText('Unrelated').waitFor()
  await page.goto(url)
  await page.getByRole('link',{name:'Card.tsx'}).click()
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  await files.locator('[aria-current]').waitFor()
  await frame.getByText('Original').waitFor()
  for (const label of ['Draft','Latest']) {
    await writeFile(join(project,'.editor-save'),source(label))
    await rename(join(project,'.editor-save'),join(project,'Card.tsx'))
    await frame.getByText(label).waitFor()
  }
  await rename(join(project,'Card.tsx'),join(project,'Moved.tsx'))
  await files.getByText('Moved to Moved.tsx').waitFor()
  assert.deepEqual(updates.map(update=>update.path),['Card.tsx','Card.tsx'])
  assert.notEqual(updates[0].id,updates[1].id)
  assert.deepEqual(unrelated,[])
  await files.getByRole('button',{name:'Open',exact:true}).click()
  await page.waitForURL(u=>u.searchParams.get('path')==='Moved.tsx')
  await frame.getByText('Latest').waitFor()
})

test('moving a large folder follows the open file with a bounded number of requests', {timeout:30000}, async t => {
  const sources = Object.fromEntries(Array.from({length:80},(_,i)=>['old/Item'+i+'.tsx',component('Item'+i)]))
  const project = await makeReactProject(t,'element-folder-','folder',sources)
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link',{name:'Item0.tsx',exact:true}).click()
  const files = page.locator('#files')
  await files.locator('[aria-current]').waitFor()
  await page.frameLocator('iframe').getByText('Item0',{exact:true}).waitFor()
  const checks = []
  page.on('request',request=>{
    if (new URL(request.url()).searchParams.has('show-element-file')) checks.push(request.url())
  })
  await rename(join(project,'old'),join(project,'new'))
  await files.getByText('Moved to new/Item0.tsx').waitFor()
  assert.equal(checks.length,1,checks.join('\n'))
  await files.getByRole('button',{name:'Open',exact:true}).click()
  await page.waitForURL(u=>u.searchParams.get('path')==='new/Item0.tsx')
  await page.frameLocator('iframe').getByText('Item0',{exact:true}).waitFor()
  assert.equal(await files.locator('[aria-current]').innerText(),'Item0.tsx')
})

test('deleting the only open file warns without treating a same-content file as a rename', {timeout:30000}, async t => {
  const source = "export default function Card(){return <p>Before</p>}"
  const project = await makeReactProject(t,'element-deleted-','deleted',{'Card.tsx':source})
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link',{name:'Card.tsx'}).click()
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  await frame.getByText('Before').waitFor()
  await files.locator('[aria-current]').waitFor()
  await unlink(join(project,'Card.tsx'))
  const missing = files.getByText('Card.tsx was moved or removed.')
  await missing.waitFor()
  const probe = page.waitForResponse(r=>new URL(r.url()).searchParams.has('show-element-file'))
  await writeFiles(project,{'Copy.tsx':source})
  await probe
  await missing.waitFor()
  assert.ok(!await files.getByRole('button',{name:'Open',exact:true}).isVisible())
  await writeFiles(project,{'Card.tsx':source.replace('Before','Restored')})
  await missing.waitFor({state:'hidden'})
  await frame.getByText('Restored').waitFor()
  assert.equal(await files.locator('[aria-current]').innerText(),'Card.tsx')
})

test('a fresh sidebar receives its initial rows and edits on one connection', { timeout:30000 }, async t => {
  const file = 'src/Design & QA/Übersicht.tsx'
  const project = await makeReactProject(t,'element-first-stream-','first-stream',{
    [file]:component('Overview') + component('Details'),
    'Other.tsx':component('Other'),
  })
  const server = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  const calls = []
  page.on('request',request=>{
    const params = new URL(request.url()).searchParams
    if (params.has('rows') || params.has('tree-events')) calls.push(params.toString())
  })
  const url = new URL('/__show_element__/',server.url)
  url.searchParams.set('path',file)
  url.searchParams.set('export','Details')
  url.searchParams.set('tree','1')
  await page.goto(url.href)
  const files = page.locator('#files')
  await files.locator('[aria-current]').filter({hasText:'Details'}).waitFor()
  await page.frameLocator('iframe').getByText('Details').waitFor()
  await writeFiles(project,{'New.tsx':component('New')})
  await files.getByRole('link',{name:'New.tsx'}).waitFor()
  assert.deepEqual(calls,['tree-events='])
  await files.getByRole('textbox').fill('übersicht details')
  assert.deepEqual(await texts(files.locator('.files-rows a')),['Übersicht.tsx','Details'])
  assert.equal(await files.locator('[aria-current]').innerText(),'Details')
})

test('a failed initial sidebar reconnects without losing the filter, edits or mounted preview', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-first-rows-','initial-rows',{
    'Card.tsx':"export default function Card({title='Initial'}:{title?:string}){return <p>{title}</p>}",
    'Badge.tsx':component('Badge'),
  })
  const server = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  let offline = true
  const requests = []
  await page.route(/\?(rows|tree-events)=/,route=>{
    requests.push(route.request().url())
    return offline ? route.fulfill({status:503}) : route.continue()
  })
  await page.goto(new URL('/__show_element__/?path=Card.tsx&tree=1',server.url).href)
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  await frame.getByText('Initial').waitFor()
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('textbox',{name:'title',exact:true}).fill('Edited')
  const content = await frame.getByText('Edited').elementHandle()
  await page.keyboard.press('Escape')
  await files.getByText(/Could not load components/).waitFor()
  const input = files.getByRole('textbox')
  await input.fill('card')
  offline = false
  await files.locator('a[aria-current]').waitFor()
  assert.equal(await input.inputValue(),'card')
  assert.ok(await input.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await texts(files.locator('.files-rows a')),['Card.tsx'])
  assert.equal(await content.evaluate(el=>el.isConnected && el.innerText),'Edited')
  assert.ok(requests.some(url=>url.includes('rows=')))
  assert.ok(requests.some(url=>url.includes('tree-events=')))
  await writeFiles(project,{'CardGroup.tsx':component('CardGroup')})
  await files.getByRole('link',{name:'CardGroup.tsx'}).waitFor()
})

async function bufferFirstTreeStream(page) {
  await page.addInitScript(() => {
    const Native = window.EventSource
    window.EventSource = class extends Native {
      constructor(url) {
        if (!String(url).includes('tree-events')) return new Native(url)
        if (!window.bufferedTree) {
          const stream = new EventTarget()
          stream.close = () => { stream.closed = true }
          window.bufferedTree = stream
          return stream
        }
        super(url)
        window.treeStream = this
      }
    }
  })
}

test('an empty sidebar promptly falls back after headers and resumes live updates', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-silent-sidebar-','silent-sidebar',{
    'Card.tsx':component('Card'), 'Badge.tsx':component('Badge'),
  })
  const server = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.clock.install()
  await bufferFirstTreeStream(page)
  await page.goto(new URL('/__show_element__/?path=Card.tsx&tree=1',server.url).href)
  await page.waitForFunction(() => window.bufferedTree)
  const filter = page.getByRole('textbox', {name: 'Filter components'})
  await filter.fill('card')
  await page.clock.fastForward(350)
  assert.ok(await page.evaluate(() => !window.bufferedTree.closed))
  await page.evaluate(() => window.bufferedTree.dispatchEvent(new Event('open')))
  const snapshot = page.waitForResponse(response => response.url().includes('rows='))
  await page.clock.fastForward(250)
  assert.ok(await page.evaluate(() => window.bufferedTree.closed))
  assert.equal((await snapshot).status(), 200)
  await page.locator('#files [aria-current]').waitFor()
  await page.clock.fastForward(1100)
  await page.waitForFunction(() => window.treeStream?.readyState === EventSource.OPEN)
  await writeFiles(project, {'CardGroup.tsx':component('CardGroup')})
  await page.getByRole('link',{name:'CardGroup.tsx'}).waitFor()
  assert.equal(await filter.inputValue(),'card')
})

test('a buffered tree stream falls back to rows, reconnects and keeps the filter', async t => {
  const project = await makeProject(t)
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await bufferFirstTreeStream(page)
  await page.goto(server.url)
  await page.waitForFunction(() => window.bufferedTree)
  const filter = page.getByRole('textbox', {name: 'Filter components'})
  await page.evaluate(() => window.bufferedTree.dispatchEvent(new Event('open')))
  await filter.fill('fresh')
  const snapshot = page.waitForResponse(response => response.url().includes('rows='))
  await writeFiles(project, { 'src/Fresh.tsx': component('Fresh') })
  assert.equal((await snapshot).status(), 200)
  await page.getByRole('link', { name: 'Fresh.tsx', exact: true }).waitFor()
  await page.waitForFunction(() => window.bufferedTree.closed && window.treeStream?.readyState === EventSource.OPEN)
  await writeFiles(project, { 'src/Fresher.tsx': component('Fresher') })
  await page.getByRole('link', { name: 'Fresher.tsx', exact: true }).waitFor()
  assert.equal(await filter.inputValue(), 'fresh')
})

test('many visible file trees leave room for navigation and still receive changes', { timeout: 30000 }, async t => {
  const project = await makeProject(t)
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  const pages = [page, ...await Promise.all(Array.from({length: 7}, () => page.context().newPage()))]
  for (const tab of pages) {
    tab.setDefaultTimeout(5000)
    await tab.goto(server.url, {waitUntil: 'domcontentloaded'})
    await tab.getByRole('link', {name: 'Badge.tsx', exact: true}).waitFor()
  }
  const fresh = name => `export function Fresh(props: {${name}?: string}) { return <p data-testid="shown">Fresh</p> }`
  await writeFiles(project, {'src/Fresh.tsx': fresh('label')})
  await Promise.all(pages.map(tab => tab.getByRole('link', {name: 'Fresh.tsx'}).waitFor()))
  const last = pages.at(-1)
  await last.getByRole('link', {name: 'Fresh.tsx'}).click()
  await last.frameLocator('iframe').getByTestId('shown').waitFor()
  await last.getByRole('button', {name: 'Element controls'}).click()
  const snapshot = last.waitForResponse(response => response.url().includes('show-element-props=snapshot'))
  await last.getByRole('tab', {name: 'Props'}).click()
  const unchanged = await snapshot
  assert.equal(unchanged.status(), 204)
  const version = new URL(unchanged.url()).searchParams.get('version')
  assert.ok(version)
  await last.getByRole('textbox', {name: 'label', exact: true}).waitFor()
  const changed = last.waitForResponse(response => response.url().includes('show-element-props=snapshot') && response.status() === 200)
  await writeFiles(project, {'src/Fresh.tsx': fresh('caption')})
  const next = (await changed).headers()['x-element-props']
  assert.ok(next && next !== version)
  await last.getByRole('textbox', {name: 'caption', exact: true}).waitFor()
  const live = last.waitForRequest(request => request.url().includes('show-element-props=1'))
  await Promise.all(pages.slice(0, -1).map(tab => tab.close()))
  assert.equal(new URL((await live).url()).searchParams.get('version'), next)
})

test('tree autoFill applies before mount only to listed files and remembers undo and clear', {timeout:30000}, async t => {
  const project = await makeProject(t)
  const source = `
    export default function Book({book}: {book: unknown}) {
      if (!book) window.missing = true
      return <p>{book?.title ?? 'Empty'}</p>
    }
  `
  await writeFiles(project, {
    'Book.tsx':source, 'Other.tsx':source.replace('function Book','function Other'),
    'examples.json':JSON.stringify({autoFill:['Book.tsx'],props:{book:{title:'Sample book'}}}),
  })
  const server = await startCli(t,project,['--samples','examples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(server.url)
  const frame = page.frameLocator('iframe')
  const props = async () => {
    await page.getByRole('button',{name:'Element controls'}).click()
    await page.getByRole('tab',{name:'Props'}).click()
  }
  await page.getByRole('link',{name:/Book/}).first().click()
  await frame.getByText('Sample book').waitFor()
  assert.equal(await frame.locator('body').evaluate(()=>window.missing),undefined)
  await props()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByText('Empty').waitFor()
  await page.reload()
  await frame.getByText('Empty').waitFor()
  await props()
  await page.getByRole('button',{name:'Fill samples'}).click()
  await frame.getByText('Sample book').waitFor()
  await page.getByRole('button',{name:'Clear',exact:true}).click()
  await frame.getByText('Empty').waitFor()
  await page.reload()
  await frame.getByText('Empty').waitFor()
  await page.getByRole('link',{name:/Other/}).first().click()
  await frame.getByText('Empty').waitFor()
})

test('live presets keep edits and JSON drafts through incomplete and atomic saves', {timeout:30000}, async t => {
  const project = await makeProject(t)
  const examples = label => JSON.stringify({
    autoFill:['LiveExample.tsx'], presets:{'LiveExample.tsx':{default:{name:'Sample',label}}},
  })
  await writeFiles(project,{
    'LiveExample.tsx':'export default function LiveExample({name,label}:{name:string;label:string}) { return <p>{name} {label}</p> }',
    'examples.json':examples('First'),
  })
  const {url} = await startCli(t,project,['--samples','examples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(8000)
  await page.goto(url)
  await page.getByRole('link',{name:/LiveExample/}).first().click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Sample First').waitFor()
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('textbox',{name:'name',exact:true}).fill('Edited')
  await frame.getByText('Edited First').waitFor()
  await page.getByRole('button',{name:'JSON',exact:true}).click()
  const draft = page.getByRole('textbox',{name:'Props JSON'})
  await draft.fill('{"name":')
  await writeFiles(project,{'examples.json':'{'})
  await page.waitForTimeout(500)
  assert.equal(await frame.getByText('Edited First').count(),1)
  await writeFiles(project,{'save.tmp':examples('Second')})
  await rename(join(project,'save.tmp'),join(project,'examples.json'))
  await frame.getByText('Edited Second').waitFor()
  assert.equal(await draft.inputValue(),'{"name":')
  await page.reload()
  await frame.getByText('Edited Second').waitFor()
})

test('file presets fill only selected exports, supply callbacks and preserve edits through undo', {timeout:30000}, async t => {
  const project = await makeProject(t)
  await writeFiles(project, {
    'Dialogs.tsx': `
      export function Confirm({open=false, onDismiss, title}: {open?:boolean; onDismiss:()=>void; title:string}) {
        return open ? <button onClick={()=>onDismiss()}>{title} {typeof onDismiss}</button> : <p>Closed</p>
      }
      export function Other({title}:{title:string}) { return <p>{title || 'Unfilled'}</p> }
    `,
    'examples.json':JSON.stringify({
      props:{title:'Shared'},
      autoFill:['Dialogs.tsx'],
      presets:{'Dialogs.tsx':{Confirm:{open:true,title:'Custom',onDismiss:{$showElement:'sample:noop'}}}},
    }),
  })
  const server = await startCli(t,project,['--samples','examples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(server.url)
  const frame = page.frameLocator('iframe')
  const link = name => page.getByRole('link',{name,exact:true})
  await link('Other').click()
  await frame.getByText('Unfilled').waitFor()
  await link('Confirm').click()
  await frame.getByRole('button',{name:'Custom function'}).click()
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('textbox',{name:'title',exact:true}).fill('Edited')
  await frame.getByText('Edited function').waitFor()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByText('Closed').waitFor()
  await page.getByRole('button',{name:'Fill samples'}).click()
  await frame.getByText('Edited function').waitFor()
  assert.deepEqual(errors,[])
})

test('sidebar navigation revalidates cached rows and transfers changes', {timeout:20000}, async t => {
  const project = await makeProject(t)
  const server = await startCli(t,project,[])
  const url = new URL('/__show_element__/?rows',server.url)
  const original = await fetch(url)
  const tag = original.headers.get('etag')
  assert.equal(tag, '"' + original.headers.get('x-element-tree') + '"')
  assert.match(await original.text(),/GhostButton/)
  const revalidate = () => fetch(url,{headers:{'If-None-Match':tag}})
  const unchanged = await revalidate()
  assert.equal(unchanged.status,304)
  assert.equal(await unchanged.text(),'')
  await writeFiles(project,{'src/components/ui/Button.tsx':component('Updated') + component('Secondary')})
  for (let i=0; i<60; i++) {
    const next = await revalidate()
    if (next.status===304) {
      await new Promise(resolve=>setTimeout(resolve,50))
      continue
    }
    assert.equal(next.status,200)
    assert.notEqual(next.headers.get('etag'),tag)
    assert.match(await next.text(),/Secondary/)
    return
  }
  assert.fail('The sidebar did not receive the changed exports')
})

test('sample layouts give width-dependent previews room without affecting siblings', {timeout:30000}, async t => {
  const project = await makeProject(t)
  await writeFiles(project,{
    'Bar.tsx':'export default function Bar(){return <div style={{height:1,width:"100%"}} data-testid="line"/>}',
    'examples.json':JSON.stringify({layouts:{'Bar.tsx':'padded'}}),
  })
  const server = await startCli(t,project,['--samples','examples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(server.url)
  await page.getByRole('link',{name:'Bar.tsx'}).click()
  const frame = page.frameLocator('iframe')
  const line = await frame.getByTestId('line').boundingBox()
  assert.ok(line.width>100)
  assert.equal(await frame.locator('html').getAttribute('data-show-element-layout'),'padded')
  await page.getByRole('link',{name:'App.tsx'}).click()
  await frame.getByTestId('shown').waitFor()
  assert.equal(await frame.locator('html').getAttribute('data-show-element-layout'),'centered')
})

test('a runtime-only class export receives its preset before mount and remembers undo', {timeout:30000}, async t => {
  const project = await makeProject(t)
  await writeFiles(project,{
    'Boundary.tsx':`
      import {Component} from 'react'
      export default class Boundary extends Component {
        componentDidMount(){ window.initial = this.props.children ?? 'Empty' }
        render(){ return <p>{this.props.children ?? 'Empty'}</p> }
      }
    `,
    'samples.json':JSON.stringify({autoFill:['Boundary.tsx'],presets:{'Boundary.tsx':{default:{children:'Example'}}}}),
  })
  const server = await startCli(t,project,['--samples','samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(server.url)
  await page.getByRole('link',{name:'Boundary.tsx'}).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Example').waitFor()
  assert.equal(await frame.locator('body').evaluate(()=>window.initial),'Example')
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await page.reload()
  await frame.getByText('Empty').waitFor()
})

test('copy CLI keeps standalone fixture flags and quotes dynamic routes and exports', {timeout:30000}, async t => {
  const project = await makeProject(t)
  await writeFiles(project,{'pages/[name here].tsx':component('Title$Small')+component('Other')})
  const server = await startCli(t,project,['--skip-jest-hooks'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText(text){window.copied=text}}}))
  await page.goto(server.url)
  await page.getByRole('link',{name:'Title$Small',exact:true}).click()
  await page.frameLocator('iframe').getByTestId('shown').waitFor()
  await page.locator('.pm-copy-cli').evaluate(button=>button.click())
  assert.equal(await page.evaluate(()=>window.copied),"show-element 'pages/[name here].tsx' --skip-jest-hooks --export 'Title$Small'")
})

test('sidebar export links reuse one live frame across Back, Forward, and the file chooser', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-live-exports-','live-exports',{
    'Options.tsx': `
      export function First(){return <p>First preview</p>}
      export function Second(){return <p>Second preview</p>}`,
  })
  const server = await startCli(t,app,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  await page.getByRole('link',{name:'Options.tsx'}).click()
  const frame = page.frameLocator('iframe')
  await frame.getByRole('link',{name:/First/}).waitFor()
  const files = page.locator('#files')
  const choice = name => files.getByRole('link',{name,exact:true})
  const filter = files.getByRole('textbox')
  const check = async name => {
    await frame.getByText(name+' preview',{exact:true}).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('export'),name)
    assert.equal(await files.locator('[aria-current]').innerText(),name)
  }
  const navigations = []
  page.on('request',req=>{if(req.isNavigationRequest())navigations.push(req.url())})
  await filter.fill('Options')
  await choice('First').click()
  await check('First')
  await filter.fill('Second')
  await page.keyboard.press('Enter')
  await check('Second')
  await page.goBack()
  await check('First')
  assert.equal(await filter.inputValue(),'Second')
  await page.goBack()
  await frame.getByRole('link',{name:/First/}).waitFor()
  assert.equal(new URL(page.url()).searchParams.has('export'),false)
  assert.equal(await filter.inputValue(),'Options')
  await page.goForward()
  await check('First')
  await page.goForward()
  await check('Second')
  assert.deepEqual(navigations,[])
  await page.reload()
  await check('Second')
})

test('opening an in-frame export link in another tab keeps the full shell and leaves the chooser alone', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-choice-tab-','choice-tab',{
    'Pair.tsx':'export function Left(){return <p>Left preview</p>} export function Right(){return <p>Right preview</p>}',
  })
  const {url} = await startCli(t,project,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link',{name:'Pair.tsx'}).click()
  const choice = page.frameLocator('iframe').getByRole('link',{name:'Right',exact:true})
  const target = new URL(await choice.getAttribute('href'))
  assert.equal(target.searchParams.has('show-element-frame'),false)
  assert.equal(target.searchParams.get('export'),'Right')
  const [other] = await Promise.all([
    page.context().waitForEvent('page',{timeout:5000}),
    choice.click({modifiers:['ControlOrMeta']}),
  ])
  try {
    await other.frameLocator('iframe').getByText('Right preview').waitFor({timeout:5000})
    await other.locator('#files a[aria-current]').filter({hasText:'Right'}).waitFor({timeout:5000})
    assert.ok(await choice.isVisible())
    assert.equal(new URL(page.url()).searchParams.has('export'),false)
  } finally {
    await other.close()
  }
})

test('frame and panel selections supersede slow file requests and keep history on the correct file', {timeout:30000}, async t => {
  const project = await makeReactProject(t,'element-selection-','selection',{
    'Choices.tsx': 'export function One(){return <p>First choice</p>} export function Two(){return <p>Second choice</p>}',
    'Slow.tsx': 'export default function Slow(){return <p>Slow preview</p>}',
  })
  const {url} = await startCli(t,project,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('link',{name:'Slow.tsx'}).click()
  const files = page.locator('#files')
  const frame = page.frameLocator('iframe')
  await frame.getByText('Slow preview').waitFor()
  await files.getByRole('link',{name:'Choices.tsx'}).click()
  const choose = frame.getByRole('link',{name:'One',exact:true})
  await choose.waitFor()
  const check = async (name,text) => {
    await frame.getByText(text).waitFor()
    const params = new URL(page.url()).searchParams
    assert.equal(params.get('path'),'Choices.tsx')
    assert.equal(params.get('export'),name)
    assert.equal(await files.locator('[aria-current]').innerText(),name)
    assert.equal(await files.getAttribute('aria-busy'),null)
  }
  async function stall(action, select) {
    const blocked = Promise.withResolvers()
    const release = Promise.withResolvers()
    await page.route('**/*Slow.tsx*',async route => {
      blocked.resolve()
      await release.promise
      await route.continue()
    },{times:1})
    try {
      await action()
      await blocked.promise
      await select()
    } finally {
      release.resolve()
    }
  }
  await stall(()=>page.goBack(),async () => {
    await choose.click()
    await check('One','First choice')
  })
  await stall(()=>files.getByRole('link',{name:'Slow.tsx'}).click(),async () => {
    await page.getByRole('button',{name:'Element controls'}).click()
    await page.getByRole('button',{name:'Component export: One'}).click()
    await page.getByRole('menuitemradio',{name:'Two'}).click()
    await check('Two','Second choice')
  })
  await page.goBack()
  await check('One','First choice')
  await page.goBack()
  await frame.getByText('Slow preview').waitFor()
  await page.goForward()
  await check('One','First choice')
  await page.goForward()
  await check('Two','Second choice')
})

test('file switches preserve the sidebar, isolate frame globals and ignore stale selections', {timeout:30000}, async t => {
  const app = await makeReactProject(t,'element-file-switch-','files',Object.fromEntries(
    ['Alpha','Beta','Gamma'].map(name=>[name+'.tsx',`
      const old = window.lastFile
      window.lastFile = '${name}'
      export default function Demo({label='${name}'}){return <p>{old || 'Fresh'} {label}</p>}
    `])))
  const server = await startCli(t,app,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  await page.getByRole('link',{name:'Alpha.tsx'}).click()
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  const click = name => files.getByRole('link',{name:name+'.tsx'}).click()
  const check = async name => {
    await frame.getByText('Fresh '+name).waitFor()
    assert.equal(await page.title(),name+'.tsx · Element')
    assert.equal(await files.locator('[aria-current]').innerText(),name+'.tsx')
    assert.equal(new URL(page.url()).searchParams.get('path'),name+'.tsx')
    assert.ok(await page.evaluate(()=>window.original===document.querySelector('#files a')))
  }
  await frame.getByText('Fresh Alpha').waitFor()
  await files.locator('[aria-current]').waitFor()
  await page.evaluate(()=>{window.original=document.querySelector('#files a')})
  const slow = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route('**/*Beta.tsx*',async route=>{
    if (route.request().headers().accept==='application/vnd.element.preview+json') {
      slow.resolve()
      await release.promise
    }
    await route.continue()
  },{times:1})
  const gamma = files.getByRole('link', {name:'Gamma.tsx'})
  const before = await gamma.boundingBox()
  await click('Beta')
  await slow.promise
  await files.getByText('Opening Beta.tsx…').waitFor()
  assert.equal(await files.locator('[data-opening]').innerText(), 'Beta.tsx')
  assert.deepEqual(await gamma.boundingBox(), before)
  await click('Gamma')
  await files.locator('[data-opening]').waitFor({state:'detached'})
  await check('Gamma')
  release.resolve()
  await page.goBack()
  await check('Alpha')
  await page.goForward()
  await check('Gamma')
  await click('Beta')
  await check('Beta')
  await page.goBack()
  await check('Gamma')
  assert.equal(await files.getAttribute('aria-busy'),null)
})

test('slash opens the sidebar and accepts search input before its rows arrive', {timeout:30000}, async t => {
  const project = await makeProject(t)
  const server = await startCli(t, project, ['src/components/ui/Badge.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const pending = Promise.withResolvers()
  await page.route(/\?(rows|tree-events)=/, async route => {
    await pending.promise
    await route.continue()
  }, {times:1})
  await page.goto(server.url)
  await page.frameLocator('iframe').getByTestId('shown').waitFor()
  const files = page.locator('#files')
  assert.ok(await files.isHidden())
  await page.keyboard.press('/')
  const filter = files.getByRole('textbox')
  await filter.waitFor()
  await page.keyboard.type('badge')
  await filter.press('Escape')
  assert.equal(await filter.inputValue(), '')
  await page.keyboard.type('ghost')
  pending.resolve()
  await files.getByRole('link', {name:'GhostButton'}).waitFor()
  assert.equal(await filter.inputValue(), 'ghost')
  assert.ok(await filter.evaluate(el => el === document.activeElement))
  assert.deepEqual(await texts(files.locator('.files-rows a')), ['Button.tsx', 'GhostButton'])
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('/')
  await page.keyboard.type('invoice')
  assert.equal(await filter.inputValue(), 'invoice')
  assert.deepEqual(await texts(files.locator('.files-rows a')), ['Invoice.tsx'])
})

test('a failed sidebar fetch preserves the mounted preview and retries the same history entry', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-tree-retry-', 'retry', {
    'Counter.jsx': `import {useState} from 'react'
      export default function Counter(){const [n,set] = useState(0); return <button onClick={()=>set(n+1)}>Count {n}</button>}`,
    'Other.jsx': 'export default function Other(){return <p>Other view</p>}',
  })
  const {url} = await startCli(t, app, ['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link', {name:'Counter.jsx'}).click()
  const frame = page.frameLocator('iframe')
  const files = page.locator('#files')
  const retry = files.getByRole('button', {name:'Retry'})
  await frame.getByText('Count 0').click()
  await page.route('**/*Other.jsx*', route=>route.fulfill({status:503}), {times:1})
  await files.getByRole('link', {name:'Other.jsx'}).click()
  await files.getByText('Could not open Other.jsx').waitFor()
  await frame.getByText('Count 1').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('path'), 'Counter.jsx')
  await page.route('**/*Other.jsx*', route=>route.fulfill({json:{error:'Restarting'}}), {times:1})
  await retry.click()
  await retry.waitFor()
  await frame.getByText('Count 1').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('path'), 'Counter.jsx')
  await retry.click()
  await frame.getByText('Other view').waitFor()
  await page.route('**/*Counter.jsx*', route=>route.abort(), {times:1})
  await page.goBack()
  await retry.waitFor()
  await frame.getByText('Other view').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('path'), 'Other.jsx')
  await retry.click()
  await frame.getByText('Count 0').waitFor()
  await page.goForward()
  await frame.getByText('Other view').waitFor()
  assert.equal(await retry.isVisible(),false)
})

test('a failed iframe document can retry in place and preserve file history and edited props', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-frame-retry-', 'retry', {
    'First.jsx': 'export default function First() { return <p>First preview</p> }',
    'Second.tsx': 'export default function Second({title}:{title:string}) { return <p>{title || "Untitled"}</p> }',
  })
  const {url} = await startCli(t, app, ['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.getByRole('link', {name:'First.jsx'}).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('First preview').waitFor()
  await page.route(/Second\.tsx.*show-element-frame=1/, route =>
    route.fulfill({status:503,contentType:'text/html',body:'Service unavailable'}), {times:1})
  await page.getByRole('link', {name:'Second.tsx'}).click()
  const retry = page.getByRole('button', {name:'Retry preview'})
  await retry.waitFor()
  await page.getByRole('button', {name:'Element controls'}).click()
  await page.getByRole('tab', {name:'Props'}).click()
  await page.getByRole('textbox', {name:'title',exact:true}).fill('Recovered')
  await page.keyboard.press('Escape')
  await retry.click()
  await frame.getByText('Recovered').waitFor()
  assert.equal(await retry.isVisible(),false)
  await page.goBack()
  await frame.getByText('First preview').waitFor()
  await page.goForward()
  await frame.getByText('Recovered').waitFor()
})

test('a stalled frame offers retry and a late response cannot replace the next file', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-frame-stall-', 'stall', {
    'Slow.jsx': 'export default function Slow(){return <p>Slow preview</p>}',
    'Quick.jsx': 'export default function Quick(){return <p>Quick preview</p>}',
  })
  const {url} = await startCli(t,app,['.'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.clock.install()
  await page.goto(url)
  const release = Promise.withResolvers()
  const started = Promise.withResolvers()
  await page.route(/Slow\.jsx.*show-element-frame=1/,async route=>{
    started.resolve()
    await release.promise
    await route.continue()
  },{times:1})
  await page.getByRole('link',{name:'Quick.jsx'}).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Quick preview').waitFor()
  const files = page.locator('#files')
  await files.getByRole('link',{name:'Slow.jsx'}).click()
  await started.promise
  await page.clock.fastForward(8500)
  await page.getByRole('button',{name:'Retry preview'}).waitFor()
  await files.getByRole('link',{name:'Quick.jsx'}).click()
  await frame.getByText('Quick preview').waitFor()
  release.resolve()
  await page.clock.fastForward(8500)
  assert.equal(await page.locator('#preview-load').isVisible(),false)
  await frame.getByText('Quick preview').waitFor()
})

test('filtered tree updates retain unchanged links, refresh aliases and keep one keyboard target', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-filter-live-', 'filter-live', {
    'src/Card.tsx': component('Card') + component('MyButton'),
    'src/Other.tsx': component('Other'),
    'src/Last.tsx': component('Last'),
  })
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  const filter = page.locator('.tree-head input')
  const link = name => page.getByRole('link', { name, exact: true })
  const first = page.locator('.tree a[data-first]')
  const hidden = await link('Last.tsx').elementHandle()
  const match = await link('MyButton').elementHandle()
  await filter.fill('button')
  await match.focus()
  assert.equal(await first.innerText(), 'MyButton')
  await writeFiles(project, { 'src/Card.tsx': component('Card') + component('MyButton') + component('NewButton') })
  await link('NewButton').waitFor()
  assert.ok(await match.evaluate(el => el.isConnected && el === document.activeElement))
  assert.ok(await hidden.evaluate(el => el.isConnected && !!el.closest('[hidden]')))
  await writeFiles(project, { 'src/Other.tsx': component('AnotherButton') })
  await link('Other.tsx').waitFor()
  await writeFiles(project, { 'src/Action.tsx': component('Button') })
  await link('Action.tsx').waitFor()
  assert.equal(await first.innerText(), 'Action.tsx')
  await filter.press('ArrowDown')
  assert.ok(await first.evaluate(el => el === document.activeElement))
  await filter.fill('')
  assert.equal(await first.count(), 0)
  assert.equal(await link('Last.tsx').count(), 1)
})

test('tree edits send one file, recover a missed version and fall back for structural changes', { timeout: 30000 }, async t => {
  const path = "nested dir/Panel & 'Δ'.tsx"
  const project = await makeReactProject(t, 'element-tree-edits-', 'tree-edits', {
    [path]: component('Panel') + component('Old'),
    'Host.tsx': component('Host'),
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.addInitScript(() => {
    window.updates = []
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args)
        this.addEventListener('ready', () => { window.connected = true })
        this.addEventListener('message', event => {
          window.updates.push({ id: event.lastEventId, data: JSON.parse(event.data) })
          if (window.dropNext) {
            window.dropNext = false
            event.stopImmediatePropagation()
          }
        })
      }
    }
  })
  await page.goto(url)
  await page.waitForFunction(() => window.connected)
  const link = name => page.getByRole('link', { name, exact: true })
  const base = await page.locator('.tree').getAttribute('data-version')
  const host = await link('Host.tsx').elementHandle()
  await writeFiles(project, { [path]: component('Panel') + component('New') })
  await link('New').waitFor()
  const first = await page.evaluate(() => window.updates[0])
  assert.equal(first.data.base, base)
  assert.equal(first.data.path, path)
  assert.match(first.data.html, /export=New/)
  assert.doesNotMatch(first.data.html, /Host/)
  assert.equal(await link('Old').count(), 0)
  await writeFiles(project, { 'Added.tsx': component('Added') })
  await link('Added.tsx').waitFor()
  assert.equal(await page.evaluate(() => typeof window.updates.at(-1).data), 'string')

  // Simulate a lost edit to another file. Applying the next edit on top
  // of a stale tree would leave the wrong export in the first file.
  await page.evaluate(() => { window.dropNext = true })
  await writeFiles(project, { 'Added.tsx': component('Added') + component('Missed') })
  await page.waitForFunction(() => !window.dropNext)
  assert.equal(await link('Missed').count(), 0)
  const snapshot = page.waitForResponse(response => new URL(response.url()).searchParams.has('rows'))
  await writeFiles(project, { 'save.tmp': component('Panel') + component('Latest') })
  await rename(join(project, 'save.tmp'), join(project, path))
  assert.equal((await snapshot).status(), 200)
  await link('Latest').waitFor()
  await link('Missed').waitFor()
  assert.equal(await link('New').count(), 0)
  assert.ok(await host.evaluate(el => el.isConnected))
})

test('search restores the scroll anchor, never leaves phantom rows, and reveals a new selection', {timeout:30000}, async t => {
  const project = await makeReactProject(t, 'element-scroll-filter-', 'scroll-filter',
    Object.fromEntries(Array.from({length:80}, (_,i) => ['folder/Item'+i+'.tsx',component('Item'+i)])))
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.setViewportSize({width:910,height:450})
  await page.goto(url)
  const search = page.getByRole('textbox',{name:'Filter components'})
  const clear = page.getByRole('button',{name:'Clear filter'})
  const row = id => page.getByRole('link',{name:'Item'+id+'.tsx',exact:true})
  await page.evaluate(() => window.scrollTo(0,610))
  await search.fill('item73')
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight))
  await clear.click()
  assert.equal(await page.evaluate(() => scrollY),610)
  await row(58).click()
  const holder = page.locator('.files-rows')
  const current = holder.locator('[aria-current]')
  await current.waitFor()
  const before = await current.boundingBox()
  await search.fill('item73')
  assert.ok(await holder.evaluate(el => el.scrollHeight === el.clientHeight))
  await search.press('Escape')
  assert.deepEqual(await current.boundingBox(), before)
  await search.fill('item12')
  await row(12).click()
  await current.filter({hasText:'Item12'}).waitFor()
  await clear.click()
  assert.ok(await search.evaluate(el => document.activeElement === el && !el.value))
  const list = await holder.boundingBox()
  const selected = await current.boundingBox()
  assert.ok(selected.y >= list.y && selected.y + selected.height <= list.y + list.height)
  // A docked pane can become a short, stacked list while a file is open.
  await holder.evaluate(el => { el.scrollTop -= el.clientHeight - 55 })
  await page.setViewportSize({width:390,height:700})
  await page.waitForFunction(() => {
    const list = document.querySelector('.files-rows').getBoundingClientRect()
    const row = document.querySelector('#files [aria-current]').getBoundingClientRect()
    return list.height < 200 && row.top >= list.top && row.bottom <= list.bottom
  })
  await holder.evaluate(el => { el.scrollTop = 1200 })
  await page.setViewportSize({width:390,height:550})
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await holder.evaluate(el => el.scrollTop),1200)
})

test('one moving tree highlight follows pointer changes and clears on keys and scroll', {timeout:30000}, async t => {
  const project = await makeProject(t)
  const {url} = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.goto(url)
  const links = page.locator('.tree a')
  const marker = page.locator('.tree-hover')
  await links.nth(1).hover()
  await marker.waitFor()
  const before = await links.nth(2).boundingBox()
  const distance = await page.locator('.tree').evaluate(tree => {
    const hover = i => tree.querySelectorAll('a')[i].dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'mouse'}))
    hover(2)
    const fill = tree.querySelector('.tree-hover')
    const slide = fill.getAnimations()[0]
    slide.pause()
    slide.currentTime = 38
    const y = fill.getBoundingClientRect().top
    hover(1)
    return Math.abs(fill.getBoundingClientRect().top - y)
  })
  assert.ok(distance < 1)
  assert.deepEqual(await links.nth(2).boundingBox(), before)
  await page.keyboard.press('/')
  await marker.waitFor({state:'detached'})
  await page.emulateMedia({reducedMotion:'reduce'})
  await links.nth(2).hover()
  await links.nth(3).hover()
  assert.equal(await marker.evaluate(el => el.getAnimations().length),0)
  await page.setViewportSize({width:700,height:300})
  await links.nth(2).hover()
  await page.mouse.wheel(0,100)
  await marker.waitFor({state:'detached'})
})

test('large trees start folded, search reaches every branch and the sidebar opens the selected path', {timeout:30000}, async t => {
  const project = await makeReactProject(t, 'element-folded-', 'folded', {
    ...Object.fromEntries(Array.from({length:105}, (_,i) => ['components/Item'+i+'.tsx',component('Item'+i)])),
    'components/actions/Button.tsx':component('Button') + component('Quiet'),
    'components/actions/Alert.tsx':component('Alert') + component('QuietAlert'),
    'pages/About.tsx':component('About'),
    'stores/Data.tsx':component('Data'),
  })
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const filter = page.getByRole('textbox',{name:'Filter components'})
  const folder = name => page.getByRole('button',{name,exact:true})
  const link = name => page.getByRole('link',{name,exact:true})
  const expanded = (name, value) => folder(name).evaluate(el => el.getAttribute('aria-expanded')).then(got => assert.equal(got,String(value)))
  await expanded('components',false)
  assert.equal(await page.locator('.tree a').count(),113)
  assert.equal(await page.locator('.tree a:visible').count(),0)
  await filter.press('ArrowDown')
  assert.ok(await folder('components').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('ArrowRight')
  await expanded('components',true)
  await page.keyboard.press('ArrowRight')
  assert.ok(await folder('actions').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expanded('components',false)
  await page.keyboard.press('ArrowDown')
  assert.ok(await folder('pages').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('ArrowUp')
  assert.ok(await folder('components').evaluate(el=>el===document.activeElement))
  await filter.fill('quiet')
  await link('Button.tsx').focus()
  await page.keyboard.press('ArrowDown')
  assert.ok(await link('Quiet').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('ArrowUp')
  assert.ok(await link('QuietAlert').evaluate(el=>el===document.activeElement))
  // A live edit can hide the focused folder without removing its DOM node.
  await filter.fill('quietalert')
  await folder('actions').focus()
  await writeFiles(project,{'components/actions/Alert.tsx':component('Alert')})
  await page.getByText('No matching components.').waitFor()
  assert.ok(await filter.evaluate(el=>el===document.activeElement))
  await filter.press('Escape')
  await folder('pages').click()
  await page.reload()
  await expanded('pages',true)
  await expanded('components',false)
  await filter.fill('quiet')
  await link('Quiet').waitFor()
  await filter.press('Escape')
  await expanded('components',false)
  await expanded('pages',true)
  await filter.fill('button quiet')
  await filter.press('Enter')
  await page.frameLocator('iframe').getByText('Quiet').waitFor()
  await page.locator('#files a[aria-current]').waitFor()
  for (const name of ['components','actions','pages']) await expanded(name,true)
  await expanded('stores',false)
  await folder('components').click()
  await writeFiles(project,{'Another.tsx':component('Another')})
  await link('Another.tsx').waitFor()
  await expanded('components',false)
  await filter.fill('Data.tsx')
  await link('Data.tsx').click()
  await page.frameLocator('iframe').getByText('Data').waitFor()
  await filter.press('Escape')
  await expanded('components',false)
  await expanded('stores',true)
  await page.goBack()
  await page.frameLocator('iframe').getByText('Quiet').waitFor()
  assert.equal(await filter.inputValue(), 'Data.tsx')
  const locate = page.getByRole('button',{name:'Show current file'})
  await locate.click()
  const quiet = page.locator('#files [aria-current]')
  assert.equal(await quiet.innerText(),'Quiet')
  assert.ok(await quiet.evaluate(el=>el===document.activeElement))
  assert.equal(await filter.inputValue(),'Data.tsx')
  assert.equal(await page.locator('#files [data-first]').innerText(),'Data.tsx')
  await writeFiles(project,{'Data.tsx':component('NewData')})
  await page.locator('#files a[href="?path=Data.tsx&tree=1"]').waitFor()
  assert.ok(await quiet.evaluate(el=>el===document.activeElement))
  await unlink(join(project,'Data.tsx'))
  await page.locator('#files a[href="?path=Data.tsx&tree=1"]').waitFor({state:'detached'})
  await filter.fill('missing')
  await quiet.waitFor({state:'hidden'})
  await locate.click()
  await quiet.waitFor()
  await filter.press('Enter')
  await quiet.waitFor()
  await filter.press('Escape')
  await page.locator('#files a[aria-current]').filter({hasText:'Quiet'}).waitFor()
  await expanded('components',true)
  await expanded('stores',false)
  await expanded('pages',true)
  // Navigating by search must not permanently expand every visited branch.
  await filter.fill('data.tsx')
  await filter.press('Enter')
  await page.frameLocator('iframe').getByText('Data').waitFor()
  await filter.press('Escape')
  await expanded('stores',true)
  await expanded('components',false)
  await expanded('pages',true)
  await page.locator('.files-name').click()
  await page.locator('.tree').waitFor()
  await expanded('pages',true)
  await expanded('stores',false)
  await expanded('components',false)
})

test('folder controls persist direct choices, keep search temporary and leave the preview mounted', {timeout:30000}, async t => {
  const project = await makeProject(t)
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const button = name => page.getByRole('button',{name,exact:true})
  const filter = page.getByRole('textbox',{name:'Filter components'})
  const collapse = button('Collapse all folders')
  const expand = button('Expand all folders')
  const badge = page.getByRole('link',{name:'Badge.tsx',exact:true})
  await collapse.click()
  assert.equal(await page.locator('.tree a:visible').count(),0)
  await page.reload()
  await expand.press('Enter')
  await badge.waitFor()
  await collapse.click()
  await filter.fill('badge')
  assert.ok(await expand.isDisabled())
  await badge.click()
  const preview = await page.frameLocator('iframe').getByTestId('shown').elementHandle()
  await page.locator('#files [aria-current]').waitFor()
  await collapse.click()
  assert.equal(await badge.count(),0)
  await button('Show current file').click()
  assert.ok(await badge.evaluate(el=>el===document.activeElement))
  await collapse.click()
  await filter.fill('badge')
  await filter.press('Enter')
  await filter.press('Escape')
  await badge.waitFor()
  await collapse.click()
  await expand.click()
  assert.equal(await page.locator('.files-rows a:visible').count(),13)
  assert.ok(await preview.evaluate(el => el.isConnected))
  await page.locator('.files-name').click()
  await badge.waitFor()
  assert.equal(await page.locator('.tree a:visible').count(),13)
})

test('blocked and full tab storage keep role choices, applied props and unfinished drafts during navigation', {timeout:30000}, async t => {
  const root = await makeReactProject(t, 'element-tree-storage-', 'storage', {
    'element.config.tsx': 'export default { wrapper: ({children, auth}) => <main><span>{auth.status}</span>{children}</main> }',
    'Login.tsx': 'export default function Login({title="Initial"}){return <p>{title}</p>}',
    'Home.tsx': 'export default function Home(){return <p>Home</p>}',
    'samples.json': JSON.stringify({auth:{'Login.tsx':'signed-out'}}),
  })
  const server = await startCli(t, root, ['.', '--auth','signed-in','--samples','samples.json'])
  for (const mode of ['full','blocked']) {
    const page = await newPage(t)
    page.setDefaultTimeout(4000)
    const frame = page.frameLocator('iframe')
    const controls = page.getByRole('button',{name:'Element controls'})
    const open = name => page.getByRole('link',{name:name+'.tsx',exact:true}).click()
    await page.goto(server.url)
    await open('Login')
    await frame.getByText('unauthenticated').waitFor()
    await page.evaluate(mode => {
      if (mode === 'blocked') Object.defineProperty(window,'sessionStorage',{get(){ throw new DOMException('Blocked','SecurityError') }})
      else {
        const write = Storage.prototype.setItem
        window.restoreWrites = () => { Storage.prototype.setItem = write }
        Storage.prototype.setItem = function(key,value) {
          if (this === sessionStorage) throw new DOMException('Full','QuotaExceededError')
          write.call(this,key,value)
        }
      }
    },mode)
    await controls.click()
    await page.getByRole('button',{name:'Auth: Signed out'}).click()
    await page.getByRole('menuitemradio',{name:'Loading'}).click()
    await frame.getByText('loading').waitFor()
    await page.getByRole('tab',{name:'Props'}).click()
    await page.getByRole('textbox',{name:'title',exact:true}).fill('Edited')
    await frame.getByText('Edited').waitFor()
    await page.getByRole('button',{name:'JSON',exact:true}).click()
    const draft = page.getByRole('textbox',{name:'Props JSON'})
    await draft.fill('{"title":"Unfinished')
    await page.keyboard.press('Escape')
    await open('Home')
    await frame.getByText('authenticated',{exact:true}).waitFor()
    await page.goBack()
    await frame.getByText('Edited').waitFor()
    await frame.getByText('loading').waitFor()
    await controls.click()
    await page.getByRole('tab',{name:'Props'}).click()
    assert.equal(await draft.inputValue(),'{"title":"Unfinished')
    await page.keyboard.press('Escape')
    await page.goForward()
    await frame.getByText('Home').waitFor()
    await frame.getByText('authenticated',{exact:true}).waitFor()
    if (mode === 'full') {
      // Writes work again before leaving the page. Retry the pending edits
      // even though Login is no longer the active file.
      await page.evaluate(() => window.restoreWrites())
      await page.reload()
      await open('Login')
      await frame.getByText('Edited').waitFor()
      await frame.getByText('loading').waitFor()
      await controls.click()
      await page.getByRole('tab',{name:'Props'}).click()
      await page.getByRole('button',{name:'JSON',exact:true}).click()
      assert.equal(await draft.inputValue(),'{"title":"Unfinished')
    }
    await page.close()
  }
})

test('repeat clicks share a pending file request and select only the final export', {timeout:30000}, async t => {
  const root = await makeReactProject(t,'element-repeat-','repeat',{
    'Start.tsx':component('Start'),
    'Views.tsx':component('First') + 'export function Second({title}){return <p>{title}</p>}',
    'examples.json':JSON.stringify({autoFill:['Views.tsx'],presets:{'Views.tsx':{Second:{title:'Selected'}}}}),
  })
  const {url} = await startCli(t,root,['.','--samples','examples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const click = name => page.getByRole('link',{name,exact:true}).click()
  await click('Start.tsx')
  const frame = page.frameLocator('iframe')
  await frame.getByText('Start').waitFor()
  const requests = []
  const frames = []
  page.on('request',request=>{
    const params = new URL(request.url()).searchParams
    if (params.get('path')!=='Views.tsx') return
    if (params.has('show-element-frame')) frames.push(params.get('export'))
    else if (request.headers().accept==='application/vnd.element.preview+json') requests.push(params.get('export'))
  })
  const release = Promise.withResolvers()
  await page.route('**/*Views.tsx*',async route=>{
    await release.promise
    await route.continue()
  },{times:1})
  try {
    await click('First')
    await page.getByText('Opening Views.tsx…').waitFor()
    await click('First')
    await click('Views.tsx')
    await click('Second')
    assert.equal(await page.locator('#files [data-opening]').innerText(),'Second')
  } finally {
    release.resolve()
  }
  await frame.getByText('Selected').waitFor()
  assert.equal(await page.locator('#files [aria-current]').innerText(),'Second')
  assert.equal(new URL(page.url()).searchParams.get('export'),'Second')
  assert.deepEqual(requests,['First'])
  assert.deepEqual(frames,['Second'])
  await page.goBack()
  await frame.getByText('Start').waitFor()
})

test('crossing the compact threshold during a save keeps the open tree consistent until reload', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-threshold-', 'threshold', {
    'components/Items.tsx': Array.from({ length: 98 }, (_, i) => component('Item' + i)).join(''),
    'pages/About.tsx': component('About'),
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.getByRole('link', { name: 'About.tsx' }).waitFor()
  assert.equal(await page.locator('.tree a').count(), 100)
  await writeFiles(project, { 'dialogs/Confirm.tsx': component('Confirm') })
  await page.getByRole('button', { name: 'dialogs', exact: true }).waitFor()
  assert.equal(await page.locator('.tree a:visible').count(), 101)
  await page.reload()
  await page.getByRole('button', { name: 'dialogs', exact: true }).waitFor()
  assert.equal(await page.locator('.tree a:visible').count(), 0)
})

test('idle search indexing yields to typing and skips stale rows after a live edit', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-idle-', 'idle', {
    'components/Items.tsx': Array.from({ length: 120 }, (_, i) => component('Item' + i)).join(''),
    'pages/Original.tsx': component('Original'),
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    window.jobs = []
    window.requestIdleCallback = fn => window.jobs.push(fn)
    window.step = () => window.jobs.shift()({ timeRemaining: () => 0 })
  })
  await page.goto(url)
  const input = page.getByRole('textbox', { name: 'Filter components' })
  await input.waitFor()
  await page.evaluate(() => window.step())
  assert.equal(await page.evaluate(() => window.jobs.length), 1)
  await rename(join(project, 'pages/Original.tsx'), join(project, 'pages/Updated.tsx'))
  await page.locator('.tree a', { hasText: 'Updated.tsx' }).waitFor({ state: 'attached' })
  await page.evaluate(() => {
    // Run stale work first, then one chunk of the new list.
    while (window.jobs.length > 1) window.step()
    window.step()
  })
  await input.fill('Updated')
  await page.getByRole('link', { name: 'Updated.tsx' }).waitFor()
  await page.evaluate(() => window.step())
  assert.equal(await page.evaluate(() => window.jobs.length), 0)
  await input.fill('Item119')
  await page.getByRole('link', { name: 'Item119', exact: true }).waitFor()
  await input.press('Escape')
  assert.equal(await page.locator('.tree a:visible').count(), 0)
})

test('filtered keyboard navigation can revisit folded matches and escape from a row in both trees', { timeout: 30000 }, async t => {
  const project = await makeReactProject(t, 'element-keys-', 'keys', {
    'alpha/MatchOne.tsx': component('MatchOne'),
    'alpha/MatchTwo.tsx': component('MatchTwo'),
    'beta/nested/MatchThree.tsx': component('MatchThree'),
    'beta/Extra.tsx': component('Extra'),
    'Other.tsx': component('Other'),
  })
  const { url } = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const filter = page.getByRole('textbox', { name: 'Filter components' })
  const folder = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name: name + '.tsx', exact: true })
  async function key(key, target) {
    await page.keyboard.press(key)
    assert.ok(await target.evaluate(el => el === document.activeElement), key + ' should focus ' + await target.innerText())
  }
  for (const view of ['root', 'sidebar']) {
    await filter.fill('match')
    await key('ArrowDown', link('MatchOne'))
    await key('ArrowLeft', folder('alpha'))
    await key('ArrowLeft', folder('alpha'))
    await key('ArrowDown', link('MatchThree'))
    await key('ArrowUp', folder('alpha'))
    await key('ArrowRight', folder('alpha'))
    await key('End', link('MatchThree'))
    await key('Home', link('MatchOne'))
    await key('Escape', filter)
    assert.equal(await filter.inputValue(), '')
    await link('Other').waitFor()
    await key('ArrowDown', link('MatchOne'))
    await key('End', link('Other'))
    await key('Home', link('MatchOne'))
    await filter.fill('match')
    await folder('alpha').click()
    await folder('nested').click()
    await folder('beta').click()
    await filter.press('Enter')
    assert.equal(await folder('alpha').getAttribute('aria-expanded'), 'false')
    await key('ArrowDown', folder('alpha'))
    await key('ArrowDown', folder('beta'))
    await key('ArrowRight', folder('beta'))
    await key('ArrowDown', folder('nested'))
    await key('ArrowRight', folder('nested'))
    await key('ArrowDown', link('MatchThree'))
    await key('Escape', filter)
    if (view === 'root') {
      await link('Other').click()
      await page.frameLocator('iframe').getByTestId('shown').waitFor()
    }
  }
  await page.locator('#files [aria-current]').filter({ hasText: 'Other' }).waitFor()
})

test('automatic samples follow type edits with the panel closed and use one stream when it opens', { timeout: 30000 }, async t => {
  const app = await makeReactProject(t, 'element-auto-schema-', 'types', {
    'Item.tsx': `import type { Props } from './model'
      export default function Item({title, count}: Props){return <p>{title ?? '-'} / {count ?? '-'}</p>}`,
    'model.ts': 'export type Props = {title: string, count?: number}',
    'Other.tsx': component('Other'),
    'samples.json': JSON.stringify({ autoFill: ['Item.tsx'], props: { title: 'Initial', count: 4 } }),
  })
  const server = await startCli(t, app, ['.', '--samples', 'samples.json'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    window.streams = []
    const Source = window.EventSource
    window.EventSource = class extends Source {
      constructor(url) {
        super(url)
        if (!this.url.includes('show-element-props')) return
        window.streams.push(this)
        this.versions = []
        this.addEventListener('ready', () => { this.ready = true })
        this.addEventListener('message', event => this.versions.push(event.lastEventId))
      }
    }
  })
  await page.goto(server.url)
  await page.getByRole('link', { name: 'Item.tsx' }).click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Initial / -').waitFor()
  await page.waitForFunction(() => window.streams[0]?.ready)
  assert.deepEqual(await page.evaluate(() => window.streams[0].versions), [])
  await writeFiles(app, { 'save.tmp': 'export type Props = {title: string, count: number}' })
  await rename(join(app, 'save.tmp'), join(app, 'model.ts'))
  await frame.getByText('Initial / 4').waitFor()
  await page.getByRole('button', { name: 'Element controls' }).click()
  await page.getByRole('tab', { name: 'Props' }).click()
  await page.getByRole('textbox', { name: 'title', exact: true }).fill('Edited')
  await frame.getByText('Edited / 4').waitFor()
  assert.equal(await page.evaluate(() => window.streams.length), 1)
  await page.keyboard.press('Escape')
  await writeFiles(app, { 'model.ts': 'export type Props = {title?: string, count?: number}' })
  await frame.getByText('Edited / -').waitFor()
  const versions = await page.evaluate(() => window.streams[0].versions)
  assert.equal(versions.length, 2)
  assert.ok(versions[0] && versions[1] && versions[0] !== versions[1])
  const fallback = page.waitForResponse(response => response.url().includes('show-element-props=snapshot'))
  await page.evaluate(() => window.streams[0].dispatchEvent(new Event('error')))
  const reply = await fallback
  assert.equal(reply.status(), 204)
  assert.equal(new URL(reply.url()).searchParams.get('version'), versions[1])
  await frame.getByText('Edited / -').waitFor()
  await page.getByRole('link', { name: 'Other.tsx' }).click()
  await frame.getByText('Other').waitFor()
  await page.waitForFunction(() => window.streams.every(source => source.readyState === EventSource.CLOSED))
})

test('directory first open supplies typed display data before mount, preserves defaults and remembers Undo', {timeout:30000}, async t => {
  const project = await makeProject(t)
  await writeFiles(project, {
    'Records.ts': 'export type Row = ExternalRecord | { title: string; amount: string; currencyCode: string }',
    'Catalog.tsx': `
      import type { Row } from './Records'
      type Props = {
        rows: Row[]
        product: {name:string; token:string; apiKey:string; isAdmin:boolean; url:string}
        description: string
        label?: string
        title: string
        session: {name:string}
        onClick: () => void
      }
      export default function Catalog({rows,product,description,label,title='Default',session,onClick}:Props) {
        if (!rows || !product) { window.missing = true; return <p>Empty</p> }
        const row = rows[0]
        return <p>{[row.title, row.amount, row.currencyCode, JSON.stringify(product), description, title, String(!!(label || session || onClick))].join(' / ')}</p>
      }
    `,
  })
  const server = await startCli(t, project, [])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(server.url)
  await page.getByRole('link', {name:/Catalog/}).first().click()
  const frame = page.frameLocator('iframe')
  await frame.getByText('Title / 24.00 / USD / {"name":"Sam Rivera"} / Description / Default / false').waitFor()
  assert.equal(await frame.locator('body').evaluate(() => window.missing), undefined)
  await page.getByRole('button',{name:'Element controls'}).click()
  await page.getByRole('tab',{name:'Props'}).click()
  await page.getByRole('button',{name:'Undo samples'}).click()
  await frame.getByText('Empty').waitFor()
  await page.reload()
  await frame.getByText('Empty').waitFor()
})
