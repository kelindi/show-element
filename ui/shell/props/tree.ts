import { directorySamples } from '../../../engine/prop-samples'
import { refreshSamples } from './samples'
import type { ShellConfig } from '../../../engine/shell'
import type { Props } from '../state'
import { tabEdits } from '../storage'

/** Tree previews have no session API. Save when leaving, off the typing path. */
export function treeProps(config: ShellConfig, filled: Map<string, string>) {
  if (config.apiUrl || !config.tree?.authScope) return
  const scope = 'element:props:' + config.tree.authScope + ':'
  const prefix = scope + JSON.stringify(config.path) + ':'
  const names = Object.keys(config.propSchemas ?? {})
  const auto = names.includes('default') ? 'default' : names.length === 1 ? names[0] : null
  const key = (name: string | null) => prefix + JSON.stringify(name ?? auto)

  type Draft = { text: string; base: Props }
  let draft: Draft | undefined
  let pristine = false
  let draftChanged = false
  function restore(name: string | null): Props {
    pristine = false
    filled.clear()
    draft = undefined
    draftChanged = false
    const raw = tabEdits.read(key(name))
    if (raw) {
      try {
        const { props, samples, pending } = JSON.parse(raw)
        if (props && typeof props === 'object' && !Array.isArray(props)) {
          if (typeof pending?.text === 'string' && pending.base && typeof pending.base === 'object' && !Array.isArray(pending.base)) {
            draft = pending
          }
          if (Array.isArray(samples)) {
            for (const k of samples) {
              if (typeof k === 'string' && Object.hasOwn(props, k)) filled.set(k, JSON.stringify(props[k]))
            }
          }
          if (filled.size && !config.directoryDefaults) {
            const patch = refreshSamples(config, name ?? auto, props, filled, false)
            for (const key of patch.unsetProps) delete props[key]
            return { ...props, ...patch.props }
          }
          return props
        }
      } catch {
        // A stale storage entry must never block mounting the preview.
      }
      tabEdits.write(key(name), null)
    }
    const initial = config.props ?? {}
    const active = name ?? auto
    if (!active) return initial
    if (config.directoryDefaults && config.propSchemas && Object.hasOwn(config.propSchemas, active)) {
      const data = directorySamples(config.propSchemas[active], initial)
      for (const [key, value] of Object.entries(data)) filled.set(key, JSON.stringify(value))
      return { ...initial, ...data }
    }
    if (!config.autoFill) return initial
    pristine = true
    return { ...initial, ...refreshSamples(config, active, initial, filled, true).props }
  }

  function save(name: string | null, props: Props, propsChanged: boolean) {
    if (!propsChanged && !draftChanged) return
    const samples = [...filled.keys()].filter(k => filled.get(k) === JSON.stringify(props[k]))
    // An intentionally empty record keeps Undo and Clear effective on reload.
    const value = config.autoFill || config.directoryDefaults || draft || Object.keys(props).length ? JSON.stringify({ props, samples, pending: draft }) : null
    tabEdits.write(key(name), value)
    draftChanged = false
  }

  return {
    restore, save,
    copyTo(path: string) {
      // A destination may have its own edits from an earlier visit.
      const target = scope + JSON.stringify(path) + ':'
      for (const key of tabEdits.keys()) {
        if (!key.startsWith(prefix)) continue
        const destination = target + key.slice(prefix.length)
        const value = tabEdits.read(key)
        if (value && tabEdits.read(destination) === null) tabEdits.write(destination, value)
      }
    },
    get pristine() { return pristine },
    markEdited() { pristine = false },
    get draft() { return draft },
    set draft(value: Draft | undefined) {
      draft = value
      draftChanged = true
    },
  }
}
