# Element.show

Every React component in your project on its own page, in any state, with no app to run — for you and your coding agent.

Node.js 22+ · React 18 & 19 · [element.show](https://element.show) · [GitHub](https://github.com/kelindi/show-element)

## Quick start

```sh
# Browse every component in the current project
npx show-element

# Preview one file (add --open to launch your browser)
npx show-element src/Button.tsx --props '{"children":"Save"}' --open
```

Or install it locally: `npm install -D show-element`.

Use the floating menu to edit props, switch exports, and adjust theme, width, layout, or grid live.

## Providers

When a hook reports a missing provider, Element retries with the project's installed library. NextAuth gets a signed-out session. TanStack React Query gets an empty client with automatic queries disabled by default. Explicit query options can override those defaults.

For a signed-in preview, seeded data, or custom contexts, add an `element.config.tsx` at the app root. Your providers take precedence. For example, to preview a signed-in user without contacting an auth server, pass fixture data through NextAuth's context.

```tsx
import { SessionContext } from 'next-auth/react'
import type { ReactNode } from 'react'

const session = { user: { name: 'Sam' }, expires: '2099-01-01T00:00:00Z' }

export default {
  wrapper: ({ children }: { children: ReactNode }) => (
    <SessionContext.Provider value={{ data: session, status: 'authenticated', update: async () => session }}>
      {children}
    </SessionContext.Provider>
  ),
}
```

## Frameworks

- **Vite:** Single-file and `compare` previews attach to your running dev server (pass `--server` or `--port` if needed); directory previews run standalone.
- **Next.js:** Previews App Router and Pages Router client components without running Next (`next/font`, `next/image`, `next/link`, `next/navigation`, `next/router`, CSS Modules, Tailwind, `NEXT_PUBLIC_*`, and SVGR). Async Server Components cannot be previewed directly.
- **TanStack Router & Start:** Previews components in a memory router and route files as pages through your app's router, with path params as props. Start file previews attach to your running dev server so server functions work.
- **Tailwind & plain React:** Runs a standalone preview server using your project's own React, `tsconfig`/`jsconfig` paths, PostCSS config, and global CSS.

## Compare & coding agents

`show-element compare` renders every component export of a file side by side so a person can try options live and pick one; the CLI prints their answer as JSON on stdout and exits.

```sh
npx show-element compare .element/scratch/checkout-cta.tsx --question "Which checkout button?"
# stdout:
# {"file":".element/scratch/checkout-cta.tsx","go":"B","comment":"but with A's headline","viewing":{"device":"desktop","theme":"light","state":null}}
```

Install the agent skills for Claude Code, Codex, Cursor, and other agents: `preview-component` opens what the agent builds in the state that matters, and `compare-variants` shows you options to pick from.

```sh
npx skills add kelindi/show-element
```

In chat apps that show MCP Apps views, such as Claude desktop, `show-element mcp` puts the options in the chat as pictures to pick from, with a link to the live page. It photographs them with your installed Chrome, Edge, Brave or Chromium.

```json
{ "mcpServers": { "show-element": { "command": "npx", "args": ["-y", "show-element", "mcp"] } } }
```

Each file preview also prints a local session `API` URL (`GET`, `PATCH`, `POST /reset`) for updating props, exports, or stage live.

For a single component, `GET <api>/render` returns the last browser report for the current revision. The status stays `pending` until a browser reports a result. A `rendered` status means React mounted the preview. Check the content if it depends on authentication or data. An `error` includes the title and message from the preview panel.

```json
{"revision":0,"status":"rendered","error":null,"providers":["SessionProvider"]}
```

## CLI options

| Option | Description |
| --- | --- |
| `--props <json>` | Initial props, e.g. `'{"label":"Save"}'` |
| `--export <name>` | Component export to preview |
| `--theme <mode>` | `system`, `light`, or `dark` |
| `--layout <mode>` | `centered`, `padded`, or `full` |
| `--port <n>` | Standalone port, or Vite dev server port to attach to |
| `--server <url>` | Running Vite dev server URL (including any base path) |
| `--open` / `--no-open` | Open or suppress the browser (`compare` and tree open by default) |

Run `show-element --help` for all flags (`--background`, `--grid`, `--question`, `--states`, `--keep`) and session API endpoints.

## License

[MIT](https://github.com/kelindi/show-element/blob/main/LICENSE)
