import test from 'node:test'
import assert from 'node:assert/strict'
import { symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserPages, freePort, linkDeps, makeTempDir, startAttached, startCli, writeFiles } from './helpers.mjs'

const newPage = browserPages()

for (const pure of [true, false]) {
  test('linked package named imports and updates with sideEffects=' + !pure, { timeout: 45000 }, async t => {
    const root = await makeTempDir(t, 'element-linked-')
    const app = join(root, 'apps/web')
    await writeFiles(root, {
      'pnpm-workspace.yaml': 'packages: ["apps/*", "packages/*"]',
      'packages/shared/package.json': JSON.stringify({ name: 'shared', type: 'module', main: 'index.ts', sideEffects: !pure }),
      'packages/shared/index.ts': "export * from './first'; export * from './unused'; export { helper as alias } from './alias'",
      'packages/shared/first.ts': 'export const value = "before"',
      'packages/shared/unused.ts': 'export const unrelated = 5',
      'packages/shared/alias.ts': 'export const helper = new URL(import.meta.url).search || "alias"',
    })
    await linkDeps(app)
    await symlink(join(root, 'packages/shared'), join(app, 'node_modules/shared'), 'junction')
    await writeFiles(app, {
      'package.json': '{"name":"web","dependencies":{"react":"*","react-dom":"*","shared":"workspace:*"}}',
      'Card.tsx': `import { value, alias } from 'shared'
        export default function Card() { return <div>{value} {alias}</div> }`,
    })
    const server = await startCli(t, app, ['Card.tsx', '--port', String(await freePort())])
    const page = await newPage(t)
    const paths = []
    page.on('request', r => paths.push(new URL(r.url()).pathname))
    await page.goto(server.url)
    const frame = page.frameLocator('iframe[title="Component preview"]')
    await frame.getByText('before alias').waitFor()
    assert.equal(paths.some(path => path.endsWith('/unused.ts')), !pure)
    const cached = page.waitForResponse(r => {
      const url = new URL(r.url())
      return url.pathname.endsWith('/first.ts') && url.searchParams.has('element-rev')
    }, { timeout: 5000 })
    await page.goto(server.url)
    const initial = await cached
    assert.match(initial.headers()['cache-control'], /private.*immutable/)
    await frame.getByText('before alias').waitFor()
    await writeFile(join(root, 'packages/shared/first.ts'), 'export const value = "after"')
    await frame.getByText('after alias').waitFor()
    const outdated = await fetch(initial.url())
    assert.doesNotMatch(outdated.headers.get('cache-control') ?? '', /immutable/)
    assert.match(await outdated.text(), /after/)
    await page.goto(server.url)
    await frame.getByText('after alias').waitFor()
    await writeFile(join(app, 'Card.tsx'), `import * as shared from 'shared'
      export default function Card() { return <div>Namespace {shared.unrelated}</div> }`)
    await frame.getByText('Namespace 5').waitFor()
    const attached = await startAttached(t, app, ['Card.tsx', '--server', server.url])
    await page.goto(attached.url)
    await frame.getByText('Namespace 5').waitFor()
    const imports = await frame.locator('script[type="importmap"]').textContent({ timeout: 5000 })
    assert.match(imports, /unused\.ts\?element-rev=/)
    assert.doesNotMatch(imports, /alias\.ts\?element-rev=/)
    await writeFile(join(root, 'packages/shared/unused.ts'), 'export const unrelated = 7')
    await frame.getByText('Namespace 7').waitFor({ timeout: 5000 })
  })
}

test('warm previews cache local dependencies while preserving Fast Refresh and module identity', { timeout: 30000 }, async t => {
  const project = await makeTempDir(t, 'element-local-cache-')
  await linkDeps(project)
  const counter = label => `import { useState } from 'react'
    import { identity } from './identity'
    export default function Counter() {
      const [count, setCount] = useState(0)
      return <button onClick={()=>setCount(n=>n+1)}>{identity} ${label} {count}</button>
    }`
  await writeFiles(project, {
    'package.json': '{"name":"local","dependencies":{"react":"*","react-dom":"*"}}',
    'Card.tsx': `import Counter from './Counter'
      export default function Card() { return <Counter/> }`,
    'Counter.tsx': counter('Before'),
    'identity.ts': 'export const identity = new URL(import.meta.url).search || "Local"',
  })
  const server = await startCli(t, project, ['Card.tsx', '--port', String(await freePort())])
  const page = await newPage(t)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  const button = name => frame.getByRole('button', { name, exact: true })
  await page.goto(server.url)
  await button('Local Before 0').waitFor()
  const nextCounter = () => page.waitForResponse(r => {
    const url = new URL(r.url())
    return url.pathname === '/Counter.tsx' && url.searchParams.has('element-rev')
  }, { timeout: 5000 })
  const first = nextCounter()
  await page.goto(server.url)
  const before = await first
  assert.match(before.headers()['cache-control'], /private.*immutable/)
  await button('Local Before 0').click()
  await button('Local Before 1').waitFor()
  await writeFile(join(project, 'Counter.tsx'), counter('After'))
  await button('Local After 1').waitFor({ timeout: 5000 })
  const stale = await fetch(before.url())
  assert.doesNotMatch(stale.headers.get('cache-control') ?? '', /immutable/)
  assert.match(await stale.text(), /After/)
  const updates = []
  page.on('response', r => {
    if (new URL(r.url()).pathname === '/Counter.tsx') updates.push(r.url())
  })
  await page.goto(server.url)
  await button('Local After 0').waitFor({ timeout: 4000 })
  // After a save Vite can use a timestamp until the parent is transformed again.
  assert.ok(updates.length)
  assert.ok(!updates.includes(before.url()))
})

test('warm entry and wrapper preloads share the renderer URL and still refresh after edits', {timeout:30000}, async t => {
  const project = await makeTempDir(t, 'element-entry-cache-')
  await linkDeps(project)
  const card = label => `import {useState} from 'react'
    export default function Card() {
      const [count, setCount] = useState(0)
      return <button onClick={() => setCount(n => n + 1)}>${label} {count}</button>
    }`
  await writeFiles(project, {
    'package.json':'{"name":"entries","dependencies":{"react":"*","react-dom":"*"}}',
    'element.config.tsx':'export default {wrapper: ({children}) => <main>{children}</main>}',
    'Card.tsx':card('Before'),
    'Other.tsx':'export default function Other() { return <p>Other</p> }',
    'Identity.tsx':'export default function Identity() { return <p>{new URL(import.meta.url).search || "Original"}</p> }',
  })
  const {url} = await startCli(t,project,[])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  await page.goto(url)
  const open = name => page.getByRole('link',{name:new RegExp(name)}).first().click()
  const main = page.frameLocator('iframe').getByRole('main')
  await open('Card')
  await main.getByText('Before 0').waitFor()
  await open('Other')
  await main.getByText('Other').waitFor()
  async function revisit() {
    await open('Card')
    await main.getByRole('button').waitFor()
    return main.evaluate(el => el.ownerDocument.defaultView.performance.getEntriesByType('resource')
      .filter(r => ['/Card.tsx','/element.config.tsx'].includes(new URL(r.name).pathname))
      .map(r => ({url:r.name,bytes:r.transferSize})))
  }
  const warm = await revisit()
  assert.deepEqual(warm.map(r => new URL(r.url).pathname).sort(),['/Card.tsx','/element.config.tsx'])
  for (const item of warm) assert.ok(new URL(item.url).searchParams.has('element-rev'))
  await open('Other')
  await main.getByText('Other').waitFor()
  const cached = await revisit()
  assert.deepEqual(cached.map(r => r.url).sort(),warm.map(r => r.url).sort())
  assert.ok(cached.every(r => r.bytes === 0))
  await main.getByText('Before 0').click()
  await main.getByText('Before 1').waitFor()
  await writeFile(join(project,'Card.tsx'),card('After'))
  await main.getByText('After 1').waitFor()
  await open('Identity')
  await main.getByText('Original').waitFor()
  await open('Card')
  await main.getByText('After 0').waitFor()
  await open('Identity')
  await main.getByText('Original').waitFor()
})

test('entry hints change only when the matching import map can be installed', async () => {
  const { tsImport } = await import('tsx/esm/api')
  const { moduleHint, withWorkspaceImports } = await tsImport('../engine/module-cache.ts', import.meta.url)
  const url = '/Books&More.tsx'
  const entry = {url, importedModules:new Set(), transformResult:{code:'export default 1',etag:'v3'}}
  const moduleGraph = {urlToModuleMap:new Map([[url,entry]])}
  const apply = html => withWorkspaceImports({environments:{client:{moduleGraph}}},html,[url])
  const hint = moduleHint(url)
  const original = '<head>' + hint + '</head>'
  const html = apply(original)
  assert.ok(html.includes(moduleHint(url + '?element-rev=v3')))
  const {imports} = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1])
  assert.equal(imports[url],url + '?element-rev=v3')
  for (const page of [
    hint,
    '<head><script type="importmap">{}</script>' + hint + '</head>',
    '<head>' + moduleHint(url + '?t=123') + '</head>',
  ]) assert.equal(apply(page),page)
})

test('invalidated parents and large dependency lists retain cached siblings', async () => {
  const { tsImport } = await import('tsx/esm/api')
  const { withWorkspaceImports } = await tsImport('../engine/module-cache.ts', import.meta.url)
  const node = (url, children = []) => ({
    url, importedModules: new Set(children),
    transformResult: { code: 'export default 1', etag: 'v1' },
  })
  const edited = node('/editing.ts', [node('/unchanged.ts')])
  edited.transformResult = null
  const many = Array.from({ length: 1600 }, (_, n) => node('/icon' + n + '.ts'))
  const entry = node('/entry.ts', [edited, node('/icons.ts', many), node('/sibling.ts')])
  const moduleGraph = { urlToModuleMap: new Map([[entry.url, entry]]) }
  const html = withWorkspaceImports({ environments: { client: { moduleGraph } } }, '<head></head>', [entry.url])
  const { imports } = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1])
  assert.equal(imports['/editing.ts'], undefined)
  assert.equal(imports['/entry.ts'], undefined)
  assert.equal(imports['/unchanged.ts'], '/unchanged.ts?element-rev=v1')
  assert.equal(imports['/sibling.ts'], '/sibling.ts?element-rev=v1')
  assert.ok(Object.keys(imports).length <= 1500)
})

test('linked selections share resolution, recheck edits and retry failed lookups', async t => {
  const { parseAst } = await import('vite')
  const { tsImport } = await import('tsx/esm/api')
  const { workspaceBarrels } = await tsImport('../engine/barrels.ts', import.meta.url)
  const root = await makeTempDir(t, 'element-barrel-resolve-')
  const code = "export * from './a'; export * from './b'"
  await writeFiles(root, {
    'package.json': '{"dependencies":{"shared":"workspace:*"}}',
    'shared/package.json': '{"name":"shared","sideEffects":false}',
    'shared/index.ts': code,
    'shared/a.ts': 'export const first = 1',
    'shared/b.ts': 'export const second = 2',
  })
  const plugin = workspaceBarrels(root)
  const entry = join(root, 'shared/index.ts')
  const leaf = join(root, 'shared/a.ts')
  let lookups = 0
  let fail = false
  const watched = []
  plugin.configureServer({ watcher: { add: file => watched.push(file) } })
  const context = {
    parse: parseAst,
    addWatchFile() { assert.fail("should use shared server watcher") },
    async resolve(path) {
      if (path === 'shared') return { id: entry }
      lookups++
      if (path === './a' && fail) throw Error('temporary failure')
      return { id: join(root, 'shared', path + '.ts') }
    },
  }
  await plugin.transform.call(context, "import {first} from 'shared'", join(root, 'App.ts'))
  const select = async name => (await plugin.transform.call(context, code, entry + '?element-names=' + name)).code.trim()
  assert.deepEqual(await Promise.all(['first', 'second', 'first'].map(select)),
    ["export * from './a';", "export * from './b'", "export * from './a';"])
  await Promise.all(Array.from({ length: 100 }, (_, i) => select('other' + i)))
  assert.equal(lookups, 2)
  assert.deepEqual(watched.sort(), [leaf, join(root, 'shared/b.ts')])
  await writeFile(leaf, 'export const third = 3')
  plugin.watchChange(leaf, { event: 'update' })
  const moduleFor = name => ({ id: entry + '?element-names=' + name, importedModules: new Set() })
  const matching = moduleFor('third')
  const unrelated = moduleFor('second')
  const existing = moduleFor('third,second')
  existing.importedModules.add({ file: leaf })
  const moduleGraph = { getModulesByFile: () => new Set([matching, unrelated, existing]) }
  const update = await plugin.hotUpdate.call({ environment: { name: 'client', moduleGraph } },
    { file: leaf, type: 'update', modules: [], read: () => 'export const third = 3' })
  assert.deepEqual(update, [matching])
  assert.equal(await select('third'), "export * from './a';")
  assert.equal(await select('first'), 'export {}')
  assert.equal(lookups, 2)
  plugin.watchChange(leaf, { event: 'delete' })
  fail = true
  await assert.rejects(select('third'), /temporary failure/)
  fail = false
  assert.equal(await select('third'), "export * from './a';")
  assert.equal(lookups, 5)
  const moved = join(root, 'shared/a/index.ts')
  await writeFiles(root, { 'shared/a/index.ts': 'export const fourth = 4' })
  plugin.watchChange(moved, { event: 'create' })
  const resolve = context.resolve
  context.resolve = path => path === './a' ? Promise.resolve({ id: moved }) : resolve(path)
  assert.equal(await select('fourth'), "export * from './a';")
  assert.equal(await select('third'), 'export {}')
})

test('a newly added workspace export reaches a previously missing named import', { timeout: 30000 }, async t => {
  const root = await makeTempDir(t, 'element-linked-export-')
  const app = join(root, 'apps/web')
  await writeFiles(root, {
    'pnpm-workspace.yaml': 'packages: ["apps/*", "packages/*"]',
    'packages/shared/package.json': '{"name":"shared","main":"index.ts","sideEffects":false}',
    'packages/shared/index.ts': "export * from './values'; export * from './more'",
    'packages/shared/values.ts': 'export const value = "Working"',
    'packages/shared/more.ts': "export * from './nested'",
    'packages/shared/nested.ts': 'export const unrelated = true',
  })
  await linkDeps(app)
  await symlink(join(root, 'packages/shared'), join(app, 'node_modules/shared'), 'junction')
  await writeFiles(app, {
    'package.json': '{"name":"web","dependencies":{"react":"*","react-dom":"*","shared":"workspace:*"}}',
    'Card.tsx': `import { value, extra } from 'shared'
      export default function Card() { return <div>{value} {extra}</div> }`,
  })
  const server = await startCli(t, app, ['Card.tsx', '--port', String(await freePort())])
  const page = await newPage(t)
  page.setDefaultTimeout(7000)
  const requested = []
  page.on('request', r => requested.push(new URL(r.url()).pathname))
  await page.goto(server.url)
  const frame = page.frameLocator('iframe[title="Component preview"]')
  await frame.getByRole('alert').waitFor()
  assert.ok(!requested.some(path => /\/(more|nested)\.ts$/.test(path)))
  await writeFile(join(root, 'packages/shared/nested.ts'), 'export const extra = "again"')
  await frame.getByText('Working again').waitFor()
  await writeFile(join(root, 'packages/shared/nested.ts'), 'export const extra = "updated"')
  await frame.getByText('Working updated').waitFor()
})

test('frame loading waits only for the current optimization batch and never stalls on a failed build', async () => {
  const { tsImport } = await import('tsx/esm/api')
  const { pendingOptimization } = await tsImport('../engine/module-cache.ts',import.meta.url)
  const discovered = {}
  const server = { environments:{ client:{ depsOptimizer:{ metadata:{ discovered } } } } }
  assert.equal(pendingOptimization(server),undefined)
  const { promise, resolve } = Promise.withResolvers()
  discovered.one = { processing:promise }
  discovered.two = { processing:promise }
  let settled = false
  const pending = pendingOptimization(server).then(() => { settled = true })
  await new Promise(done => setImmediate(done))
  assert.equal(settled,false)
  discovered.later = { processing:new Promise(() => {}) }
  resolve()
  await pending
  assert.equal(settled,true)
  delete discovered.later
  discovered.failed = { processing:Promise.reject(Error('optimizer failed')) }
  await pendingOptimization(server)
})

for (const pure of [true, false]) {
  test('linked preview bindings preserve dynamic app imports and sideEffects=' + !pure, {timeout:30000}, async t => {
    const root = await makeTempDir(t,'element-binding-')
    const app = join(root,'apps/web')
    await writeFiles(root,{
      'pnpm-workspace.yaml':'packages: ["apps/*", "packages/*"]',
      'packages/shared/package.json':JSON.stringify({ name:'shared', type:'module', main:'index.ts', sideEffects:!pure }),
      'packages/shared/index.ts':"export {default} from './shell'; export * from './side'; export * from './extra'",
      'packages/shared/shell.tsx':"export default function Shell({children}) {return <article>{children}</article>}",
      'packages/shared/side.tsx':"export function Side(){return <div>Companion</div>}",
      'packages/shared/extra.ts':"export const extra = 'Full package'",
    })
    await linkDeps(app)
    await symlink(join(root,'packages/shared'),join(app,'node_modules/shared'),'junction')
    await writeFiles(app,{
      'package.json':'{"name":"app","dependencies":{"react":"*","react-dom":"*","shared":"workspace:*"}}',
      'Card.tsx':`import {useState} from 'react'
        export default function Card(){
          const [text,setText]=useState('Expand')
          return <button onClick={async()=>setText((await import('shared')).extra)}>{text}</button>
        }`,
    })
    const server = await startCli(t,app,['Card.tsx',
      '--providers','component:Shell=npm:shared#default','--providers','component:Side=npm:shared#Side',
      '--props',JSON.stringify({$showElementWrap:[{component:'Shell'}],$showElementSiblings:[{component:'Side'}]})])
    const page = await newPage(t)
    page.setDefaultTimeout(6000)
    const requests = []
    page.on('request', r=>requests.push(new URL(r.url())))
    const frame = page.frameLocator('iframe')
    await page.goto(server.url)
    await frame.locator('article').getByText('Companion').waitFor()
    assert.equal(requests.some(url=>url.pathname.endsWith('/extra.ts')), !pure)
    if (pure) {
      await page.goto(server.url)
      await frame.locator('article').getByText('Companion').waitFor()
      assert.ok(requests.some(url=>url.pathname.endsWith('/side.tsx') && url.searchParams.has('element-rev')))
    }
    await frame.getByRole('button',{name:'Expand'}).click()
    await frame.getByText('Full package').waitFor()
    assert.ok(requests.some(url=>url.pathname.endsWith('/extra.ts')))
  })
}

test('warm named re-exports share their leaf and follow edits to the package entry', { timeout: 30000 }, async t => {
  const root = await makeTempDir(t, 'element-linked-forward-')
  const app = join(root, 'apps/web')
  await writeFiles(root, {
    'pnpm-workspace.yaml': 'packages: ["apps/*", "packages/*"]',
    'packages/shared/package.json': '{"name":"shared","main":"index.ts","sideEffects":false}',
    'packages/shared/index.ts': "export * from './one'; export * from './other'",
    'packages/shared/one.ts': 'export const value = "One"; export default 99',
    'packages/shared/other.ts': 'export const extra = true',
    'packages/shared/two.ts': 'export const value = "Two"',
  })
  await linkDeps(app)
  await symlink(join(root, 'packages/shared'), join(app, 'node_modules/shared'), 'junction')
  await writeFiles(app, {
    'package.json': '{"name":"web","dependencies":{"react":"*","react-dom":"*","shared":"workspace:*"}}',
    'Card.tsx': `import { value } from 'shared'
      export default function Card() { return <div>{value}</div> }`,
  })
  const server = await startCli(t, app, ['Card.tsx'])
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const frame = page.frameLocator('iframe')
  await page.goto(server.url)
  await frame.getByText('One').waitFor()
  const requests = []
  page.on('request', r => requests.push(new URL(r.url())))
  await page.reload()
  await frame.getByText('One').waitFor()
  assert.ok(requests.some(url => url.pathname.endsWith('/one.ts') && url.searchParams.has('element-rev')))
  assert.ok(!requests.some(url => url.searchParams.has('element-names')))
  await writeFile(join(root, 'packages/shared/one.ts'), 'export const value = "Edited"')
  await frame.getByText('Edited').waitFor()
  await writeFile(join(root, 'packages/shared/index.ts'), "export * from './two'")
  await frame.getByText('Two').waitFor()
  await page.reload()
  await frame.getByText('Two').waitFor()
})

test('forwarding excludes default, namespace, aliased, invalidated and side-effecting exports', async () => {
  const { tsImport } = await import('tsx/esm/api')
  const { withWorkspaceImports } = await tsImport('../engine/module-cache.ts', import.meta.url)
  const node = (url, code, deps = []) => ({
    url, transformResult: { code, etag: 'v2' }, importedModules: new Set(deps),
  })
  const leaf = node('/leaf.ts', 'export const a = 1; export default 2')
  const pending = node('/pending.ts', '')
  pending.transformResult = null
  const star = 'export * from "/leaf.ts";'
  const pick = (name, code = star, dep = leaf) => node('/index.ts?element-names=' + name, code, [dep])
  const provider = pick('Provider')
  const keep = [
    provider, pick('default,a'), pick('b', 'export { a as b } from "/leaf.ts";'),
    pick('c', star + ' initialize()'), pick('d', 'export * from "/pending.ts";', pending),
    pick('e', 'export * from "/leaf.ts?t=123";'), node('/index.ts', star, [leaf]),
  ]
  const select = pick('a')
  const entry = node('/Card.tsx', '', [select, ...keep])
  const graph = {
    urlToModuleMap: new Map([[entry.url, entry]]),
    idToModuleMap: new Map([['\0virtual:show-element-renderer', node('/renderer', '', [provider])]]),
  }
  const html = withWorkspaceImports({ environments: { client: { moduleGraph: graph } } }, '<head></head>', [entry.url])
  const { imports } = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1])
  assert.equal(imports[select.url], '/leaf.ts?element-rev=v2')
  for (const item of keep) assert.ok(imports[item.url].startsWith(item.url), item.url)
})
