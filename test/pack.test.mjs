// Installs the packed tarball into a fresh npm project and runs the installed `show-element`, so files missing
// from `files` or runtime imports of devDependencies fail here rather than for the first user.
// Needs the network (npm install) and takes a while, so it only runs with ELEMENT_PACK_TEST=1.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, constants, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { browserPages, freePort, makeTempDir, packageRoot, startCli, writeFiles } from './helpers.mjs'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const newPage = browserPages()

/** npm with the given args in cwd; npm is a .cmd shim on Windows, so it needs a shell there. */
function npm(cwd, args) {
  return run('npm', args, { cwd, shell: windows, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' } })
}

test('the packed package installs with npm and previews a component', {
  skip: !process.env.ELEMENT_PACK_TEST && 'set ELEMENT_PACK_TEST=1 to run (needs the network)',
  timeout: 300000,
}, async (t) => {
  const packed = await makeTempDir(t, 'element-pack-')
  const { stdout } = await npm(packageRoot, ['pack', '--json', '--ignore-scripts', '--pack-destination', packed])
  const tarball = join(packed, JSON.parse(stdout)[0].filename)

  const project = await makeTempDir(t, 'element-pack-project-')
  await writeFiles(project, {
    'package.json': JSON.stringify({ name: 'pack-smoke', private: true, type: 'module' }),
    'src/Greeting.tsx': `
      import { useState } from 'react'
      export default function Greeting({ name = 'world' }: { name?: string }) {
        const [count, setCount] = useState(0)
        return <button data-testid="greeting" onClick={() => setCount(count + 1)}>Hello {name} {count}</button>
      }
    `,
  })
  await npm(project, ['install', '--no-package-lock', tarball, 'react', 'react-dom'])

  const installed = join(project, 'node_modules/show-element')
  const { version } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')).version, version)
  assert.match(await readFile(join(installed, 'bin/show-element.mjs'), 'utf8'), /^#!\/usr\/bin\/env node\n/)
  if (!windows) {
    await access(join(installed, 'bin/show-element.mjs'), constants.X_OK)
    assert.ok((await stat(join(project, 'node_modules/.bin/show-element'))).isFile())
  }

  const bin = join(project, 'node_modules/.bin', windows ? 'show-element.cmd' : 'show-element')
  const { url } = await startCli(t, project, ['src/Greeting.tsx', '--port', String(await freePort()), '--props', '{"name":"pack"}'], { bin, timeout: 60000 })
  const page = await newPage(t)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.goto(url)
  const button = page.frameLocator('iframe[title="Component preview"]').getByTestId('greeting')
  await button.getByText('Hello pack 0').waitFor()
  await button.click()
  await button.getByText('Hello pack 1').waitFor()
  assert.deepEqual(errors, [])
})
