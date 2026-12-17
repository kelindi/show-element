// Tailwind v3's scanner and rule generator occupy the JS thread for seconds on large projects.
// Keep its normal per-process tracking context alive for subsequent template changes.
import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

const require = createRequire(workerData)
const postcss = require('postcss')
const tailwind = require(workerData)({})
let first = process.env.ELEMENT_TAILWIND_CACHE === '1'

parentPort.on('message', async ({ port, css, from, dependencies }) => {
  try {
    let cache
    if (first) {
      first = false
      const { startupCache } = await import('./tailwind-cache.mjs')
      cache = startupCache(css, from, dependencies, workerData)
      if (cache.hit) return port.postMessage(cache.hit)
    }
    // Like Vite, tell Tailwind which imported stylesheets invalidate its context.
    const seed = (_, result) => { result.messages.push(...dependencies) }
    const result = await postcss([seed, tailwind]).process(css, { from, map: false })
    const messages = result.messages.slice(dependencies.length)
    // Leave warnings and their original source positions to the main PostCSS pipeline.
    if (messages.every(({ type }) => type === 'dependency' || type === 'dir-dependency')) {
      const output = { css: result.css, messages }
      cache?.save(output, Object.keys(require.cache))
      port.postMessage(output)
    }
  } catch {
    // Closing without a result retries inline for the original project diagnostic.
  } finally {
    port.close()
  }
})
