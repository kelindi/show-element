# React Router data routes

The [official React Router 8 examples at 60e61f6](https://github.com/remix-run/react-router-examples/tree/60e61f64cc96566f02361ccd0109d6c894f32324) let us separate missing data from a missing router. For standalone previews, a preset can supply a single in-memory route. No project wrapper or application source changes are required.

```json
{
  "$showElementRoute": "/todos/7",
  "$showElementRouter": { "path": "/todos/:id", "loaderData": "Draft" }
}
```

This is a props object for the Todo export. The optional path pattern defaults to a catch-all and the initial location defaults to `/`. Supply `loaderData` even for a form that only needs a router. Use `null` if the route does not read data. A route pattern should match the initial location. The project must supply `createMemoryRouter`, `RouterProvider` and `useRouteError` from React Router or React Router DOM. The example used React Router 8.0.0.

The fixture hydrates one route with ID `preview`. It does not register the app's handlers or create a nested route tree. Component imports and effects still run. Do not combine it with an existing router wrapper. Changing the location or loader fixture resets the preview route. Ordinary prop edits preserve local state.

To preview an error boundary, use `{"$showElementRouter":{"error":"Synthetic route error"}}` instead of loader data. The boundary receives an Error through `useRouteError()`. If the boundary itself throws, Element still shows the failure.

For an object loader result, add `deferred` alongside `loaderData`. Each deferred field becomes a settled Promise. Use either `{"resolves":value}` with any JSON value or `{"rejects":"message"}` for a rejected Error. Keep field names distinct from the immediate loader fields. This exercises fulfilled and rejected content without simulating network timing.

## Results

| Example | Original baseline before idle-router recovery | With fixtures |
| --- | ---: | ---: |
| basic | 1/1 | 1/1, unchanged |
| notes | 1/5 | 4/5 |
| data-router | 1/9 | 8/9 |

For the latest no-setup results see the [idle-router follow-up](react-router.md#follow-up-without-fixtures). The original counts come from the [baseline audit](react-router.md). With child route fixtures alone, both apps still render a 404 for their top-level browser router. The [app root fixtures](react-router-roots.md) cover these two cases. DeferredPage displayed the two immediate values, four fulfilled values and the expected rejection message. TodosBoundary displayed the exact synthetic route error. The configured data-router checks covered the layout heading, static fallback, Home date, todo list, Draft item and the detail route showing both ID 7 and Draft.

In Chromium with external traffic blocked, Notes displayed Draft and Sample text. Editing the JSON changed the heading to Updated in place. Supplying null instead of the record surfaced the component's TypeError. The list showed Draft, and the new-note form accepted typed text. An additional instrumented component using the same installed library retained its counter across a label edit. A deliberate exception in an error boundary reached Element, and switching to a fulfilled promise restored the preview. Submitting its form displayed a 405 message, with zero app loader and action calls.

## Repeat

Use the [baseline checkout and install commands](react-router.md#repeat-the-audit). Save each fixture outside the project, start one server at a time from the corresponding example directory, and stop it before switching projects.

```sh
node "$root/bin/show-element.mjs" . --no-open --port 5281 --samples "$work/notes.json"
```

Replace `notes.json` with `data.json` for data-router. From the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5281 --pixels`. Inspect the text in each frame because the two 404s also paint.

### notes.json

```json
{
  "autoFill": [
    "src/routes/note.jsx",
    "src/routes/new.jsx",
    "src/routes/root.jsx"
  ],
  "presets": {
    "src/routes/note.jsx": {
      "default": {
        "$showElementRouter": {
          "loaderData": {
            "title": "Draft",
            "content": "Sample text"
          }
        }
      }
    },
    "src/routes/new.jsx": {
      "default": { "$showElementRouter": { "loaderData": null } }
    },
    "src/routes/root.jsx": {
      "default": {
        "$showElementRouter": {
          "loaderData": [
            {
              "id": "1",
              "title": "Draft"
            }
          ]
        }
      }
    }
  }
}
```

### data.json

```json
{
  "autoFill": [
    "src/app.tsx"
  ],
  "presets": {
    "src/app.tsx": {
      "TodosBoundary": { "$showElementRouter": { "error": "Synthetic route error" } },
      "DeferredPage": {
        "$showElementRouter": {
          "loaderData": { "critical1": "First", "critical2": "Second" },
          "deferred": {
            "lazyResolved": { "resolves": "Instant" },
            "lazy1": { "resolves": "One" },
            "lazy2": { "resolves": "Two" },
            "lazy3": { "resolves": "Three" },
            "lazyError": { "rejects": "Synthetic deferred error" }
          }
        }
      },
      "Home": {
        "$showElementRouter": {
          "loaderData": {
            "date": "2026-01-01"
          }
        }
      },
      "Layout": { "$showElementRouter": { "loaderData": null } },
      "TodosList": {
        "$showElementRouter": {
          "loaderData": {
            "7": "Draft"
          }
        }
      },
      "Todo": {
        "$showElementRouter": {
          "path": "/todos/:id",
          "loaderData": "Draft"
        },
        "$showElementRoute": "/todos/7"
      },
      "TodoItem": {
        "id": "7",
        "todo": "Draft",
        "$showElementRouter": {
          "loaderData": null
        }
      }
    }
  }
}
```
