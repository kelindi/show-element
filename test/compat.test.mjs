import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { browserPages, freePort, makeTempDir, packageRoot, runCli, startCli, writeFiles } from './helpers.mjs'

const bundledReact = await realpath(join(packageRoot, 'node_modules/react'))
const newPage = browserPages()

const counter = `
  import { useState, version } from 'react'
  export default function Counter() {
    const [count, setCount] = useState(0)
    return <button data-testid="counter" onClick={() => setCount(count + 1)}>{count} react@{version}</button>
  }
`

/** Renders the Counter, clicks it once (a hook call fails with two Reacts) and returns its text. */
async function clickCounter(t, url) {
  const page = await newPage(t)
  const errors = []
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + response.url())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.goto(url)
  const button = page.frameLocator('iframe[title="Component preview"]').getByTestId('counter')
  await button.click()
  await button.getByText(/^1 react@/).waitFor()
  assert.deepEqual(errors, [])
  return button.textContent()
}

/** Where Element's own Vite cache pre-bundled a dependency from, as an absolute path. */
async function optimizedSource(project, id) {
  const metadataFile = join(project, 'node_modules/.vite/show-element/deps/_metadata.json')
  const metadata = JSON.parse(await readFile(metadataFile, 'utf8'))
  assert.ok(metadata.optimized[id], id + ' was pre-bundled')
  return resolve(dirname(metadataFile), metadata.optimized[id].src)
}

test('standalone preview renders with the project’s own React copy', { timeout: 90000 }, async (t) => {
  const project = await makeTempDir(t, 'element-own-react-')
  // Real copies, not symlinks: Vite resolves symlinks, so a link would point back at Element's copy.
  const reactDom = await realpath(join(packageRoot, 'node_modules/react-dom'))
  const scheduler = await realpath(join(reactDom, '../scheduler'))
  for (const [dep, from] of [['react', bundledReact], ['react-dom', reactDom], ['scheduler', scheduler]]) {
    await cp(from, join(project, 'node_modules', dep), { recursive: true })
  }
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'own-react', private: true, dependencies: { react: '*', 'react-dom': '*' } }),
    'src/Counter.jsx': counter,
    'other/index.html': '<script type="module">import "other-page"</script>',
    'node_modules/other-page/package.json': '{"name":"other-page","main":"index.js"}',
    'node_modules/other-page/index.js': 'module.exports = 1',
  })
  const { url, output } = await startCli(t, project, ['src/Counter.jsx'], { timeout: 30000 })
  assert.match(await clickCounter(t, url), /^1 react@\d+\.\d+/)
  for (const id of ['react', 'react-dom/client']) {
    const source = await optimizedSource(project, id)
    assert.ok(!relative(join(project, 'node_modules'), source).startsWith('..'), id + ' comes from the project: ' + source)
  }
  const metadata = JSON.parse(await readFile(join(project, 'node_modules/.vite/show-element/deps/_metadata.json'), 'utf8'))
  assert.equal(metadata.optimized['other-page'], undefined, 'unrelated HTML is excluded from dependency scanning')
  assert.doesNotMatch(output(), /Failed to resolve dependency/)
})

test('standalone preview falls back to Element’s React when the project has none', { timeout: 90000 }, async (t) => {
  const project = await makeTempDir(t, 'element-no-react-')
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'no-react', private: true }),
    'src/Counter.jsx': counter,
  })
  const { url, output } = await startCli(t, project, ['src/Counter.jsx'], { timeout: 30000 })
  const { version } = JSON.parse(await readFile(join(bundledReact, 'package.json'), 'utf8'))
  assert.equal(await clickCounter(t, url), '1 react@' + version)
  assert.equal(await optimizedSource(project, 'react'), join(bundledReact, 'index.js'))
  // Pre-bundled up front, so the first load does not trigger a dependency reload.
  assert.doesNotMatch(output(), /Failed to resolve dependency|optimized dependencies changed/)
})

test('a second preview on an explicit port keeps its own dependency cache', async t => {
  const project = await makeTempDir(t, 'element-concurrent-')
  await writeFiles(project, { 'package.json': '{"name":"concurrent"}', 'Counter.jsx': counter })
  const first = await startCli(t, project, ['Counter.jsx'])
  const port = await freePort()
  const second = await startCli(t, project, ['Counter.jsx', '--port', String(port)])
  await Promise.all([clickCounter(t, first.url), clickCounter(t, second.url)])
  const cache = join(project, 'node_modules/.vite/show-element')
  for (const dir of [cache, join(cache, 'port-' + port)]) {
    assert.ok(JSON.parse(await readFile(join(dir, 'deps/_metadata.json'), 'utf8')).optimized.react)
  }
})

test('rejects React versions older than 18 with a clear message', async (t) => {
  const project = await makeTempDir(t, 'element-react-17-')
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'old-react', private: true, dependencies: { react: '17.0.2' } }),
    'node_modules/react/package.json': JSON.stringify({ name: 'react', version: '17.0.2', main: 'index.js' }),
    'node_modules/react/index.js': 'module.exports = {}',
    'src/Old.jsx': 'export default function Old() { return null }',
  })
  const result = runCli(['src/Old.jsx'], { cwd: project })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Element needs React 18 or newer; this project has react@17\.0\.2/)
})

test('standalone server runs from the project root wherever Element is launched', { timeout: 90000 }, async (t) => {
  const workspace = await makeTempDir(t, 'element-cwd-')
  const project = join(workspace, 'apps/site')
  // Like Tailwind v3 `content` globs, this PostCSS plugin reads process.cwd().
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'site', private: true }),
    'postcss.config.cjs': `module.exports = { plugins: [{
      postcssPlugin: 'record-cwd',
      Once(root, { Rule, Declaration }) {
        root.append(new Rule({ selector: ':root', nodes: [new Declaration({ prop: '--cwd', value: JSON.stringify(process.cwd()) })] }))
      },
    }] }`,
    'src/index.css': 'body { margin: 0 }',
    'src/Counter.jsx': counter,
  })
  await mkdir(join(workspace, 'elsewhere'))
  // A relative path from a different working directory still resolves against where Element was launched.
  const { url } = await startCli(t, join(workspace, 'elsewhere'), ['../apps/site/src/Counter.jsx'], { timeout: 30000 })
  const css = await (await fetch(new URL('/src/index.css?direct', url))).text()
  assert.ok(css.includes('--cwd: ' + JSON.stringify(project)), css)
})

test('the npm package contains only what the CLI needs at runtime', () => {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packageRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  assert.equal(result.status, 0, result.stderr)
  const files = JSON.parse(result.stdout)[0].files.map((file) => file.path)
  assert.ok(files.includes('bin/usage.txt'))
  for (const required of ['package.json', 'README.md', 'LICENSE', 'bin/show-element.mjs', 'server.ts', 'engine/render.js', 'engine/react-deps.js', 'engine/vite/attach.ts', 'engine/shell.ts', 'ui/shell/index.html', 'ui/shell/main.ts', 'ui/shell/styles/index.css', 'skills/compare-variants/SKILL.md', 'skills/preview-component/SKILL.md']) {
    assert.ok(files.includes(required), required + ' is packed')
  }
  const unexpected = files.filter((file) => !/^(?:package\.json|README\.md|LICENSE(?:\.\w+)?|bin\/|server\.ts$|engine\/|ui\/|skills\/)/.test(file))
  assert.deepEqual(unexpected, [])
  assert.ok(!files.some((file) => /(?:^|\/)(?:examples|test|node_modules|\.pnpm-store|element-preview-[^/]*)\//.test(file)))
})
