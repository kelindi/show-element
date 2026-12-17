import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as netConnect, type AddressInfo, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { Mocks } from '../mocks'
import { framePage } from '../shell'

/**
 * A loopback server that answers `pages` (pathname → HTML) itself and forwards every other request,
 * including Vite's HMR WebSocket, to the dev server at `target`. Frameworks such as TanStack Start answer
 * every HTML request with their own server renderer, so Element serves its two pages here while the
 * modules, styles and server functions still come from the app's dev server, on the same origin.
 */
export async function startPageProxy(target: URL, pages: Map<string, string>, mocks?: Mocks) {
  const secure = target.protocol === 'https:'
  const hostname = target.hostname.replace(/^\[(.*)\]$/, '$1')
  const port = Number(target.port) || (secure ? 443 : 80)
  const sockets = new Set<Socket>()
  const server = createServer((req, res) => {
    if (mocks?.(req, res)) return
    const page = pages.get(new URL(req.url ?? '/', 'http://localhost').pathname)
    if (page !== undefined && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(req.method === 'HEAD' ? undefined : page)
    }
    // The Host header stays the proxy's: Vite accepts loopback hosts, and same-origin checks such as
    // Start's CSRF protection compare it with the page's Origin.
    const upstream = (secure ? httpsRequest : httpRequest)(
      { hostname, port, method: req.method, path: req.url, headers: req.headers, rejectUnauthorized: false },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.statusMessage, response.rawHeaders)
        response.pipe(res)
      },
    )
    upstream.on('error', (error) => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Element could not reach the dev server at ' + target.origin + ': ' + error.message)
    })
    req.pipe(upstream)
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    const upstream = secure
      ? tlsConnect({ host: hostname, port, servername: hostname, rejectUnauthorized: false })
      : netConnect({ host: hostname, port })
    sockets.add(upstream)
    const close = () => {
      socket.destroy()
      upstream.destroy()
      sockets.delete(upstream)
    }
    upstream.on('error', close)
    socket.on('error', close)
    upstream.once(secure ? 'secureConnect' : 'connect', () => {
      let request = req.method + ' ' + req.url + ' HTTP/1.1\r\n'
      for (let i = 0; i < req.rawHeaders.length; i += 2) request += req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\r\n'
      upstream.write(request + '\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  if (mocks) server.once('close', mocks.watch())
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    close() {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}

/**
 * The frame page for a proxied preview. Vite doesn't transform it, so it loads Vite's client and installs the
 * React Refresh preamble that @vitejs/plugin-react would otherwise inject, as TanStack Start's own client
 * entry does. Without React Refresh in the app the preamble import fails and the preview still loads.
 */
export function proxiedFramePage(base: string, title: string) {
  const at = (path: string) => JSON.stringify(base + path)
  const head =
    '<script type="module" src=' + at('@vite/client') + '></script>' +
    '<script type="module">import * as refresh from ' + at('@react-refresh') + ';' +
    '(refresh.injectIntoGlobalHook ?? refresh.default.injectIntoGlobalHook)(window);' +
    'window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;' +
    'window.__vite_plugin_react_preamble_installed__ = true</script>'
  return '<!doctype html>' + framePage(title, head, '<script type="module" src="./entry.jsx"></script>')
}
