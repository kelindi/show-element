import { presetFor, sampleProps } from '../../../engine/prop-samples'
import type { ShellConfig } from '../../../engine/shell'
import type { Store, Props } from '../state'
import { subscribe } from '../subscription'
import { fieldsFor } from './fields'

/** Recompute only values still owned by Fill. An untouched auto-fill can
 * also acquire new keys. Never replace an edited value or undo a removal. */
export function refreshSamples(config: ShellConfig, active: string | null, current: Props,
  filled: Map<string, string>, pristine: boolean, schemas = config.propSchemas ?? {}) {
  const base = { ...current }
  for (const [key, value] of filled) {
    if (JSON.stringify(current[key]) === value) delete base[key]
    else filled.delete(key)
  }
  const preset = presetFor(config.presets, active, schemas)
  const fields = fieldsFor(schemas, active, base, config.samples, preset)
  const next = pristine && (!active || (config.presets && !preset)) ? {} : sampleProps(fields, base, config.samples, preset)
  const unsetProps: string[] = []
  for (const key of filled.keys()) {
    if (!Object.hasOwn(next, key)) {
      filled.delete(key)
      unsetProps.push(key)
    }
  }
  const props = Object.fromEntries(Object.entries(next).filter(([key, value]) => {
    if (!pristine && !filled.has(key)) return false
    const serialized = JSON.stringify(value)
    if (filled.get(key) === serialized) return false
    filled.set(key, serialized)
    return true
  }))
  return { props, unsetProps }
}

export function watchSamples(store: Store, updateComparison?: () => void) {
  let unsubscribe: (() => void) | undefined
  function stop() {
    unsubscribe?.()
    unsubscribe = undefined
  }
  function sync() {
    stop()
    const config = store.config
    const url = config.sampleStream
    if (!url || document.hidden) return
    const endpoint = new URL(url, location.href)
    function request(snapshot = false) {
      const target = new URL(endpoint)
      if (config.sampleVersion) target.searchParams.set('version', config.sampleVersion)
      if (snapshot) target.searchParams.set('show-element-samples', 'snapshot')
      return target
    }
    function update(data: string) {
      if (config !== store.config) return
      const next = JSON.parse(data)
      if (next.sampleVersion && next.sampleVersion === config.sampleVersion) return
      config.sampleVersion = next.sampleVersion
      if (updateComparison) {
        config.samples = next.samples
        config.presets = next.presets
        updateComparison()
      } else store.syncSamples(next)
    }
    unsubscribe = subscribe(() => {
      const events = new EventSource(request())
      events.onmessage = event => update(event.data)
      return events
    }, async signal => {
      const response = await fetch(request(true), { signal })
      if (!response.ok || response.status === 204) return
      const data = await response.text()
      if (!signal.aborted) update(data)
    }, { separateOrigin: endpoint.origin !== location.origin })
  }
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('pagehide', stop)
  window.addEventListener('pageshow', () => { if (!unsubscribe) sync() })
  sync()
  return sync
}
