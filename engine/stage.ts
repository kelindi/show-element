export type Layout = 'centered' | 'padded' | 'full'

export interface Stage {
  theme: 'system' | 'light' | 'dark'
  background: string | null
  grid: number
  layout: Layout
}

/** A file's starting stage, and the layout that suits it (what Reset stage returns to). */
export interface FileStage {
  stage: Stage
  defaultLayout: Layout
}

const defaultStage: Stage = { theme: 'system', background: null, grid: 0, layout: 'centered' }

const pageNames = /(?:^|\/)(?:page|layout|template|not-found|_app)\.[jt]sx?$/
const pageDirs = /(?:^|\/)(?:pages|routes|views|screens)\//
const routeFactory = /\bcreate(?:Lazy)?(?:File|Root)Route(?:WithContext)?\b/

/** Pages fill the frame as they would in the app; components are centered. `path` is relative to the project. */
export function defaultLayout(path: string, source: string): Layout {
  const posix = path.split('\\').join('/')
  return pageNames.test(posix) || pageDirs.test(posix) || routeFactory.test(source) ? 'full' : 'centered'
}

/** `unset` names how to ask for the app's own background: null in the API, auto on the command line. */
export function parseStage(input: unknown, unset = 'null for the app default'): Partial<Stage> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('stage must be an object.')
  const patch: Partial<Stage> = {}
  for (const [key, value] of Object.entries(input)) {
    switch (key) {
      case 'theme':
        if (value !== 'system' && value !== 'light' && value !== 'dark') throw new Error('theme must be system, light, or dark.')
        patch.theme = value
        break
      case 'grid':
        if (!Number.isInteger(value) || value < 0 || value > 256) throw new Error('grid must be a whole number from 0 (off) to 256 pixels.')
        patch.grid = value
        break
      case 'layout':
        if (value !== 'centered' && value !== 'padded' && value !== 'full') throw new Error('layout must be centered, padded, or full.')
        patch.layout = value
        break
      case 'background':
        if (value === null) {
          patch.background = null
        } else {
          if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) throw new Error('background must be a hex color or ' + unset + '.')
          const hex = value.toLowerCase()
          patch.background = hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex
        }
        break
      default:
        throw new Error('Unknown stage setting: ' + key)
    }
  }
  return patch
}

export function stageFromFlags({theme, background, grid, layout}: {theme?: string; background?: string; grid?: string; layout?: string}): Stage {
  const input: Record<string, unknown> = {}
  if (theme !== undefined) input.theme = theme
  if (layout !== undefined) input.layout = layout
  if (background !== undefined) input.background = background === 'auto' ? null : background
  if (grid !== undefined) input.grid = grid === 'off' ? 0 : /^\d+$/.test(grid) ? Number(grid) : NaN
  try {
    return { ...defaultStage, ...parseStage(input, 'auto') }
  } catch (error) {
    throw new Error('--' + (error as Error).message)
  }
}
