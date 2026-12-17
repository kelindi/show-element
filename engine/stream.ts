import type { ServerResponse } from 'node:http'

export const heartbeatInterval = 10000

/** A named event keeps idle proxies and clients alive without replaying data. */
export function startStream(res: ServerResponse) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  const timer = setInterval(() => {
    if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) {
      res.write('event: heartbeat\ndata: 1\n\n')
    }
  }, heartbeatInterval)
  timer.unref()
  res.once('close', () => clearInterval(timer))
}
