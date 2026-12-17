import { idleTimeout } from './subscription'
import type { SessionPatch, SessionState, Props } from '../../engine/session'
import type { ShellConfig } from '../../engine/shell'
import { isAuthMode, type Stage } from '../../engine/stage'
import { refreshSamples } from './props/samples'
import { treeProps } from './props/tree'
import { tabEdits } from './storage'
import type { VariantError } from '../../engine/variants'
import { connectionNotice, hideNotice, showNotice } from './notice'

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
  // Only the mode or fixture name follows the tab. Never reuse a previous
  // project's choice if a new server starts on the same port.
  function authStorageKey() {
    if (!config.tree?.authScope || !(config.auth || config.stage.auth || config.mocksFile)) return
    return 'element:auth:' + config.tree.authScope + (config.fileAuth ? ':' + config.path : '')
  }
  let authKey = authStorageKey()
  const remembered = () => {
    const value = authKey && !config.apiUrl && tabEdits.read(authKey)
    return isAuthMode(value) ? value : undefined
  }
  const auth = remembered()
  const filled = new Map<string, string>()
  let tree = treeProps(config, filled)
  let sampleRevision = 0
  let propsChanged = false
  function saveProps() {
    tree?.save(state.export, state.props, propsChanged)
    propsChanged = false
  }
  let state: ShellState = {
    stage: auth ? { ...config.stage, auth } : config.stage,
    props: tree?.restore(config.exportName ?? null) ?? config.props ?? {},
    export: config.exportName ?? null,
    revision: config.apiUrl ? -1 : 0,
    resetKey: 0,
    variants: null,
    states: null,
    question: null,
    round: 0,
    choice: null,
  }
  let authSessions: string[] = []
  const names = Object.keys(propSchemas)
  const exports = {
    names,
    active: state.export ?? (names.includes('default') ? 'default' : names.length === 1 ? names[0] : null),
  }
  let defaultExport: string | null = null
  const stages = new Set<Partial<Stage>>()
  let queuedStage: Partial<Stage> | undefined
  const jsonRequest = (method: string, body: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  let requests = Promise.resolve(true)
  // Only adjacent edits share a request. A reset, export or stage change closes the batch.
  type Edits = Map<string, unknown>
  const edits = new Set<Edits>()
  let queued: Edits | undefined
  let previewQueued = false

  function shownProps() {
    if (!edits.size) return state.props
    const props: Props = Object.assign(Object.create(null), state.props)
    for (const batch of edits) {
      for (const [key, value] of batch) {
        if (value === undefined) delete props[key]
        else props[key] = value
      }
    }
    return props
  }

  const shownStage = (): Stage => Object.assign({}, state.stage, ...stages)

  function changeStage(next: Partial<Stage>, instant = false) {
    if (!config.apiUrl) return patch({ stage: next })
    // Keep rapid changes optimistic, but queue them before a following answer or reset.
    if (!queuedStage) {
      const batch: Partial<Stage> = {}
      stages.add(batch)
      requests = request('', () => {
        if (queuedStage === batch) queuedStage = undefined
        return jsonRequest('PATCH', { stage: batch })
      }, 'Could not update preview').then(ok => {
        stages.delete(batch)
        if (!ok || (Object.keys(batch) as Array<keyof Stage>).some(key => batch[key] !== state.stage[key])) render(instant)
        return ok
      })
      queuedStage = batch
    }
    Object.assign(queuedStage, next)
    render(instant)
    return requests
  }

  function receive(next: ShellState) {
    if (next.revision <= state.revision) return
    if (authKey && (state.revision < 0 || state.stage.auth !== next.stage.auth)) {
      tabEdits.write(authKey, next.stage.auth ?? 'auto')
    }
    if (config.apiUrl && next.export !== state.export) filled.clear()
    state = next
    render()
  }

  /** Queues one request to the session API; a failure is shown as a notice. */
  function request(path: string, init: RequestInit | (() => RequestInit), failure: string, onError?: () => void) {
    queued = undefined
    queuedStage = undefined
    return (requests = requests
      .then(async () => {
        const options = typeof init === 'function' ? init() : init
        const response = await fetch(config.apiUrl + path, { ...options, signal: AbortSignal.timeout(15000) })
        const result: ShellState & { error?: string } = await response.json()
        if (response.status === 412 && Number.isInteger(result.revision)) {
          const { error, ...latest } = result
          receive(latest)
          return false // The draft editor handles this conflict inline.
        }
        if (!response.ok) throw new Error(result.error || failure)
        hideNotice()
        receive(result)
        return true
      })
      .catch((error: Error) => {
        onError?.()
        showNotice(error.message)
        return false
      }))
  }

  function editProps(body: SessionPatch, revision?: number) {
    if (revision !== undefined) queued = undefined
    if (!queued) {
      const batch: Edits = new Map()
      edits.add(batch)
      const prepare = () => {
        if (queued === batch) queued = undefined
        const unsetProps = [...batch.keys()].filter(key => batch.get(key) === undefined)
        const init = jsonRequest('PATCH', { props: Object.fromEntries(batch), unsetProps })
        if (revision === undefined) return init
        return { ...init, headers: { ...init.headers, 'If-Match': '"' + revision + '"' } }
      }
      requests = request('', prepare, 'Could not update props').then(ok => {
        edits.delete(batch)
        if (!ok || [...batch].some(([key, value]) => state.props[key] !== value)) render()
        return ok
      })
      queued = batch
    }
    for (const key of body.unsetProps ?? []) queued.set(key, undefined)
    for (const [key, value] of Object.entries(body.props ?? {})) queued.set(key, value)
    if (revision !== undefined) queued = undefined
    // Preview synchronous bursts once, even when another save is still in flight.
    if (!previewQueued) {
      previewQueued = true
      queueMicrotask(() => {
        previewQueued = false
        if (edits.size) render()
      })
    }
    return requests
  }

  function patch(body: SessionPatch) {
    if (!config.apiUrl) {
      if (body.props || body.unsetProps) {
        propsChanged = true
        tree?.markEdited()
      }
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
    if (Object.keys(body).every(key => key === 'props' || key === 'unsetProps')) return editProps(body)
    return request('', jsonRequest('PATCH', body), 'Could not update preview', () => render())
  }

  /** Sends the person's answer to a comparison. */
  function answer(choice: object) {
    return request('/choice', jsonRequest('POST', { ...choice, round: state.round }), 'Could not send your answer')
  }

  /**
   * Tells show-element compare that a variant failed to render (or rendered again, with null), so the agent hears
   * of it. Quietly: the board already shows the error to the person.
   */
  function reportError(variant: string, error: VariantError | null) {
    if (!config.apiUrl) return
    fetch(config.apiUrl + '/error', jsonRequest('POST', { variant, error, round: state.round })).catch(() => {})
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
    if (!config.apiUrl) {
      if (tree) addEventListener('pagehide', () => {
        saveProps()
        tabEdits.flush()
      })
      if (authKey || tree) addEventListener('pageshow', event => {
        if (!event.persisted) return
        const auth = remembered()
        if (tree) {
          // Back/forward can revive an older document for the same export.
          const props = tree.restore(state.export)
          receive({ ...state, props, stage: auth ? { ...state.stage, auth } : state.stage, revision: state.revision + 1 })
        } else if (auth && auth !== state.stage.auth) changeStage({ auth })
      })
      return
    }
    const api = config.apiUrl
    const url = api + '/events'
    // A proxy can accept an EventSource without delivering its first event.
    // Use the session endpoint during outages. A healthy stream needs no polls.
    let snapshot: AbortController | undefined
    let firstEvent: number | undefined
    let idle: number | undefined
    function cancelSnapshot() {
      clearTimeout(firstEvent)
      snapshot?.abort()
      snapshot = undefined
    }
    async function catchUp() {
      if (snapshot || suspended || finished()) return
      const controller = snapshot = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 5000)
      try {
        const response = await fetch(api, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) return
        const next = await response.json()
        if (snapshot !== controller || controller.signal.aborted || suspended || finished()) return
        if (!Number.isSafeInteger(next?.revision) || !next.stage || !next.props) return
        receive(next)
        if (finished()) {
          disconnect()
          connectionNotice()
        }
      } catch {
        // The stream owns retries and the connection notice.
      } finally {
        clearTimeout(timeout)
        if (snapshot === controller) snapshot = undefined
      }
    }
    let retries = 0
    let timer: number | undefined
    let stream: EventSource | undefined
    let suspended = false
    const finished = () => state.choice && !state.keep
    function disconnect() {
      clearTimeout(idle)
      clearTimeout(timer)
      cancelSnapshot()
      stream?.close()
      stream = undefined
    }
    function reconnect() {
      if (suspended || finished() || stream) return
      retries = 0
      connectionNotice('Reconnecting to Element…')
      listen()
    }
    function listen() {
      clearTimeout(timer)
      if (suspended || finished()) return connectionNotice()
      if (retries) connectionNotice('Reconnecting to Element…')
      const events = new EventSource(url)
      stream = events
      firstEvent = window.setTimeout(() => {
        if (stream !== events) return
        void catchUp()
        firstEvent = window.setTimeout(() => interrupted(), 5000)
      }, 1000)
      function alive() {
        if (stream !== events) return
        clearTimeout(idle)
        idle = window.setTimeout(interrupted, idleTimeout)
      }
      events.addEventListener('heartbeat', alive)
      events.onmessage = (event) => {
        if (stream !== events) return
        alive()
        cancelSnapshot()
        connectionNotice()
        retries = 0
        receive(JSON.parse(event.data))
        if (finished()) disconnect()
      }
      events.onerror = interrupted
      function interrupted() {
        if (stream !== events) return
        // Explicitly retire the native retry loop before scheduling our own.
        disconnect()
        if (finished()) return connectionNotice()
        void catchUp()
        if (retries < 4) {
          connectionNotice('Live updates interrupted. Retrying…', reconnect)
          timer = window.setTimeout(listen, 500 * 2 ** retries++)
        } else {
          connectionNotice('Live updates disconnected.', reconnect)
        }
      }
    }
    window.addEventListener('online', reconnect)
    window.addEventListener('pagehide', () => {
      suspended = true
      disconnect()
    })
    window.addEventListener('pageshow', event => {
      if (!event.persisted) return
      suspended = false
      reconnect()
    })
    listen()
  }

  return {
    get state() {
      return state
    },
    get config() { return config },
    get authSessions() {
      return authSessions
    },
    // Class components and re-exports can have no static prop schema.
    // Resolve their preset once, before sending the first managed render.
    resolveDefault(name?: string) {
      defaultExport = name ?? null
      if (!name || state.export || exports.active === name) return
      exports.active = name
      if (!tree || propsChanged || tree.draft) return
      state = { ...state, export: name, props: tree.restore(name) }
    },
    // A tree link or history traversal already selected the URL. Restore
    // the destination export's edits without rewriting that history entry.
    navigateExport(name: string | null) {
      const target = name ?? defaultExport
      if (!tree || state.export === target) return
      saveProps()
      exports.active = target
      receive({ ...state, export: target, props: tree.restore(target), revision: state.revision + 1 })
    },
    setAuthSessions(value: unknown) {
      if (!Array.isArray(value) || !value.every(name => typeof name === 'string')) return
      if (authSessions.length !== value.length || value.some((name, i) => authSessions[i] !== name)) authSessions = value
    },
    propSchemas,
    async syncSamples(data: Pick<ShellConfig, 'samples' | 'presets' | 'fileAuth' | 'sampleAuth'>) {
      const owner = config
      const active = exports.active
      const revision = ++sampleRevision
      config.samples = data.samples
      config.presets = data.presets
      if (config.apiUrl) {
        // Serialize with manual edits. On a concurrent session write, rebase
        // unchanged generated keys once against the new server snapshot.
        for (let attempt = 0; attempt < 2; attempt++) {
          let pending
          do {
            pending = requests
            await pending
          } while (pending !== requests)
          if (owner !== config || revision !== sampleRevision) return
          if (active !== exports.active || !filled.size) return render()
          const before = new Map(filled)
          const patch = refreshSamples(config, active, state.props, filled, false, this.propSchemas)
          if (!patch.unsetProps.length && !Object.keys(patch.props).length) return render()
          const base = state.revision
          if (await editProps(patch, base)) return
          if (owner !== config || active !== exports.active) return
          for (const [key, value] of before) {
            if (JSON.stringify(state.props[key]) === value) filled.set(key, value)
          }
          if (state.revision === base) break
        }
        return render()
      }
      // A fixture default is not a manual choice. Switch storage scopes
      // before reading overrides, without persisting a generated value.
      if (data.fileAuth !== undefined && (config.fileAuth !== data.fileAuth || config.stage.auth !== data.sampleAuth)) {
        config.fileAuth = data.fileAuth
        config.stage = { ...config.stage, auth: data.sampleAuth }
        authKey = authStorageKey()
        const auth = remembered() ?? data.sampleAuth
        if (auth !== state.stage.auth) {
          state = { ...state, stage: { ...state.stage, auth }, revision: state.revision + 1 }
        }
      }
      if (!tree?.pristine && !filled.size) return render()
      const patch = refreshSamples(config, active, state.props, filled, !!tree?.pristine, this.propSchemas)
      if (!patch.unsetProps.length && !Object.keys(patch.props).length) return render()
      const props = { ...state.props, ...patch.props }
      for (const key of patch.unsetProps) delete props[key]
      receive({ ...state, props, revision: state.revision + 1 })
    },
    get tree() { return tree },
    navigateFile(next: ShellConfig) {
      saveProps()
      if (config.tree?.fileId && config.tree.fileId === next.tree?.fileId && config.path !== next.path) {
        tree?.copyTo(next.path)
      }
      const previousKey = authKey
      config = next
      authKey = authStorageKey()
      const auth = previousKey === authKey ? state.stage.auth : remembered() ?? config.stage.auth
      tree = treeProps(config, filled)
      this.propSchemas = config.propSchemas ?? {}
      defaultExport = null
      exports.names = Object.keys(this.propSchemas)
      exports.active = config.exportName ?? (exports.names.includes('default') ? 'default' :
        exports.names.length === 1 ? exports.names[0] : null)
      state = {
        ...state, export: config.exportName ?? null,
        props: tree!.restore(config.exportName ?? null),
        stage: { ...state.stage, auth, layout: config.stage.layout },
        revision: state.revision + 1,
      }
    },
    filled,
    exports,
    onRender(next: Render) {
      render = next
    },
    shownStage,
    shownProps,
    changeStage,
    patch,
    saveDraft(body: SessionPatch) {
      return config.apiUrl ? editProps(body, state.revision) : patch(body)
    },
    answer,
    reportError,
    reportRender,
    remount,
    connect,
  }
}

export type Store = ReturnType<typeof createStore>
