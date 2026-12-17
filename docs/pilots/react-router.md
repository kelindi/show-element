# React Router 8 pilot

[Official examples at 60e61f6](https://github.com/remix-run/react-router-examples/tree/60e61f64cc96566f02361ccd0109d6c894f32324) · React Router 8.0.0 · Node 24.24.0 · standalone Chromium previews

**Declarative navigation works in the basic example.** Before the change, App failed with a missing Router error from useRoutes. With Element's MemoryRouter fallback and no project edits, the preview displayed Basic Example. Clicking About and then Home displayed the matching headings.

| Project | Discovered exports | Intended content | Router 404 | Render errors |
| --- | ---: | ---: | ---: | ---: |
| basic | 1 | 1 | 0 | 0 |
| data-router | 9 | 1 | 1 | 7 |
| notes | 5 | 1 | 1 | 3 |
| Total | 15 | 3 | 2 | 10 |

The initial run before adding the fallback had 2 intended outputs, 2 router 404s and 11 errors. The two existing successes were the loading fallback and the static Notes label. Browser inspection caught two false positives from the pixel check. Both apps create their own browser router, which sees the preview URL and displays “Unexpected Application Error! 404 Not Found”. Check expected headings after every audit. Route components calling useLoaderData, useNavigation, useFetcher or useRouteError need a data router. A plain MemoryRouter cannot supply those values.

## Follow-up without fixtures

On the same revision, Element now supplies an idle data router for missing navigation, fetcher and form context. The baseline above remains the comparison run. The new pass had 5 complete previews, 1 partial, 2 app-level 404 screens and 7 errors across the same 15 targets.

NewNote showed Title, Content and Save. Chromium filled both fields. Submitting the isolated form showed a 405 without making a POST request. Layout displayed the correct heading and all four navigation links. TodoItem displayed Delete but still needed a record to show its title. This partial row and the two app-level 404 screens all passed the pixel test. The [combined fixtures](react-router-roots.md) still produced all 15 intended previews.

## Repeat the audit

From the Element checkout with dependencies and Playwright Chromium installed, use a temporary clone. Each example has its own lockfile. Run one server at a time.

```sh
root="$PWD"
work=$(mktemp -d)
git clone https://github.com/remix-run/react-router-examples "$work/examples"
git -C "$work/examples" checkout --detach 60e61f64cc96566f02361ccd0109d6c894f32324
for example in basic data-router notes; do
  (cd "$work/examples/$example" && npm ci --ignore-scripts --no-audit --no-fund)
done
# Repeat with data-router and notes, stopping the previous server first.
cd "$work/examples/basic"
node "$root/bin/show-element.mjs" . --port 5273 --no-open
```

In a second terminal from the Element checkout, run the following for each example. Inspect the URLs in the results and try the navigation described above.

```sh
node test/render-audit.mjs http://127.0.0.1:5273 --pixels
```

## Isolate missing route data

The [built-in loader fixture](react-router-data.md) now covers this example without custom wrapper code. The original wrapper experiment below documents the baseline.

In a disposable copy of notes, this `element.config.tsx` supplied synthetic loader data for the standalone directory preview. Restart Element and repeat the audit. The three failing route previews now displayed the new-note form, the Draft title with Sample text and Delete, and a Notes! list with Draft. The static Notes label stayed visible. The app entry still showed the 404. This probe only checks initial rendering. It does not exercise form actions, navigation or persistence.

```tsx
import React from "react"
import { createMemoryRouter, RouterProvider } from "react-router"

function Wrapper({ children }) {
  const path = new URL(parent.location.href).searchParams.get("path")
  const data = path === "src/routes/root.jsx"
    ? [{ id: "1", title: "Draft" }]
    : { title: "Draft", content: "Sample text" }
  const router = React.useMemo(() => createMemoryRouter(
    [{ path: "/", id: "preview", element: children }],
    { hydrationData: { loaderData: { preview: data } } }
  ), [children])
  React.useEffect(() => () => router.dispose(), [router])
  return path === "src/app.jsx" ? children : <RouterProvider router={router} />
}
export default { wrapper: Wrapper }
```

The fixture reads the same-origin parent URL to select the directory entry. It is specific to this example. A reusable data-router test should supply the route and loader values explicitly and verify the visible record.
