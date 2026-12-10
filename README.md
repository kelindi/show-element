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

Use the floating menu to edit props, switch exports, and adjust theme, width, layout, or grid live. To wrap previews in app providers, add a project-root `element.config.tsx` that default-exports `{ wrapper }`.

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
