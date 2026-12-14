import type { Stage } from '../../engine/stage'
import type { VariantError } from '../../engine/variants'
import { $ } from './dom'
import type { ShellState } from './state'

export interface FrameEvents {
  /** The renderer loaded and listed the file's component exports. */
  ready(names: string[] | undefined, auto: string | undefined): void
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
  | { type: 'show-element:ready'; names?: unknown; auto?: string }
  | { type: 'show-element:exports'; names?: unknown; active?: string }
  | { type: 'show-element:select'; name?: unknown }
  | { type: 'show-element:props' }
  | { type: 'show-element:error'; revision: number; error: VariantError | null; providers: string[] }

const listed = (names: unknown) => (Array.isArray(names) && names.length ? (names as string[]) : undefined)

/** The preview iframe and the messages exchanged with the renderer inside it. */
export function createFrame(src: string, events: FrameEvents) {
  const frame = $<HTMLIFrameElement>('iframe')
  let ready = false
  const post = (message: object) => frame.contentWindow!.postMessage(message, location.origin)

  window.addEventListener('message', (event: MessageEvent<FrameMessage | undefined>) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return
    const data = event.data
    if (data?.type === 'show-element:ready') {
      ready = true
      frame.contentWindow!.addEventListener('keydown', events.keydown)
      events.ready(listed(data.names), data.auto)
    } else if (data?.type === 'show-element:exports') {
      events.exports(listed(data.names), data.active)
    } else if (data?.type === 'show-element:select' && typeof data.name === 'string') {
      events.select(data.name)
    } else if (data?.type === 'show-element:error') {
      events.report(data.revision, data.error, data.providers)
    } else if (data?.type === 'show-element:props') {
      events.props()
    }
  })

  return {
    load() {
      frame.src = src
    },
    setColorScheme(theme: string) {
      frame.style.colorScheme = theme
    },
    /** Sends the settings to render; nothing is sent before the renderer is ready or the first snapshot. */
    render(state: ShellState, stage: Stage, theme: string, outlines: boolean) {
      if (!ready || state.revision < 0) return
      // `panel`: error panels may offer what the panel does, such as opening the Props tab.
      post({ type: 'show-element:render', state: { ...state, stage }, theme, panel: true })
      post({ type: 'show-element:inspect', outlines })
    },
    inspect(outlines: boolean) {
      if (ready) post({ type: 'show-element:inspect', outlines })
    },
  }
}

export type Frame = ReturnType<typeof createFrame>
