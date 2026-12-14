import type { SessionPatch, SessionState, Props } from '../../engine/session'
import type { ShellConfig } from '../../engine/shell'
import type { Stage } from '../../engine/stage'
import type { VariantError } from '../../engine/variants'
import { hideNotice, showNotice } from './notice'

export type { Props }
/** The session snapshot; without the session API it lives only in this page. */
export type ShellState = Omit<SessionState, 'id' | 'file' | 'previewUrl'> & { file?: string }
export type Render = (instant?: boolean) => void

/**
 * The preview settings and their sync with the session API. Stage changes show at once and run
 * ahead of the server; only the latest is saved. Every change ends in one `render` call.
 */
export function createStore(config: ShellConfig) {
  const propSchemas = config.propSchemas ?? {}
  let render: Render = () => {}
  let state: ShellState = {
    stage: config.stage,
    props: config.props ?? {},
    export: config.exportName ?? null,
    revision: config.apiUrl ? -1 : 0,
    resetKey: 0,
    variants: null,
    states: null,
    question: null,
    choice: null,
  }
  const names = Object.keys(propSchemas)
  const exports = {
    names,
    active: state.export ?? (names.includes('default') ? 'default' : names.length === 1 ? names[0] : null),
  }
  const pending: Partial<Stage> = {}
  const jsonRequest = (method: string, body: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  let sending = false
  let requests = Promise.resolve()

  const shownStage = (): Stage => ({ ...state.stage, ...pending })

  function forget(sent: Partial<Stage>) {
    for (const key of Object.keys(sent) as Array<keyof Stage>) if (pending[key] === sent[key]) delete pending[key]
  }

  async function changeStage(next: Partial<Stage>, instant = false) {
    Object.assign(pending, next)
    render(instant)
    if (sending) return
    sending = true
    while (Object.keys(pending).length) {
      const sent = { ...pending }
      await patch({ stage: sent })
      forget(sent)
    }
    sending = false
    render(instant)
  }

  function receive(next: ShellState) {
    if (next.revision <= state.revision) return
    state = next
    render()
  }

  /** Queues one request to the session API; a failure is shown as a notice. */
  function request(path: string, init: RequestInit, failure: string, onError?: () => void) {
    return (requests = requests
      .then(async () => {
        const response = await fetch(config.apiUrl + path, init)
        const result: ShellState & { error?: string } = await response.json()
        if (!response.ok) throw new Error(result.error || failure)
        hideNotice()
        receive(result)
      })
      .catch((error: Error) => {
        onError?.()
        showNotice(error.message)
      }))
  }

  function patch(body: SessionPatch) {
    if (!config.apiUrl) {
      const props = { ...state.props }
      if (body.unsetProps) for (const key of body.unsetProps) delete props[key]
      if (body.props) Object.assign(props, body.props)
      receive({
        ...state,
        ...(body.export ? { export: body.export } : {}),
        props,
        stage: { ...state.stage, ...body.stage },
        revision: state.revision + 1,
      })
      return
    }
    return request('', jsonRequest('PATCH', body), 'Could not update preview', () => {
      forget(body.stage ?? {})
      render()
    })
  }

  /** Sends the person's answer to a comparison. */
  function answer(choice: object) {
    return request('/choice', jsonRequest('POST', choice), 'Could not send your answer')
  }

  /**
   * Tells show-element compare that a variant failed to render (or rendered again, with null), so the agent hears
   * of it. Quietly: the board already shows the error to the person.
   */
  function reportError(variant: string, error: VariantError | null) {
    if (!config.apiUrl) return
    fetch(config.apiUrl + '/error', jsonRequest('POST', { variant, error })).catch(() => {})
  }

  function reportRender(revision: number, error: VariantError | null, providers: string[]) {
    if (!config.apiUrl) return
    fetch(config.apiUrl + '/render', jsonRequest('POST', { revision, error, providers })).catch(() => {})
  }

  /** Remounts the component, discarding its local state. */
  function remount() {
    if (!config.apiUrl) {
      receive({ ...state, resetKey: state.resetKey + 1, revision: state.revision + 1 })
      return
    }
    return request('/reset', { method: 'POST' }, 'Could not remount component')
  }

  function connect() {
    if (!config.apiUrl) return
    const events = new EventSource(config.apiUrl + '/events')
    events.onmessage = (event) => {
      hideNotice()
      receive(JSON.parse(event.data))
    }
    // Once a comparison is answered, show-element compare exits and the page has done its job.
    events.onerror = () => {
      if (state.choice) events.close()
      else showNotice('Reconnecting to Element…')
    }
  }

  return {
    get state() {
      return state
    },
    config,
    propSchemas,
    exports,
    onRender(next: Render) {
      render = next
    },
    shownStage,
    changeStage,
    patch,
    answer,
    reportError,
    reportRender,
    remount,
    connect,
  }
}

export type Store = ReturnType<typeof createStore>
