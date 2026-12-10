---
name: preview-component
description: Open a React component on its own page, in the exact state you need, with the project's own build and styles, and drive its props and stage live. Use when you build or change a React component or page and want to show it to the person or check it yourself, especially a state that's hard to reach in the running app (empty, loading, error, long text, logged out, dark mode).
---

# Preview a component with Element

When you build or change a component, show it on its own page instead of asking the person to click through the
app to find it. Element renders the file with the project's own build, styles and React, in whatever state you set,
and the page follows your edits as you save.

## 1. Open it

```sh
npx show-element src/components/Invoice.tsx --export Invoice --props '{"status":"overdue","total":1240}'
```

- In a Vite project, the app's dev server must be running (Element attaches to it); other projects need nothing.
- It keeps running and prints two URLs: `Preview <url>` (or `Element <url>`), the page, and `API <url>`, for
  changing it live. Run it in the background. Stopping the process cleans up.
- `--open` opens the person's browser. If your environment has its own browser or preview pane, leave it off and
  open the URL there.
- Without `--export`, Element shows the default export, or the file's only component. A file with several
  components and no default opens on a list of them; pass `--export` to skip it.
- Props are JSON, so functions can't be passed: leave callbacks out.
- A component that needs a provider (theme, router, query client, i18n) needs a project-root `element.config.tsx`
  that default-exports `{ wrapper }`, a component that wraps `children` in those providers. The preview tells you
  which provider is missing.
- Pages and route files start full size; components start centered. `--layout centered|padded|full` and
  `--theme light|dark` change that.

## 2. Put it in the state that matters

Change the running preview through the API URL instead of restarting. Send JSON:

```sh
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"props":{"status":"paid"}}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"unsetProps":["total"]}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"export":"InvoiceRow"}'
curl -s -X PATCH "$API" -H 'Content-Type: application/json' -d '{"stage":{"theme":"dark","layout":"padded"}}'
curl -s -X POST "$API/reset"   # remount with the current props: mount effects and entrances run again
curl -s "$API"                 # what is showing now
```

- `props` merges into the current props; `unsetProps` removes them.
- The page updates in place, so the person sees each change as you make it.
- Saving the component file updates the preview too. There's no need to run the command again.

## 3. Look before you say it's done

- If you can see web pages (a browser tool, screenshots), open the preview URL and check it yourself before
  pointing the person at it.
- When the component can't render, the page says what failed and where, with the code frame: a crash, a
  missing provider, props it needs, a file that doesn't compile, an import that isn't there. Fix it and save;
  the preview comes back on its own.
- Give the person the URL in one line and say which state it's showing.

When there is more than one reasonable way to build it, show the options side by side and let the person pick
with the compare-variants skill instead.
