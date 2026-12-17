---
name: preview-component
description: Open a React component on its own page, in the exact state you need, with the project's own build and styles, and drive its props and stage live. Use when you build or change a React component or page and want to show it to the person or check it yourself, especially a state that's hard to reach in the running app (empty, loading, error, long text, logged out, dark mode).
---

# Preview a component with Element

When you build or change a component, show it on its own page instead of asking the person to click through the
app to find it. Element renders the file with the project's own build, styles and React, in whatever state you set,
and the page follows your edits as you save.

## 1. Open it

Run from the app package, even in a monorepo. Start with the component itself and realistic sample props.
Let Element try its built-in providers before writing any configuration. It can find local context
providers, Redux Toolkit stores and translation catalogs. Check the resulting data before adding a wrapper.

For browsing a project, run `npx --yes show-element@latest . --no-open` and open the printed URL.
Directory previews supply editable examples for required typed data. Use **Props → Undo samples** to
remove them. Directory mode starts its own server and has no session API. Use a file for live API edits.

```sh
npx --yes show-element@latest src/components/Invoice.tsx --export Invoice --props '{"status":"overdue","total":1240}'
```

- In a Vite project, the app's dev server must be running (Element attaches to it); other projects need nothing.
- It keeps running and prints two URLs: `Preview <url>` (or `Element <url>`), the page, and `API <url>`, for
  changing it live. Run it in the background. Stopping the process cleans up.
- `--open` opens the person's browser. If your environment has its own browser or preview pane, leave it off and
  open the URL there.
- In terminal-browser, leave the viewport matched to the pane. Use Element's Stage controls to change
  preview width. A fixed landscape viewport can stretch the whole page in a tall split.
- Without `--export`, Element shows the default export, or the file's only component. A file with several
  components and no default opens on a list of them; pass `--export` to skip it.
- Props are JSON. For required callbacks or JSX, pass them in a small preview component in `.element/scratch/`.
- Pages and route files start full size; components start centered. `--layout centered|padded|full` and
  `--theme light|dark` change that.

## 2. Put it in the state that matters

For NextAuth or Clerk React, use `--auth signed-in`, `signed-out`, or `loading`. Add `--auth-context @my-app/auth` if the app
exports its own `AuthContext`. Switch states in the Auth menu. Use fictional sessions only.
Clerk recovery starts signed out. Its account UI is simulated. Check the actual content after switching roles.

If a component still needs data, pass `--mocks fixtures/routes.json` with entries such as
`{"GET /api/me":{"json":{"name":"Sam"}},"GET /sample.webm":{"file":"sample.webm"}}`.
Keep media beside the manifest. To vary a response by Auth, use a route such as
`{"GET /api/me":{"byAuth":{"signed-in":{"json":{"name":"Sam"}},"default":{"status":401,"json":null}}}}`.
This reloads the component frame on auth changes. Use a default for unlisted roles.
Other requests can still reach real services.

Change the running preview through the API URL instead of restarting. Send JSON:

```sh
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"props":{"status":"paid"}}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"unsetProps":["total"]}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"export":"InvoiceRow"}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"stage":{"theme":"dark","layout":"padded"}}'
curl -s -X POST "$API/reset"   # remount with the current props: mount effects and entrances run again
curl -s "$API"                 # what is showing now
curl -s "$API/render"          # latest render report from the open preview
```

- `props` merges into the current props; `unsetProps` removes them.
- The page updates in place, so the person sees each change as you make it.
- Saving the component file updates the preview too. There's no need to run the command again.

## 3. Look before you say it's done

- Open the URL in a browser. Check `$API/render` for the current revision. `pending` needs a browser
  viewing the page, `error` includes a title and message, and `rendered` means React rendered the preview.
  Check `providers` for fallbacks. Element can supply a signed-out NextAuth session and a React Query
  client with queries disabled by default. Inspect the frame for the requested content when possible.
- If it fails, read the error panel and CLI output. Check the export, props and import paths first.
  Fix the preview inputs, then check the render again.
- For missing context, look at the app's `element.config.*`, tests, stories and app providers. Reuse the
  smallest relevant provider with local fixture data. For a provider that only needs children and is
  safe to run locally, try `--providers src/contexts/Theme.tsx` or
  `--providers 'ThemeProvider=src/theme.tsx#default'` when a hook names the missing provider. Avoid live credentials, writes and app startup code.
  Keep one-off fixes in the scratch component. For shared setup, preserve existing config and extend its
  wrapper. A new app-root `element.config.tsx` default-exports `{ wrapper }`, where `wrapper` renders
  `children` inside the providers. Restart Element after adding a new config file.
- Give the person the URL and the state in one line. Mention any stand-ins or anything you couldn't verify.

When there is more than one reasonable way to build it, show the options side by side and let the person pick
with the compare-variants skill instead.
