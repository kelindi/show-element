import { createRequire } from 'node:module'
import { MessageChannel, Worker } from 'node:worker_threads'

type Output = { css: string; messages: Result['messages'] }
interface Sheet {
  toString(): string
}
interface Result {
  root: Sheet
  opts: { from: string; map?: unknown }
  messages: Array<{ type: string }>
}
type Transform = (root: Sheet, result: Result) => Promise<void>

// Limit offloading to the tested Tailwind 3.4 plugin shape and default options.
// Loading the compiler on the main thread as well would add ~75ms to every launch.
export function backgroundTailwind(config: string) {
  const require = createRequire(config)
  let worker: Worker
  try {
    if (!require('tailwindcss/package.json').version.startsWith('3.4.')) return
    worker = new Worker(new URL('./tailwind-worker.mjs', import.meta.url), { workerData: require.resolve('tailwindcss') })
  } catch {
    return
  }
  let fallback: Transform[] | undefined
  async function inline(root: Sheet, result: Result) {
    const plugins = fallback ??= require('tailwindcss')({}).plugins as Transform[]
    for (const plugin of plugins) await plugin(root, result)
  }
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    void worker.terminate()
  }
  worker.on('error', close)
  worker.once('exit', () => { closed = true })
  worker.unref()

  function compile(css: string, from: string, dependencies: unknown[]) {
    return new Promise<Output | null>((resolve) => {
      const { port1, port2 } = new MessageChannel()
      port1.once('message', resolve)
      port1.once('close', () => resolve(null))
      try {
        worker.postMessage({ css, from, dependencies, port: port2 }, [port2])
      } catch {
        port2.close()
      }
    })
  }

  type Helpers = { result: Result; postcss: { parse(css: string, options: { from: string }): Sheet } }
  const Once = async (root: Sheet, { result, postcss }: Helpers) => {
    const { from, map } = result.opts
    if (closed || map || !from?.endsWith('.css') || from.endsWith('.module.css')) return inline(root, result)
    const css = root.toString()
    // Keep the original AST for sources that rely on node-local paths or positions.
    if (!css.includes('@tailwind') || /@config|(?:url|image-set)\s*\(/i.test(css)) return inline(root, result)
    const output = await compile(css, from, result.messages.filter(m => m.type === 'dependency'))
    if (!output) return inline(root, result)
    result.root = postcss.parse(output.css, { from })
    result.messages.push(...output.messages)
  }
  return { transform: { postcssPlugin: 'show-element:tailwind', Once }, close }
}
