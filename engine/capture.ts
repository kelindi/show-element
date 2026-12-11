// Pictures of each option on a running compare page, for chat apps that can't show the live page. Drives the
// person's installed Chrome (or Edge, Brave, Chromium) headless over the DevTools protocol on a pipe, so
// Element needs no browser of its own.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

/** Pixels per CSS pixel in the pictures; a view shows them at 1/scale of their size. */
export const pictureScale = 2

function browserPaths(): string[] {
  if (process.platform === 'darwin') {
    const apps = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']
    return ['/Applications', join(homedir(), 'Applications')].flatMap((dir) => apps.map((app) => join(dir, app + '.app/Contents/MacOS', app)))
  }
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[]
    const exes = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'Chromium/Application/chrome.exe']
    return roots.flatMap((root) => exes.map((exe) => join(root, exe)))
  }
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']
  return (process.env.PATH ?? '').split(':').flatMap((dir) => names.map((name) => join(dir, name)))
}

/** SHOW_ELEMENT_BROWSER, or the first Chromium-based browser installed. */
export function findBrowser(): string | null {
  const chosen = process.env.SHOW_ELEMENT_BROWSER
  if (chosen) return existsSync(chosen) ? chosen : null
  return browserPaths().find((path) => existsSync(path)) ?? null
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void }

/** A headless browser and its DevTools connection; messages on the pipe end with a NUL byte. */
class Browser {
  private next = 1
  private pending = new Map<number, Pending>()
  private events = new Set<(message: any) => void>()
  // The pieces of a message whose ending NUL hasn't arrived yet: a picture comes in many chunks.
  private partial: string[] = []
  readonly closed: Promise<void>

  constructor(private child: ChildProcess, private profile: string) {
    const input = child.stdio[4] as Readable
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      if (!chunk.includes('\0')) return this.partial.push(chunk)
      const parts = (this.partial.join('') + chunk).split('\0')
      this.partial = [parts.pop()!]
      for (const part of parts) this.receive(JSON.parse(part))
    })
    this.closed = new Promise((resolve) => child.once('exit', () => resolve()))
    this.closed.then(() => {
      for (const { reject } of this.pending.values()) reject(new Error('The browser closed.'))
      this.pending.clear()
      rm(this.profile, { recursive: true, force: true }).catch(() => {})
    })
  }

  private receive(message: any) {
    const waiting = message.id !== undefined && this.pending.get(message.id)
    if (!waiting) return this.events.forEach((listener) => listener(message))
    this.pending.delete(message.id)
    if (message.error) waiting.reject(new Error(message.error.message))
    else waiting.resolve(message.result)
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      ;(this.child.stdio[3] as Writable).write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }

  /** Resolves with the first event named `method` on the session. */
  waitFor(method: string, sessionId: string, timeout: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.events.delete(listener), reject(new Error('Timed out waiting for ' + method + '.'))), timeout)
      const listener = (message: any) => {
        if (message.method !== method || message.sessionId !== sessionId) return
        clearTimeout(timer)
        this.events.delete(listener)
        resolve(message.params)
      }
      this.events.add(listener)
    })
  }

  close() {
    this.child.kill()
  }
}

async function launch(): Promise<Browser> {
  const path = findBrowser()
  if (!path) throw new Error('Element takes the pictures with Chrome, Edge, Brave or Chromium, and found none. Install one, or set SHOW_ELEMENT_BROWSER to its executable.')
  const profile = await mkdtemp(join(tmpdir(), 'show-element-browser-'))
  const child = spawn(path, [
    '--headless', '--remote-debugging-pipe', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--mute-audio', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  return new Browser(child, profile)
}

let shared: Promise<Browser> | null = null
const browser = () => {
  const launched: Promise<Browser> = shared ??= launch().then((browser) => {
    browser.closed.then(() => shared === launched && (shared = null))
    return browser
  }, (error) => ((shared = null), Promise.reject(error)))
  return launched
}

export async function closeBrowser() {
  clearTimeout(idle)
  const open = shared
  shared = null
  await open?.then((browser) => (browser.close(), browser.closed), () => {})
}

/** The browser stays open between pictures, and closes after a minute without any. */
let idle: NodeJS.Timeout | undefined
let capturing = 0
const idleAfter = 60000
const closeWhenIdle = () => {
  clearTimeout(idle)
  if (!capturing) idle = setTimeout(closeBrowser, idleAfter).unref()
}

/** Starts the browser ahead of the pictures, so they don't wait for it. */
export function warmBrowser() {
  browser().then(closeWhenIdle, () => {})
}

/** How long the compare page gets to open and render its options. */
const renderTimeout = 20000

/**
 * Runs in the compare page (as source, so the build can't wrap it in helpers the page lacks): waits until every
 * option has rendered, then returns, for each, the part of the page to photograph: the option's own content
 * plus a margin, inside its frame, so a small component isn't lost in white space.
 */
const measure = `async (ids, timeout) => {
  const frameOf = (id) => document.querySelector('.cmp-board[data-id="' + CSS.escape(id) + '"] iframe')
  const ready = () => ids.every((id) => {
    try { return frameOf(id)?.contentDocument?.getElementById('root')?.childElementCount > 0 } catch { return false }
  })
  // An option that renders nothing never gets content; after the timeout it is photographed as its empty frame.
  const until = Date.now() + timeout
  while (!ready() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100))
  await new Promise((resolve) => setTimeout(resolve, 600))
  const clip = (id) => {
    const frame = frameOf(id)
    if (!frame) return null
    const box = frame.getBoundingClientRect()
    const whole = { x: box.x, y: box.y, width: box.width, height: box.height }
    const root = frame.contentDocument?.getElementById('root')
    if (!root) return whole
    const view = frame.contentWindow
    // The visible ink: leaf elements, svgs and anything with a fill, border or shadow, not the wrappers around them.
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const el of root.querySelectorAll('*')) {
      const svg = el.tagName.toLowerCase() === 'svg'
      if (!svg && el.closest('svg')) continue
      const style = view.getComputedStyle(el)
      const painted = !el.children.length || svg || style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.borderStyle !== 'none' || style.boxShadow !== 'none'
      const rect = el.getBoundingClientRect()
      if (!painted || !rect.width || !rect.height) continue
      left = Math.min(left, rect.left); top = Math.min(top, rect.top); right = Math.max(right, rect.right); bottom = Math.max(bottom, rect.bottom)
    }
    if (left === Infinity) return whole
    // The canvas scales its frames, so a frame's pixels map to the page's by its rendered width.
    const k = box.width / view.innerWidth
    const pad = 32 * k
    const x = Math.max(box.x, box.x + left * k - pad), y = Math.max(box.y, box.y + top * k - pad)
    const width = Math.min(box.right, box.x + right * k + pad) - x, height = Math.min(box.bottom, box.y + bottom * k + pad) - y
    return width > 0 && height > 0 ? { x, y, width, height } : whole
  }
  // Every frame on the canvas is scaled by the same zoom.
  const first = frameOf(ids[0])
  const zoom = first ? first.getBoundingClientRect().width / first.contentWindow.innerWidth : 1
  return { zoom, clips: Object.fromEntries(ids.map((id) => [id, clip(id)])) }
}`

/** A PNG of each option on the compare page at `previewUrl` in the given theme, base64 encoded, by variant id. */
export async function captureOptions(previewUrl: string, ids: string[], theme: 'light' | 'dark'): Promise<Record<string, string>> {
  clearTimeout(idle)
  capturing++
  try {
    return await capture(await browser(), previewUrl, ids, theme)
  } finally {
    capturing--
    closeWhenIdle()
  }
}

async function capture(cdp: Browser, previewUrl: string, ids: string[], theme: 'light' | 'dark'): Promise<Record<string, string>> {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const send = (method: string, params?: object) => cdp.send(method, params, sessionId)
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: pictureScale, mobile: false })
    // In the chat's theme; the compare page and its options follow the system's by default.
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    await send('Page.enable')
    const loaded = cdp.waitFor('Page.loadEventFired', sessionId, renderTimeout)
    const { errorText } = await send('Page.navigate', { url: previewUrl })
    if (errorText) throw new Error('Could not open the compare page: ' + errorText)
    await loaded
    const evaluated = await send('Runtime.evaluate', {
      expression: `(${measure})(${JSON.stringify(ids)}, ${renderTimeout})`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (evaluated.exceptionDetails) throw new Error(evaluated.exceptionDetails.exception?.description?.split('\n')[0] ?? 'Could not measure the options.')
    const { zoom, clips }: { zoom: number; clips: Record<string, object | null> } = evaluated.result.value
    // The canvas shrinks the options to fit them side by side; render the pictures denser by as much, so each
    // comes out at its real size (times pictureScale) rather than as a small copy of the overview.
    if (zoom > 0 && zoom < 1) {
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: Math.min(pictureScale / zoom, 8), mobile: false })
    }
    const pictures: Record<string, string> = {}
    // One at a time: a page renders its screenshots in turn anyway.
    for (const id of ids) {
      if (clips[id]) pictures[id] = (await send('Page.captureScreenshot', { format: 'png', clip: { ...clips[id], scale: 1 } })).data
    }
    return pictures
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
  }
}
