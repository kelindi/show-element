// Shared harness for the test files: temp fixtures, starting the Element CLI, and a per-file browser.
import { after } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer as httpServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer as viteServer } from 'vite'

export const packageRoot = fileURLToPath(new URL('../', import.meta.url))
export const cli = join(packageRoot, 'bin/show-element.mjs')

// Node runs after hooks in registration order. Close pages and stop servers before removing
// their projects, otherwise Vite can recreate its cache while the directory is being removed.
const cleanups = new WeakMap()
function onCleanup(t, dispose) {
  let stack = cleanups.get(t)
  if (!stack) {
    stack = []
    cleanups.set(t, stack)
    t.after(async () => {
      const errors = []
      for (const close of stack.reverse()) {
        try { await close() } catch (error) { errors.push(error) }
      }
      if (errors.length) throw new AggregateError(errors, 'Fixture cleanup failed')
    })
  }
  stack.push(dispose)
}

/** A fresh directory (symlinks resolved) that is removed when the test ends. */
export async function makeTempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  onCleanup(t, () => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

/** Writes `{ 'relative/path': content }` under root, creating directories as needed. */
export async function writeFiles(root, files) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

/**
 * A plain React project (no Vite, no Next), so Element uses its standalone server: a temp directory with
 * Element's react and react-dom linked in, a package.json named `name`, and `files`.
 */
export async function makeReactProject(t, prefix, name, files) {
  const project = await makeTempDir(t, prefix)
  await linkDeps(project)
  await writeFiles(project, {
    'package.json': JSON.stringify({ name, private: true, type: 'module', dependencies: { react: '*', 'react-dom': '*' } }),
    ...files,
  })
  return project
}

/** Symlinks Element's own copies of the given packages into the project's node_modules. */
export async function linkDeps(project, deps = ['react', 'react-dom']) {
  for (const dep of deps) {
    const link = join(project, 'node_modules', dep)
    await mkdir(dirname(link), { recursive: true })
    await symlink(join(packageRoot, 'node_modules', dep), link)
  }
}

/** A port the OS just reported as free on 127.0.0.1. */
export async function freePort() {
  const server = httpServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** Sends `body` as JSON to the session API (PATCH unless `method` says otherwise). */
export function sendJson(url, body, method = 'PATCH') {
  return fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

/** Runs the CLI to completion. */
export function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 30000, ...options })
  return { code: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** Starts a Vite dev server for the project's vite.config.mjs, closed when the test ends. */
export async function startVite(t, project, options = {}) {
  const app = await viteServer({ configFile: join(project, 'vite.config.mjs'), ...options })
  await app.listen()
  onCleanup(t, () => app.close())
  return { app, origin: new URL(app.resolvedUrls.local[0]).origin }
}

const ELEMENT_URL = /Element\s+(http:\/\/\S+)\n/
const ELEMENT_URL_AND_API = /Element\s+(http:\/\/\S+)\nAPI\s+(http:\/\/\S+)\n/

/**
 * Stand-ins for the platform's browser openers, first on PATH: they record the URL instead of opening a
 * browser. Pass the result to `startCli` as `opener`; `opened()` is the recorded URL, or null after `wait` ms.
 */
export async function fakeOpener(t) {
  const bin = await makeTempDir(t, 'element-open-bin-')
  const file = join(bin, 'opened.txt')
  for (const name of ['open', 'xdg-open']) {
    await writeFile(join(bin, name), '#!/bin/sh\nprintf "%s" "$1" > ' + JSON.stringify(file) + '\n')
    await chmod(join(bin, name), 0o755)
  }
  return {
    env: { ...process.env, PATH: bin + ':' + process.env.PATH },
    async opened(wait = 5000) {
      for (let waited = 0; waited < wait && !existsSync(file); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
      return existsSync(file) ? readFile(file, 'utf8') : null
    },
  }
}

/**
 * Runs the CLI (or the executable `bin`, such as an installed copy) and resolves once `stream` (stdout by default) matches `pattern` (or the Element URL, plus
 * the API URL with `withApi`). The first two capture groups become `url` and `api`. The process is stopped when the
 * test ends; rejects if it exits or times out first.
 *
 * Directories and comparisons open a browser by default. A test must never open a real one, so every run
 * gets --no-open unless it brings a `fakeOpener`.
 */
export async function startCli(t, cwd, args, { pattern, withApi = false, timeout = 20000, env, stream = 'stdout', opener, bin } = {}) {
  pattern ??= withApi ? ELEMENT_URL_AND_API : ELEMENT_URL
  if (opener) env = { ...env, ...opener.env }
  else if (!args.includes('--no-open')) args = [...args, '--no-open']
  const options = { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }
  // An installed bin is a .cmd shim on Windows, so it needs a shell there.
  const child = bin ? spawn(bin, args, { ...options, shell: process.platform === 'win32' }) : spawn(process.execPath, [cli, ...args], options)
  const exited = once(child, 'exit')
  const stop = async (signal = 'SIGTERM') => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    await exited
  }
  onCleanup(t, () => stop())
  let output = ''
  let stdout = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  const match = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out starting Element: ' + output)), timeout)
    child[stream === 'stdout' ? 'stderr' : 'stdout'].on('data', (chunk) => {
      output += chunk
    })
    child[stream].on('data', (chunk) => {
      output += chunk
      const match = output.match(pattern)
      if (match) {
        clearTimeout(timer)
        resolve(match)
      }
    })
    exited.then(() => {
      clearTimeout(timer)
      reject(new Error('Element exited: ' + output))
    })
  })
  return { url: match[1], api: match[2], output: () => output, stdout: () => stdout, exited, stop }
}

/** Starts the CLI against a running Vite server; it prints the preview page and session API URLs. */
export const startAttached = (t, cwd, args) => startCli(t, cwd, args, { pattern: /Preview\s+(http:\/\/\S+)\s+API\s+(http:\/\/\S+)\n/ })

/** Chromium from Playwright, or installed Chrome (ELEMENT_CHROME_CHANNEL overrides). */
export async function launchBrowser() {
  const channel = process.env.ELEMENT_CHROME_CHANNEL
  if (channel) return chromium.launch({ channel })
  // Playwright can have only its headless shell installed. executablePath() points
  // at the full browser even then, so let Playwright resolve its own binary first.
  try {
    return await chromium.launch()
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    return chromium.launch({ channel: 'chrome' })
  }
}

/**
 * One browser per test file, launched on first use and closed after the file's tests.
 * Returns `newPage(t)`, which opens a page in a fresh context that closes when the test ends.
 */
export function browserPages() {
  let launched
  after(() => launched?.then((browser) => browser.close(), () => {}))
  return async function newPage(t) {
    launched ??= launchBrowser()
    const context = await (await launched).newContext()
    onCleanup(t, () => context.close())
    return context.newPage()
  }
}
