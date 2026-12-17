// Web storage throws when the browser blocks it (private modes, sandboxed or opaque origins);
// settings that need to survive a failed write use tabEdits below.

/** The stored value, null when nothing is stored, or undefined when storage is unavailable. */
export function readStored(key: string, storage = () => localStorage): string | null | undefined {
  try {
    return storage().getItem(key)
  } catch {
    return undefined // storage is blocked: the caller treats this as "unknown"
  }
}

export function writeStored(key: string, value: string | null, storage = () => localStorage) {
  try {
    if (value === null) storage().removeItem(key)
    else storage().setItem(key, value)
    return true
  } catch {
    return false
  }
}

// File navigation stays in one document. When session storage is blocked
// or full, keep unsaved edits here until a write succeeds or the page closes.
// A failed overwrite must take precedence over an older, readable value.
const tab = () => sessionStorage
const pending = new Map<string, string | null>()
export const tabEdits = {
  read(key: string) {
    const value = pending.get(key)
    return value === undefined ? readStored(key, tab) ?? null : value
  },
  write(key: string, value: string | null) {
    if (writeStored(key, value, tab)) pending.delete(key)
    else pending.set(key, value)
  },
  flush() {
    for (const [key, value] of pending) {
      if (writeStored(key, value, tab)) pending.delete(key)
    }
  },
  keys() {
    const keys = new Set(pending.keys())
    try {
      for (const key of Object.keys(sessionStorage)) keys.add(key)
    } catch { /* Only in-memory edits are available. */ }
    return keys
  },
}
