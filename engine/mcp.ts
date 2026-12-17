// show-element mcp: an MCP server over stdio for chat apps that show MCP Apps views (Claude desktop's Code tab,
// for one). Its show_compare tool puts the options from a running `show-element compare` page in the chat as
// pictures, with a pick and a note; the answer goes to the session (so the compare command prints it) and to
// the chat. Chat apps won't frame the live page inside a view, so the view links to it instead.
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { captureOptions, closeBrowser, pictureScale, warmBrowser } from './capture'
import { onExitSignals } from './exit'
import type { SessionState } from './session'
import type { Variant } from './variants'

const viewMime = 'text/html;profile=mcp-app'
const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

type Json = Record<string, any>

/**
 * The session API URL, checked: Element's sessions only listen on loopback, so nothing else is fetched.
 * Returns it without a trailing slash.
 */
function sessionApi(value: unknown): string {
  const url = URL.canParse(String(value)) ? new URL(String(value)) : null
  if (url?.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/api\/previews\/[\w-]+\/?$/.test(url.pathname)) {
    throw new Error('api must be the API URL that show-element compare printed, like http://127.0.0.1:<port>/api/previews/<id>.')
  }
  return url.origin + url.pathname.replace(/\/$/, '')
}

/** Fetches from the session, which only answers while its compare command runs. */
async function reach(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch {
    throw new Error('The compare command has ended. Start it again and pass the new API URL.')
  }
}

async function readSession(api: string): Promise<SessionState & { variants: Variant[] }> {
  const res = await reach(api)
  if (!res.ok) throw new Error('The session at ' + api + ' answered ' + res.status + '.')
  const session = (await res.json()) as SessionState
  if (!session.variants) throw new Error(api + ' is a single preview, not a comparison. Run show-element compare.')
  return session as SessionState & { variants: Variant[] }
}

const apiInput = { type: 'object', properties: { api: { type: 'string', description: 'The API URL that show-element compare printed' } }, required: ['api'] }

export async function main(args: string[]) {
  if (args.length > 1) throw new Error('show-element mcp takes no arguments.\nRun show-element --help for usage.')
  // stdout carries the MCP protocol.
  console.log = console.error
  const [view, pkg] = await Promise.all([
    readFile(new URL('./mcp-view.html', import.meta.url), 'utf8'),
    readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ])
  const { version } = JSON.parse(pkg)
  const html = view.replace('__VERSION__', version)
  // Chat apps cache tool definitions and the views they point to, so each release gets its own address, and
  // every address under ui://show-element/ answers with this release's view.
  const viewUri = 'ui://show-element/compare-' + version + '.html'
  const ui = (visibility?: string[]) => ({ ui: { resourceUri: viewUri, ...(visibility ? { visibility } : {}) }, 'ui/resourceUri': viewUri })

  // Every tool gets the checked API URL as `api`.
  const tools: Record<string, { definition: Json; run: (args: Json & { api: string }) => Promise<Json> }> = {
    show_compare: {
      definition: {
        title: 'Show compare',
        description: 'Show the options from a running `show-element compare` page in the chat, as pictures the person can pick from, with a note and a link to the live page. '
          + 'Pass the API URL the command printed. Their answer arrives as their next message and on the compare command\'s stdout.',
        inputSchema: apiInput,
        _meta: ui(),
      },
      async run({ api }) {
        const session = await readSession(api)
        // The view asks for the pictures as soon as it opens; start the browser while it loads.
        warmBrowser()
        return {
          content: [{ type: 'text', text: 'The person now sees ' + (session.question ? '"' + session.question + '" with ' : '') + 'options '
            + session.variants.map(({ id }) => id).join(', ') + ' in the chat, as pictures with their captions and a link to the live page at ' + session.previewUrl + '. '
            + 'Don\'t list the options or repeat the captions: say one line at most, then end your turn. Their answer arrives as their next message, like "Go with B: <note>".' }],
          structuredContent: {
            api,
            previewUrl: session.previewUrl,
            round: session.round,
            question: session.question,
            variants: session.variants.map(({ id, caption }) => ({ id, caption })),
          },
        }
      },
    },
    compare_pictures: {
      definition: {
        description: 'Pictures of each option on the compare page in the chat\'s theme, for the options view.',
        inputSchema: { type: 'object', properties: { api: { type: 'string' }, theme: { enum: ['light', 'dark'] } }, required: ['api'] },
        _meta: ui(['app']),
      },
      async run({ api, theme }) {
        const session = await readSession(api)
        const pictures = await captureOptions(session.previewUrl, session.variants.map(({ id }) => id), theme === 'dark' ? 'dark' : 'light')
        return {
          content: [{ type: 'text', text: 'Took ' + Object.keys(pictures).length + ' pictures.' }],
          structuredContent: {
            scale: pictureScale,
            pictures: Object.fromEntries(Object.entries(pictures).map(([id, png]) => [id, 'data:image/png;base64,' + png])),
          },
        }
      },
    },
    send_choice: {
      definition: {
        description: 'Record the answer given in the options view on the compare session.',
        inputSchema: {
          type: 'object',
          properties: { api: { type: 'string' }, go: { type: ['string', 'null'] }, comment: { type: 'string' }, round: { type: 'integer' } },
          required: ['api', 'go', 'comment'],
        },
        _meta: ui(['app']),
      },
      async run({ api, go, comment, round }) {
        const res = await reach(api + '/choice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ go, comment, round }) })
        if (res.status === 409) {
          const { error } = await res.json()
          return { content: [{ type: 'text', text: error }], structuredContent: { conflict: error } }
        }
        if (!res.ok) throw new Error(((await res.json().catch(() => null)) as Json | null)?.error ?? 'The session answered ' + res.status + '.')
        return { content: [{ type: 'text', text: 'Recorded.' }] }
      },
    },
    await_choice: {
      definition: {
        description: 'The answer given on the live compare page, waiting up to `wait` seconds for one.',
        inputSchema: { type: 'object', properties: { api: { type: 'string' }, wait: { type: 'number' } }, required: ['api'] },
        _meta: ui(['app']),
      },
      async run({ api, wait }) {
        // Short of the time chat apps give a tool call.
        const seconds = Math.min(Math.max(Number(wait) || 0, 0), 50)
        const res = await reach(api + '/choice' + (seconds ? '?wait=' + seconds : ''))
        const choice = res.status === 200 ? await res.json() : null
        return { content: [{ type: 'text', text: JSON.stringify(choice) }], structuredContent: { choice } }
      },
    },
  }

  async function handle(method: string, params: Json): Promise<Json> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0],
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'show-element', title: 'Element.show', version },
        }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: Object.entries(tools).map(([name, tool]) => ({ name, ...tool.definition })) }
      case 'tools/call': {
        const tool = tools[params.name]
        if (!tool) throw Object.assign(new Error('Unknown tool ' + params.name + '.'), { code: -32602 })
        try {
          const args = params.arguments ?? {}
          return await tool.run({ ...args, api: sessionApi(args.api) })
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
        }
      }
      case 'resources/list':
        return { resources: [{ uri: viewUri, name: 'Element.show options', mimeType: viewMime }] }
      case 'resources/templates/list':
        return { resourceTemplates: [{ uriTemplate: 'ui://show-element/{name}', name: 'Element.show options', mimeType: viewMime }] }
      case 'resources/read':
        if (typeof params.uri !== 'string' || !params.uri.startsWith('ui://show-element/')) {
          throw Object.assign(new Error('Unknown resource ' + params.uri + '.'), { code: -32002 })
        }
        return { contents: [{ uri: params.uri, mimeType: viewMime, text: html, _meta: { ui: { prefersBorder: false } } }] }
      default:
        throw Object.assign(new Error('Method not found: ' + method), { code: -32601 })
    }
  }

  const write = (message: Json) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const stop = () => closeBrowser().finally(() => process.exit(0))
  onExitSignals(stop)
  const lines = createInterface({ input: process.stdin })
  // The chat app closes stdin when it lets go of the server.
  lines.on('close', stop)
  lines.on('line', async (line) => {
    if (!line.trim()) return
    let message: Json
    try {
      message = JSON.parse(line)
    } catch {
      return write({ id: null, error: { code: -32700, message: 'Parse error' } })
    }
    // Notifications (no id) need no answer.
    if (message.id === undefined || message.id === null) return
    try {
      write({ id: message.id, result: await handle(message.method, message.params ?? {}) })
    } catch (error) {
      write({ id: message.id, error: { code: (error as { code?: number }).code ?? -32603, message: (error as Error).message } })
    }
  })
  console.error('element: MCP server ready on stdio')
}
