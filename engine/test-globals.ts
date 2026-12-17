import type { Plugin } from 'vite'
import { cleanId, resolveFromProject, toPosix } from './project'

// Jest's entry throws at import time, even for a component that never
// calls a test helper from the same module. Ignore lifecycle registration only when requested.
// Only intercept the installed entry. Keep application aliases intact.
export function jestGlobalsPlugin(root: string): Plugin | false {
  let entry: string
  try {
    entry = toPosix(resolveFromProject(root, '@jest/globals'))
  } catch {
    return false
  }
  return {
    name: 'show-element:jest-globals',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['@jest/globals'] } }),
    load(id) {
      if (!id.startsWith(entry) || cleanId(id) !== entry) return
      return `
        let warned = false
        function skipHook() {
          if (!warned) console.warn('Element is skipping Jest lifecycle hooks in this preview.')
          warned = true
        }
        export { skipHook as beforeAll, skipHook as beforeEach, skipHook as afterAll, skipHook as afterEach }
      `
    },
  }
}
