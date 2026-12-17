// Developer diagnostic for a running standalone Element directory server.
// One fresh page per export, a shared browser cache, no clicks in the preview.
import { chromium } from 'playwright'
import { identity, readAudit } from './audit-results.mjs'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

function installProbe() {
  if (parent !== window) {
    // Count actual frame documents. A replaceState or hash change also
    // sends a Playwright navigation event but does not replace the page.
    if (parent === top && new URLSearchParams(location.search).has('show-element-frame') &&
        location.origin === new URL(document.referrer || 'about:blank').origin) {
      parent.elementFrames = (parent.elementFrames ?? 0) + 1
      // A timer or rejected promise can fail outside React's error boundary
      // after the preview already reported a successful commit. Restrict
      // the diagnostic to this frame document and the rendered revision.
      const record = event => {
        const revision = document.documentElement?.dataset.showElementRendered
        if (revision === undefined || !event.isTrusted) return
        setTimeout(() => {
          if (event.defaultPrevented || window.elementRuntimeError?.revision === revision) return
          const reason = event.type === 'error' ? event.message : event.reason
          const message = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : ''
          window.elementRuntimeError = {
            revision, title: event.type === 'error' ? 'Uncaught exception' : 'Unhandled promise rejection',
            message: message.slice(0, 1000),
          }
        }, 0)
      }
      addEventListener('error', record)
      addEventListener('unhandledrejection', record)
    }
    return
  }
  const reports = []
  window.elementReports = reports
  addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== document.querySelector('iframe')?.contentWindow) return
    if (event.data?.type === 'show-element:ready') reports.length = 0
    if (event.data?.type === 'show-element:error') {
      reports.push({ ms: Math.round(performance.now()), revision: event.data.revision,
        error: event.data.error, providers: event.data.providers })
    }
  })
}

function inspect() {
  const frame = document.querySelector('iframe')
  const doc = frame?.contentDocument
  const reports = window.elementReports
  if (!doc?.body || !reports.length) return null
  const { error, providers, revision } = reports.at(-1)
  // The iframe's WindowProxy survives navigation. A report can still
  // describe the old document while Vite is replacing its contents.
  if (doc.documentElement.dataset.showElementRendered !== String(revision)) return null
  const timing = { ms: reports[0].ms, reloads: Math.max(0, (window.elementFrames ?? 1) - 1), retried: frame.hasAttribute('data-element-retried'), providers }
  if (error) return { ...timing, status: 'error', error }
  const runtime = doc.defaultView.elementRuntimeError
  if (runtime?.revision === String(revision)) {
    return { ...timing, status: 'error', error: { title: runtime.title, message: runtime.message } }
  }
  // Count portals and thin separators, but ignore the stage itself and
  // accessibility-only descriptions. An empty commit can be intentional.
  const output = [...doc.body.querySelectorAll('*:not(#root,script,style,link,template)')].some(el => {
    if (el.closest('[hidden],[id^="DndDescribedBy"]')) return false
    const { width, height } = el.getBoundingClientRect()
    return width >= 1 && height >= 1 && Math.max(width, height) > 2 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  })
  const root = doc.getElementById('root')
  // display:contents wrappers have no box of their own. Check the
  // actual text range instead of counting an empty or invisible wrapper.
  function visibleText(parent) {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) {
        const range = doc.createRange()
        range.selectNodeContents(child)
        const rect = range.getBoundingClientRect()
        if (rect.width >= 1 && rect.height > 2) return true
      } else if (child.nodeType === Node.ELEMENT_NODE && !child.hidden) {
        const style = doc.defaultView.getComputedStyle(child)
        if (style.display === 'contents' && style.visibility === 'visible' && visibleText(child)) return true
      }
    }
    return false
  }
  const text = !output && root?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && visibleText(root)
  if (output || text) return { ...timing, status: 'output' }
  const hint = document.querySelector('.preview-empty strong')?.textContent
  return { ...timing, status: 'empty', message: hint }
}

// A nonzero layout box can still paint nothing. Inspect only the preview
// viewport, keeping the screenshot in memory and out of the JSON report.
async function uniformFrame(page) {
  const clip = await page.locator('iframe').first().boundingBox()
  if (!clip || clip.width < 1 || clip.height < 1) throw Error('Preview has no viewport')
  const image = await page.screenshot({ clip, timeout: 5000 })
  return page.evaluate(async data => {
    const bytes = Uint8Array.fromBase64(data)
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const { width, height } = bitmap
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer)
    for (let i = 1; i < pixels.length; i++) if (pixels[i] !== pixels[0]) return false
    return true
  }, image.toString('base64'))
}

async function probe(context, url, pixels, expectText) {
  const page = await context.newPage()
  // A lazy child may still be importing when the parent commits.
  // Wait for scripts to settle without waiting on streams, polling or media.
  const scripts = new Set()
  let lastScript = 0
  page.on('request', request => {
    // Chromium can discard outstanding module preloads on a frame retry
    // without sending requestfailed. Only retire the previous document's
    // requests in that frame, before the replacement starts its scripts.
    if (request.isNavigationRequest() && request.resourceType() === 'document') {
      for (const script of scripts) {
        if (script.frame() === request.frame()) scripts.delete(script)
      }
    }
    if (request.resourceType() === 'script') scripts.add(request)
  })
  function finished(request) {
    if (scripts.delete(request)) lastScript = Date.now()
  }
  page.on('requestfinished', finished)
  page.on('requestfailed', finished)
  const watchdog = setTimeout(() => page.close().catch(() => {}), 30000)
  try {
    await page.addInitScript(installProbe)
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.locator('#files a[aria-current]').first().waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.elementReports.length)
    // Hide shell controls and shadows without changing layout or injecting
    // styles into the component's document.
    if (pixels) await page.addStyleTag({ content: `
      body > :not(#viewport-shell), #viewport-frame > :not(#viewport-content),
      #viewport-content > :not(iframe) { opacity: 0 !important }
    ` })
    let result
    let uniformSince
    let pending = 'No render report matched the current frame'
    for (let i = 0; i < 24; i++) {
      // Module evaluation and Suspense can continue after the response
      // finishes. Give the preview time to replace its loading fallback.
      await page.waitForTimeout(i === 0 ? 750 : 250)
      if (scripts.size || Date.now() - lastScript < 150) {
        pending = scripts.size ? `Still waiting for ${scripts.size} script requests` : 'Scripts still loading near the deadline'
        result = null
        uniformSince = undefined
        continue
      }
      pending = 'No render report matched the current frame'
      result = await page.evaluate(inspect)
      if (pixels && result?.status === 'output') {
        pending = 'Waiting for a second viewport capture'
        if (uniformSince && Date.now() - uniformSince < 500) {
          result = null
          continue
        }
        const uniform = await uniformFrame(page)
        result = await page.evaluate(inspect)
        if (uniform && result?.status === 'output') {
          if (uniformSince) return { ...result, status: expectText ? 'unconfirmed' : 'empty', message: 'Single-color viewport on two captures' }
          uniformSince = Date.now()
          result = null
          continue
        }
      }
      uniformSince = undefined
      // Routers can paint their own fallback or 404 without a React error.
      // Keep polling through loading screens without logging the app's text.
      if (expectText && result?.status === 'output') {
        const found = await page.evaluate(text => {
          const body = document.querySelector('iframe')?.contentDocument?.body
          return body?.innerText.replace(/\s+/g, ' ').includes(text)
        }, expectText)
        if (!found) {
          pending = 'Expected preview text did not appear'
          result = null
          continue
        }
      }
      if (result && result.status !== 'empty') break
    }
    if (expectText && result?.status === 'empty') return { ...result, status: 'unconfirmed', message: 'Expected preview text did not appear' }
    return result ?? { status: 'unconfirmed', message: pending }
  } catch (error) {
    return { status: 'unconfirmed', message: error.message.split('\n')[0] }
  } finally {
    clearTimeout(watchdog)
    await page.close()
  }
}

// The server can restart on another port. Use the live tree for every URL,
// and keep a missing or renamed export visible in the results.
async function retryTargets(path, filter) {
  const targets = new Map()
  for (const row of await readAudit(path)) {
    if (!row.file.includes(filter)) continue
    const key = identity(row.file, row.export)
    if (row.status === 'output') targets.delete(key)
    else targets.set(key, { file: row.file, export: row.export })
  }
  return targets
}

export async function audit(origin, { workers = 3, filter = '', recheck, emit, pixels = false, expectText } = {}) {
  if (expectText !== undefined) {
    expectText = expectText.replace(/\s+/g, ' ').trim()
    if (!expectText) throw Error('Supply non-empty expected text')
  }
  const root = new URL(origin)
  if (root.protocol !== 'http:' || root.hostname !== '127.0.0.1' || !root.port || root.username || root.password) {
    throw Error('Supply the Element directory URL, e.g. http://127.0.0.1:5202/')
  }
  if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw Error('Use 1 to 8 workers')
  const index = new URL('/__show_element__/?rows', root)
  const response = await fetch(index, { redirect: 'error' })
  if (!response.ok || !response.headers.has('x-element-tree')) throw Error('Start Element on a directory')
  const files = new Map()
  for (const [, href] of (await response.text()).matchAll(/<a href="(\?path=[^"]+)"/g)) {
    const url = new URL(href.replaceAll('&amp;', '&'), index)
    const file = url.searchParams.get('path')
    if (!file.includes(filter)) continue
    if (!files.has(file)) files.set(file, [])
    files.get(file).push(url)
  }
  // The first link for a multi-export file opens its default selection.
  const targets = recheck ? await retryTargets(recheck, filter) : null
  const queue = [...files.values()].flatMap(urls => urls.length > 1 ? urls.slice(1) : urls)
    .filter(url => !targets || targets.delete(identity(url.searchParams.get('path'), url.searchParams.get('export'))))
  const results = []
  function report(row) {
    results.push(row)
    emit?.(row)
  }
  if (targets) {
    for (const target of targets.values()) {
      report({ ...target, status: 'unconfirmed', message: 'File or export missing from current tree' })
    }
    if (!queue.length) return results
  }
  if (!queue.length) throw Error('No matching components')
  const browser = await chromium.launch({ args: [
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>;' + root.host,
  ] })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1500, height: 900 } })
    const tasks = queue.values()
    async function worker() {
      for (const url of tasks) {
        const result = { file: url.searchParams.get('path'), export: url.searchParams.get('export'),
          url: url.href, ...await probe(context, url.href, pixels, expectText) }
        report(result)
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, worker))
    return results
  } finally {
    await browser.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'expect-text': { type: 'string' }, pixels: { type: 'boolean' }, filter: { type: 'string' }, recheck: { type: 'string' }, workers: { type: 'string', default: '3' },
  } })
  const rows = await audit(positionals[0], {
    expectText: values['expect-text'], pixels: values.pixels, filter: values.filter, recheck: values.recheck, workers: Number(values.workers), emit: row => console.log(JSON.stringify(row)),
  })
  const times = rows.map(r => r.ms).filter(Number.isFinite).sort((a, b) => a - b)
  const percentile = p => times[Math.ceil(times.length * p) - 1]
  console.error({ entries: rows.length, output: 0, empty: 0, error: 0, unconfirmed: 0,
    ...Object.fromEntries(Object.entries(Object.groupBy(rows, row => row.status)).map(([key, list]) => [key, list.length])),
    reloads: rows.reduce((sum, row) => sum + (row.reloads ?? 0), 0),
    retried: rows.filter(r => r.retried).length, medianMs: percentile(.5), p95Ms: percentile(.95) })
  if (rows.some(row => ['error', 'unconfirmed'].includes(row.status))) process.exitCode = 1
}
