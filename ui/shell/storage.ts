// Web storage throws when the browser blocks it (private modes, sandboxed or opaque origins);
// the shell then simply forgets, so every access goes through these two calls.

/** The stored value, null when nothing is stored, or undefined when storage is unavailable. */
export function readStored(key: string, storage = () => localStorage): string | null | undefined {
  try {
    return storage().getItem(key)
  } catch {
    return undefined // storage is blocked: the caller treats this as "unknown"
  }
}

export function writeStored(key: string, value: string, storage = () => localStorage) {
  try {
    storage().setItem(key, value)
  } catch {
    // storage is blocked or full: the setting just isn't remembered
  }
}
