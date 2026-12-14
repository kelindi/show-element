import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { symlink } from 'node:fs/promises'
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
  assert.equal(await page.getByRole('link', { name: 'GhostButton' }).getAttribute('href'), '?path=src%2Fcomponents%2Fui%2FButton.tsx&export=GhostButton')
  assert.equal(await page.getByRole('link', { name: 'Dialog', exact: true }).getAttribute('href'), '?path=src%2Fcomponents%2Fui%2FDialog.tsx&export=default')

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
  await page.getByRole('button', { name: 'Element controls', exact: true }).click()
  await page.getByRole('button', { name: 'Components', exact: true }).click()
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
