# React Redux in Vite and Next.js

## Automatic store discovery

The [Vite template](https://github.com/reduxjs/redux-templates/tree/37f05cfd6e9ec235c202e816e083aeee578135bb/packages/vite-template-redux) exports a singleton. The [Next.js example](https://github.com/vercel/next.js/tree/2868c3a13eca1a71dd1d5e28848c0a9bf2151509/examples/with-redux) exports a factory. Both used React Redux 9.3.1 and Redux Toolkit 2.16.0. The Next.js checkout resolved Next 16.5.2 and React 18.3.1. These are standalone directory previews.

| Example | Before discovery | Automatic discovery |
| --- | --- | --- |
| Vite | 3 missing-context errors | 3 painted, 0 errors |
| Next.js | 3 painted, 1 empty, 4 missing-context errors | 7 painted, 1 empty, 0 errors |

We reran both pinned checkouts before and after adding discovery without flags, sample files or source edits. In both, clicking **Increment value** changed 0 to 1 and a second isolated preview still started at 0. The browser blocked external traffic. Both directory audits recorded zero frame reloads with discovery enabled. A subsequent run with automatic sample props painted all 8 Next.js previews. The eighth was StoreProvider displaying only “Sample content” as its child. The table isolates store discovery alone.

Element inspects conventional store files only when React Redux and Redux Toolkit are declared and installed. It recognizes named `store` and synchronous `makeStore` exports built with `configureStore`, preferring the singleton when the module exports both. If multiple candidate files exist or the factory requires arguments, use an explicit store flag or a project wrapper. The browser loads the store on a missing React Redux context error. Store initialization and component effects run as in the app, including any network calls.

## Explicit store flags

The earlier explicit flag checks reached the same visible counts. The empty entry was StoreProvider without children. A separate Chromium check clicked **Increment value** and verified 1 in the original preview and 0 in a second preview. For the quotes check, the browser intercepted requests to dummyjson.com and returned one fictional quote containing the requested limit. Changing the selector from 10 to 5 changed the quote in both apps. The flag alone does not seed query data. Pixel checks with the network blocked can count an API error screen as painted.

For the Vite checkout described below, start the directory with the following command instead of creating a wrapper.

```sh
node "$root/bin/show-element.mjs" . --port 5290 --no-open --providers 'redux=src/app/store.ts#store'
```

For Next.js, copy the linked example at the pinned revision outside the monorepo, run `npm install --ignore-scripts --no-audit --no-fund` there, and use the command below. Stop the first server before reusing its port.

```sh
node "$root/bin/show-element.mjs" . --port 5290 --no-open --providers 'redux=lib/store.ts#makeStore'
```

From the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5290 --pixels`. Remove the `--providers` option and restart to test automatic discovery.

## Vite with seeded query data

[Redux's official Vite template at 37f05cf](https://github.com/reduxjs/redux-templates/tree/37f05cfd6e9ec235c202e816e083aeee578135bb/packages/vite-template-redux) uses CSS Modules, SVG imports, a counter and an RTK Query API. The standalone preview used the template's React 19.3.1, React Redux 9.3.1 and Redux Toolkit 2.16.0. The app depends on Vite 8.4.4. This run did not attach to its Vite server.

| Configuration | App | Counter | Quotes |
| --- | --- | --- | --- |
| Before automatic discovery | Missing Redux context | Missing Redux context | Missing Redux context |
| Store provider and seeded query cache | Visible | Visible | Visible |

All three failures came from the same missing provider. A generic empty store would leave the selectors without their state. The preview uses the actual app store and supplies one fictional quote for each selectable query key. In Chromium, App showed **Preview 10**, clicking **Increment value** changed the counter to 1, and selecting **5** showed **Preview 5**. The browser made zero external HTTP requests during that check.

### Reproduce the seeded setup

From the Element checkout run the following in a shell.

```sh
root=$PWD
work=$(mktemp -d)
git clone https://github.com/reduxjs/redux-templates.git "$work/templates"
git -C "$work/templates" checkout 37f05cfd6e9ec235c202e816e083aeee578135bb
cp -R "$work/templates/packages/vite-template-redux" "$work/app"
cd "$work/app"
npm install --ignore-scripts --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5274 --no-open
```

From a second shell in the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5274/__show_element__/ --pixels`. The automatic preview can display an API error when requests are blocked. Stop the preview, add this `element.config.tsx` to the copied app, restart the preview and run the same audit. The template uses dependency ranges, so later installs may differ.

```tsx
import { Provider } from 'react-redux'
import { store } from './src/app/store'
import { quotesApiSlice as api } from './src/features/quotes/quotesApiSlice'

store.dispatch(api.util.upsertQueryEntries([5, 10, 20, 30].map(arg => ({
  endpointName: 'getQuotes' as const, arg,
  value: { quotes: [{ id: 1, quote: 'Preview ' + arg, author: 'Example' }],
    total: 1, skip: 0, limit: arg }
}))))

export default {
  wrapper: ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>
}
```

This fixture seeds only the four keys used by the selector. It does not test the remote API or any mutations.
