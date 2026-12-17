// Local MCP Apps handshake. Only the same-origin preview frame can receive
// its own sample. Never proxy tool calls, resources, navigation or messages.
type Fixture = { input?: Record<string, unknown>; result: Record<string, unknown> }
type Session = { fixture: Fixture; theme: string; pending: boolean }
const sessions = new WeakMap<HTMLIFrameElement, Session>()

export function setToolPreview(frame: HTMLIFrameElement, fixture: unknown, theme: string) {
  if (!fixture || typeof fixture !== 'object' || !('result' in fixture) ||
      !fixture.result || typeof fixture.result !== 'object' || Array.isArray(fixture.result)) {
    sessions.delete(frame)
    return
  }
  const current = sessions.get(frame)
  sessions.set(frame, { fixture: fixture as Fixture, theme, pending: current?.pending ?? false })
}

// Materialize timestamps at the handshake so a saved tool response can
// represent fresh data even when its fixture was written long ago.
function snapshot(value: unknown, now: number): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => snapshot(item, now))
  if ('$showElement' in value && value.$showElement === 'sample:now' && Object.keys(value).length === 1) return now
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, now)]))
}

export function replyToToolPreview(frame: HTMLIFrameElement, event: MessageEvent) {
  const session = sessions.get(frame)
  if (!session || event.origin !== location.origin || !frame.contentWindow || event.source !== frame.contentWindow) return
  const message = event.data
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') return
  const reply = (data: object) => frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...data }, location.origin)
  const { id, method, params } = message
  if (method === 'ui/notifications/initialized' && session.pending) {
    session.pending = false
    const now = Date.now()
    reply({ method: 'ui/notifications/tool-input', params: { arguments: snapshot(session.fixture.input ?? {}, now) } })
    reply({ method: 'ui/notifications/tool-result', params: { content: [], ...snapshot(session.fixture.result, now) as object } })
    return
  }
  if (typeof id !== 'string' && typeof id !== 'number') return
  if (method === 'ui/initialize' && typeof params?.protocolVersion === 'string') {
    session.pending = true
    reply({ id, result: {
      protocolVersion: params.protocolVersion, hostInfo: { name: 'Element', version: '1.0.0' },
      hostCapabilities: {}, hostContext: { theme: session.theme, displayMode: 'inline' },
    } })
  } else if (method === 'ping') reply({ id, result: {} })
  else reply({ id, error: { code: -32601, message: 'The Element preview host is offline.' } })
}
