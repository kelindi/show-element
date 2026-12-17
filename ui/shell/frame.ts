import { createEmptyPreview } from './empty-preview'
import { createLoadNotice } from './preview-load'
import { replyToToolPreview, setToolPreview } from './tool-preview'
import type { Stage } from '../../engine/stage'
import type { VariantError } from '../../engine/variants'
import type { ShellConfig } from '../../engine/shell'
import { hasAuthMocks, hidePreviousRole, publishFrameAuth, revealCurrentRole } from './auth'
import { $ } from './dom'
import type { Props, ShellState } from './state'

export interface FrameEvents {
  /** The renderer loaded and listed the file's component exports. */
  ready(names: string[] | undefined, auto: string | undefined, authSessions: unknown): void
  /** The renderer settled on an export (it may differ from the one asked for). */
  exports(names: string[] | undefined, active: string | undefined): void
  /** An export was picked inside the preview. */
  select(name: string): void
  report(revision: number, error: VariantError | null, providers: string[]): void
  /** A key was pressed inside the preview. */
  keydown(event: KeyboardEvent): void
  /** The preview's error panel asked for the Props tab. */
  props(): void
}

type FrameMessage =
  | { type: 'show-element:file-id'; path: string; id?: string }
  | { type: 'show-element:ready'; fileId?: string; names?: unknown; auto?: string; authSessions?: unknown; importFailed?: boolean }
  | { type: 'show-element:exports'; names?: unknown; active?: string; revision?: number }
  | { type: 'show-element:select'; name?: unknown }
  | { type: 'show-element:props' }
  | { type: 'show-element:error'; revision: number; error: VariantError | null; providers: string[] }

type Report = Extract<FrameMessage, { type: 'show-element:error' }>
// Most edits are single primitive values. Don't serialize large untouched
// objects on each keystroke. Session snapshots are JSON, so nested values
// crossing the network may be identical without sharing a reference.
function sameProps(a: Props, b: Props) {
  if (a === b) return true
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) {
    const x = a[key], y = b[key]
    if (x === y) continue
    if (typeof x !== 'object' || typeof y !== 'object' || JSON.stringify(x) !== JSON.stringify(y)) return false
  }
  return true
}
const sameStage = (a: Stage, b: Stage) =>
  a.auth === b.auth && a.theme === b.theme && a.background === b.background && a.grid === b.grid && a.layout === b.layout

const listed = (names: unknown) => (Array.isArray(names) && names.length ? (names as string[]) : undefined)

/** The preview iframe and the messages exchanged with the renderer inside it. */
export function createFrame(config: ShellConfig, events: FrameEvents) {
  let frame = $<HTMLIFrameElement>('iframe')
  let ready = false
  let importFailed = false
  let resetKey: number | undefined
  let expectedAuth: Stage['auth']
  // Local edits can paint multiple times during one server revision. Only
  // report a React commit once the server has acknowledged those exact inputs.
  let sequence = 0
  let last: { state: ShellState; props: Props; stage: Stage; theme: string; confirmed: boolean; report?: Report } | undefined
  let inspected: boolean | undefined
  const post = (message: object) => frame.contentWindow!.postMessage(message, location.origin)
  function inspect(outlines: boolean) {
    if (!ready || inspected === outlines) return
    inspected = outlines
    post({ type: 'show-element:inspect', outlines })
  }

  const empty = createEmptyPreview($('#viewport-shell'), events.props)
  const notice = createLoadNotice($('#viewport-shell'), load, 'preview-load')
  function load() {
    empty.clear()
    notice.clear()
    if (frame.hasAttribute('src')) {
      // Retry in a new browsing context so a late ready message from
      // the stalled attempt cannot win. Keep theme and mock auth inputs.
      const previous = frame
      frame = previous.cloneNode(false) as HTMLIFrameElement
      frame.removeAttribute('src')
      delete frame.dataset.elementRetried
      previous.replaceWith(frame)
    }
    ready = false
    last = undefined
    notice.watch(frame)
    frame.src = config.frame
  }

  window.addEventListener('message', (event: MessageEvent<FrameMessage | undefined>) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return
    replyToToolPreview(frame, event)
    const data = event.data
    if (data?.type === 'show-element:file-id') {
      if (config.tree && data.path === config.path) config.tree.fileId = data.id
    } else if (data?.type === 'show-element:ready') {
      if (config.tree && data.fileId) config.tree.fileId = data.fileId
      if (!frame.inert) notice.clear()
      ready = true
      last = undefined
      importFailed = Boolean(data.importFailed)
      inspected = undefined
      frame.contentWindow!.addEventListener('keydown', events.keydown)
      events.ready(listed(data.names), data.auto, data.authSessions)
    } else if (data?.type === 'show-element:exports') {
      if (data.revision !== undefined && data.revision !== sequence) return
      events.exports(listed(data.names), data.active)
    } else if (data?.type === 'show-element:select' && typeof data.name === 'string') {
      events.select(data.name)
    } else if (data?.type === 'show-element:error') {
      if (!last || data.revision !== sequence) return
      if (hasAuthMocks() && !revealCurrentRole(frame, expectedAuth)) return
      notice.clear()
      if (data.error) empty.clear()
      else empty.check(frame, data.revision)
      last.report = data
      if (last.confirmed) events.report(last.state.revision, data.error, data.providers)
    } else if (data?.type === 'show-element:props') {
      events.props()
    }
  })

  return {
    // A fresh browsing context isolates module state, styles and messages.
    // Navigating the same iframe would keep its WindowProxy and admit stale events.
    replace(next: ShellConfig) {
      empty.clear()
      notice.clear()
      const previous = frame
      frame = document.createElement('iframe')
      frame.title = previous.title
      previous.parentElement!.removeAttribute('aria-busy')
      previous.replaceWith(frame)
      config = next
      ready = importFailed = false
      last = resetKey = expectedAuth = inspected = undefined
    },
    load,
    setColorScheme(theme: string) {
      frame.style.colorScheme = theme
    },
    /** Sends the settings to render; nothing is sent before the renderer is ready or the first snapshot. */
    render(state: ShellState, stage: Stage, theme: string, outlines: boolean, props: Props) {
      let retry = false
      if (hasAuthMocks() && state.revision >= 0) {
        const auth = stage.auth ?? 'auto'
        if (expectedAuth && expectedAuth !== auth) {
          hidePreviousRole(frame, theme)
          retry = notice.visible
          if (!retry) notice.watch(frame)
        }
        expectedAuth = auth
      }
      if (config.mocksFile) publishFrameAuth(frame, state.revision, stage.auth)
      if (state.revision < 0) return
      const remount = resetKey !== undefined && resetKey !== state.resetKey
      resetKey = state.resetKey
      // A React reset cannot retry a rejected import or reach a frame whose
      // entry module hasn't finished. Recreate only that document.
      if (retry || (remount && (!ready || importFailed || frame.inert))) {
        load()
        return
      }
      if (!ready) return
      inspect(outlines)
      const confirmed = sameProps(props, state.props) && sameStage(stage, state.stage)
      if (last && !remount && last.state.export === state.export && last.theme === theme &&
          sameStage(last.stage, stage) && sameProps(last.props, props)) {
        // An echo of our optimistic edit must not rerun the component's effects.
        const report = last.report
        if (confirmed && report && (!last.confirmed || last.state.revision !== state.revision)) {
          events.report(state.revision, report.error, report.providers)
        }
        last = { state, props, stage, theme, confirmed, report }
        return
      }
      empty.clear()
      last = { state, props, stage, theme, confirmed }
      // `panel`: error panels may offer what the panel does, such as opening the Props tab.
      setToolPreview(frame, props.$showElementMcp, theme)
      post({ type: 'show-element:render', state: { ...state, props, stage, revision: ++sequence }, theme, panel: true })
    },
    inspect,
  }
}

export type Frame = ReturnType<typeof createFrame>
