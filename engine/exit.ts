const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Runs `stop` on Ctrl-C, termination or hangup and returns a function that removes the listeners.
 * Listeners stay installed (`on`, not `once`): removing the last one restores the default action, so a
 * second signal (npx forwards Ctrl-C to the process group Element already belongs to) would kill Element
 * mid-cleanup.
 */
export function onExitSignals(stop: () => void) {
  for (const signal of signals) process.on(signal, stop)
  return () => {
    for (const signal of signals) process.off(signal, stop)
  }
}
