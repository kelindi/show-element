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

Use the floating menu to edit props, switch exports, and adjust theme, width, layout, or grid live. Press `R` or choose Remount to reset component state while keeping the current props. If an import stalls or fails, Remount retries it by reloading just the preview frame.

In a narrow pane, choose a width in Stage to test a wider layout. A 1024 px preview still runs its media queries at 1024 px. Element scales it uniformly to fit and shows the scale beside the width. Full width follows the pane.

When you open a directory without `--samples`, file tree previews start with editable examples for required typed records, lists and common display fields. Element can show one typed list item when it has enough information. It leaves optional fields, declared defaults and saved edits alone. Choose **Props → Undo samples** to remove unchanged examples. An empty samples file (`{}` passed via `--samples`) disables these automatic prop examples across the directory. Single-file sessions and comparisons keep their existing inputs.

In **Props**, choose **Fill samples** to try editable examples for missing required fields. Element uses declared types for text, numbers, booleans, literal choices, arrays and nested objects. Required visibility flags such as `isOpen` and `showModal` start enabled so a dialog can appear. For object unions, Element samples one branch at a time. It skips optional fields, defaults, values you already set and unrecognized types. Object samples are limited to three levels and 64 nested fields per component. **Undo samples** removes the unchanged examples and keeps your edits. Filling samples uses the same preview and session as a manual edit.

To reuse synthetic data across previews, run `npx show-element . --samples examples.json`. The file can supply shared values and exact project-relative overrides.

```json
{
  "props": { "book": { "title": "Dune", "authors": ["Frank Herbert"] } },
  "files": { "src/EmptyShelf.tsx": { "book": { "title": "Untitled", "authors": [] } } }
}
```

Choose **Fill samples** to use matching required props. To apply them before the first render in the directory tree, include `"autoFill": ["src/EmptyShelf.tsx"]` in the JSON at the same level as `"files"`. Only listed files opt in. Undo and Clear stay effective on reload in the same tab. Single-file previews with a Props panel still use **Fill samples**. File entries replace the entire shared value for that prop. Existing edits, optional props and defaults stay untouched. Use only synthetic values. The preview receives the shared data and the current file’s overrides. Edits to `props`, `files` and `presets` refresh generated values in open previews. With `autoFill`, directory previews and comparisons also follow changes to required props in the component and its imported types, even when the Props panel is closed. Element keeps manual changes and unfinished JSON drafts, and uses the last valid samples during incomplete saves. Restart Element after changing `autoFill`, `layouts`, `imports` or `embeds`. Changes to `auth` apply live in directory previews. Restart single-file sessions to change their starting role.

For components that need a parent width, add `"layouts": {"src/Progress.tsx": "padded"}` to the sample file. The layout applies to every export in that file. Use `centered`, `padded` or `full`. Full layout gives the root the frame height by default so children can use percentage heights. Project CSS can override this. An explicit `--layout` wins at startup. Reset stage restores the file’s layout.

For a specific export, `presets` can include optional props, fields with defaults and inputs that cannot be inferred. Use `default` for a default export. A preset takes precedence over generated samples and leaves existing edits alone. When a file has presets and is listed in `autoFill`, only exports with their own preset fill automatically.

```json
{
  "autoFill": ["src/Dialogs.tsx"],
  "presets": {
    "src/Dialogs.tsx": {
      "ConfirmDialog": { "open": true, "onDismiss": { "$showElement": "sample:noop" } }
    }
  }
}
```

A preset can reuse **Try inferred data** with `"profile": {"$showElement":"sample:inferred"}` or **Add sample item** with `"books": {"$showElement":"sample:item"}`. Element resolves these from the selected export’s current prop schema. If the example is unavailable, normal sample selection applies.

For components that require a live library instance, use `"form": {"$showElement":"sample:form"}` for React Hook Form or `"editor": {"$showElement":"sample:editor"}` for Plate. Element uses the project’s installed library, supplies its provider and shares the instance with the component. Both require the exact prop names shown. To start Plate with content, set `"editor":{"$showElement":{"plate":[{"type":"p","children":[{"text":"Meeting notes"}]}]}}`. Changing the document resets the editor. Other prop edits preserve its state.

For a React Hook Form Controller render prop, use `"render":{"$showElement":"sample:form-input"}` with a field name and `"form":{"$showElement":"sample:form"}`. This supplies an editable text input wired to the field. See the [shadcn/ui check](docs/pilots/ui-library.md).

The explicit `sample:noop` callback does nothing and returns `undefined`. It can stand in for an event handler that a preview calls on mount. Element never infers this callback automatically.

Element follows local render functions wrapped with `memo` or `forwardRef`, including default exports. It reads direct project imports such as `lazy(() => import('./Card'))` and `dynamic(() => import('./Card'))` without running the loader during prop discovery. For a top-level union of prop objects it uses the first non-null branch.

Element reads `ComponentProps<typeof Child>`, `ComponentPropsWithRef` and `ComponentPropsWithoutRef` from typed local components and direct project imports, including uses inside `Pick` and `Omit`. It also reads callable wrappers like `type View<P> = { (props: P): ReactNode }`. It follows indexed types such as `Library['books'][number]` and `NonNullable<Library['location']>`. For an empty list of typed objects, choose **Add sample item** next to that prop to preview one editable row. The button disappears once the list contains data.

For required props with an unknown shape, **Try inferred data** offers an editable guess based on direct reads such as `customer.profile.name` or `customer.tags.map(...)`. Each guess is opt-in, leaves supplied values alone, and can be removed with **Undo samples**. It may miss fields read in other functions.

For required top-level props that need runtime values, **Fill samples** can supply React elements, placeholder components, refs, empty maps and sets, render functions, predicates and label getters. Use each prop’s switch to turn its stand-in on or off. Predicates return false. Label getters use the input’s label, name, ID or value. Event handlers and arbitrary functions are left alone.

A numeric `MotionValue` imported from `framer-motion` or `motion/react` uses the installed library’s motion value starting at zero. For a Radix UI `as: typeof DropdownMenu` prop, the preview supplies the dropdown module inside an open menu. These examples are loaded on demand.

The preview reserves single-key JSON records such as `{"$showElement":"sample:ref"}` for these values. Supported names after `sample:` are `ref`, `map`, `set`, `component`, `element`, `render`, `predicate`, `label`, `motion`, `dropdown`, `form`, `editor` and `noop`. Nested records, additional keys and unknown names remain plain data by default.

Use `{"$showElement":{"date":"2026-01-15T12:00:00Z"}}` for a JavaScript Date. The value can also be an epoch timestamp in milliseconds. Ordinary strings stay strings. Date markers work in nested runtime samples, query cache data and offline tRPC initial data. JSON responses serialize dates to ISO strings. Invalid dates leave the marker unchanged.

Wrap one prop in `{"$showElement":{"object":{"byId":{"$showElement":"sample:map"}}}}` to supply nested runtime values. For a callback with a stable return value, use `{"$showElement":{"returns":{"items":[]}}}`. Both wrappers support nested arrays and callbacks. Samples that load project libraries (`motion`, `dropdown`, `form`, `editor`) only work as top-level props.
The frame recreates runtime values on remount, export or auth changes. It never evaluates code from props.

While **Props** is open, controls follow changes to the component and its named type imports. Element resolves relative paths, TypeScript path aliases and linked workspace sources, including up to six levels of relative re-exports. It checks up to 192 imports per component. Changes to a focused field’s control take effect when you leave the field. Editing a type does not clear prop overrides or a JSON draft.

Prop edits appear in your preview while Element saves them. Other tabs and the session API see confirmed values. If a save fails, the preview returns to the latest accepted value unless a newer edit is waiting.

In **Props → JSON**, Apply saves only fields you edited. Independent edits from another tab or an agent merge into nested objects. Arrays are treated as a single field. If both sides change the same field, the editor lists it before Apply keeps your version. **Discard draft** loads the latest props. If the preview changes during a save, review your draft and apply again.

If live updates disconnect, Element retries automatically. If a stream stalls before its first update, Element also requests a snapshot after one second. Choose Reconnect to retry immediately and fetch the latest session without refreshing the page. A rejected Add keeps the prop name and value in the form so you can try again.

## Reuse a preview server

Opening a file from the tree keeps the list beside the preview, or above it on a phone. Trees with more than 100 links start with folders collapsed. Click a folder or use the left and right arrows to close and open it. Use the double chevron above the filter to collapse or expand all folders. Element remembers the folders you open by hand in that tab. Opening a search result reveals its path temporarily. Search looks inside every folder. Use the up and down arrows to move between matches and folded folders. From a row, Home and End jump to the first and last rows, and Escape clears the search and returns focus to the filter. Clearing the filter restores your layout and keeps the selected path open. The directory and sidebar update when you add, rename or remove files and component exports. Unchanged rows keep keyboard focus during edits, even when the list is filtered. The sidebar remembers its filter and scroll position when you switch files. Use **Show current file** in the sidebar header to find the active preview inside a collapsed or filtered tree. The file stays visible alongside search results until you edit the query or switch previews. Enter in the search field still opens the first match. Press `S` to hide or show it. Press `/` in the preview toolbar or sidebar to focus the filter, even when the list is hidden. Choosing another file from the project tree opens the list again.

Element scans JSX, TSX and JavaScript files in batches, including components beyond the first 2,000 files. Editing component exports reuses the existing folder structure. In `.js` files, the tree looks for exported components that return JSX or call React’s `createElement`, including local aliases and wrappers such as `memo`. A file that only returns text can still be opened directly.

Search by file path, component name or a local export alias. For example, if `index.ts` contains `export { default as Avatar } from "./Photo"`, searching for Avatar finds the original Photo component. Element follows relative re-exports in `.js` and `.ts` files within the scanned tree without loading them or adding a second preview. Ambiguous targets, external packages and type-only exports are skipped.

The tree skips React context objects, Next.js document defaults and typed Next.js API route handlers. Named UI components in the same files stay discoverable. You can still open the file directly.

On a circular import initialization error, the standalone preview checks Vite’s static import graph for another entry into the same cycle. It can retry the frame once and reuse that order for related files. A retry reruns module initialization. Dynamic imports are excluded from the search. [Online Go](docs/pilots/large-vite.md) exercises this with a registry of class components.

In a directory preview, the sidebar stays open as you switch files. Each file gets a fresh preview frame so styles, effects and globals stay isolated. Switching exports in the same file reuses the frame and remounts the selected component with its own props. Back and Forward restore selections made in the sidebar, the preview’s export list and the controls menu. If you choose an export while another file is loading, the new choice cancels that file request. Cmd-click or Ctrl-click an export link to open a separate tab with its own sidebar. Links into CLI-managed sessions use normal browser navigation.

The sidebar retries an interrupted initial load automatically and keeps any filter you typed. If a file selection fails during a save or restart, the previous preview stays mounted. Use **Retry** to open the selected file again. If the preview document fails or takes longer than eight seconds to start, **Retry preview** reloads only the affected frame with the current props and mock account. This also works after a failed account switch in a comparison. Slow previews can still finish on their own.

If the current component disappears from the open sidebar, Element checks whether the file still exists. For a verified rename, **Open** follows the new path and copies saved props and JSON drafts for each export that has no saved state at the destination. The previous path keeps its edits. Element looks for the file across the project’s component index, including when a whole folder moves. While the preview is connected, Vite updates the file identity after an editor replaces the file on save. Copies, moves across filesystems and changes made while disconnected can prevent a match. You can always select the new file manually.

When browsing the tree, applied props, unfinished JSON drafts and Undo samples are remembered separately for each file and export. They survive navigation and reloads in the same tab while the server is running, provided session storage is available. If storage is blocked or full, edits and mock account choices stay in memory as you switch files in the sidebar. Element retries failed saves when leaving the page. Reloading or leaving the preview can lose those edits if storage remains unavailable. Drafts stay unapplied until you choose **Apply**. Use **Clear** for applied props and **Discard draft** for pending JSON. Previews with a session API continue to use that session’s props.

For repeated previews in the same project, leave the directory server running. It prepares the renderer and global styles once. Open files in its tree, or run the second command in another terminal for a separate props session on the same origin.

```sh
npx show-element . --port 5190 --no-open
npx show-element src/Button.tsx --server http://127.0.0.1:5190 --props '{"children":"Save"}' --open
```

Keep both commands running while using the file preview. Stopping the second command removes its temporary preview and leaves the project server available. For app-specific Vite plugins or TanStack Start server functions, attach to the app's own dev server.

When you start a directory preview on a new explicit port, Element can reuse a private copy of the latest dependency bundle from another port in the same package. Vite checks the lockfile and configuration before using it. The ports keep separate caches so a rebuild in one preview leaves the other running. Element skips copying bundles larger than 80 MiB or 2,048 files.

### Checking render coverage from a source checkout

Start a standalone directory preview with the fixtures you want to test. In the Element checkout with Playwright Chromium installed, run the audit against its local URL.

```sh
node test/render-audit.mjs http://127.0.0.1:5202 --workers 3 > audit.jsonl
```

For a known screen, require expected text in the preview. This catches painted loading or error screens that never show the intended content.

```sh
node test/render-audit.mjs http://127.0.0.1:5202 --filter src/App.tsx --pixels --expect-text "Basic Example"
```

The audit checks every selected export for a case-sensitive substring of the frame's rendered text, collapsing whitespace. If the text never appears, the result is unconfirmed and the command exits nonzero. Use a fresh run when adding this check because rechecks skip previous successes. Text can appear offscreen, and matching it doesn't verify interactions.

To retry only empty, failed or unconfirmed previews after a fix, save the results to a new file.

```sh
node test/render-audit.mjs http://127.0.0.1:5202 --recheck audit.jsonl > retry.jsonl
```

To explore the results, build a self-contained HTML report. Omit `retry.jsonl` if you have only one run. Use the files from one project in chronological order. Later results replace earlier ones for the same file and export.

```sh
node test/render-report.mjs audit.jsonl retry.jsonl > coverage.html
```

Open `coverage.html` locally to search by file, export, provider or error, filter by result, or sort by slowest first. Preview links use the last local server address in the inputs. Empty components can be intentional. Element explains when a preview contains only CSS, a page title, a skipped script or no elements. In a single preview you can inspect the CSS or edit props. These explanations stay outside the frame and do not count as visible component output. Review the report before sharing because file paths and error details can contain private data.

Element looks up each file and export in the current tree. The server port can change between runs. Missing entries stay unconfirmed. For repeated entries in the input file, the last result wins.

Add `--filter src/forms/` to check a path substring. Each file or named export opens in a fresh Chromium page with a shared cache. Browser traffic is restricted to the preview port. Use trusted projects with synthetic data because the components and build plugins still run. The audit writes one JSON record per entry and prints counts and timings to stderr. Times measure navigation through the first render report. The audit then allows at least 750 ms for lazy imports and checks for uncaught exceptions and unhandled rejections during that window. Later interactions and delayed work can still fail. When Vite is already rebuilding dependencies, standalone previews give the active build up to 1.2 seconds to settle. Element retries a frame once if it detects conflicting React versions before mount or a dependency conflict during the first render. Check `retried` for Element retries and `reloads` for total preview document reloads, including Vite refreshes.

By default, `output` indicates text or a measurable element, including sample children. Add `--pixels` to check whether that content actually paints more than one color in the preview viewport. Two single-color captures at least 500 ms apart flag the result as `empty` for review. Screenshots stay in memory. Use the same option with `--recheck`. Empty results can be intentional for solid fills, hooks, closed dialogs or metadata. Errors and unconfirmed entries set a nonzero exit status. Inspect the reported URLs for visual correctness and interactions.

### Faster repeat launches with Tailwind 3.4

For standalone Next.js previews with Tailwind 3.4 first in PostCSS and default plugin options, you can reuse the first compiled stylesheet across CLI launches.

```sh
ELEMENT_TAILWIND_CACHE=1 npx show-element src/Button.tsx --open
```

Element stores generated CSS and dependency paths for reuse for up to an hour under `node_modules/.vite/show-element/styles`. It checks the stylesheet, compiler, configuration, environment and file metadata for tracked templates before reuse. It skips unsupported globs and symlinked template trees. Live edits still run through Tailwind.

Leave this off for plugins that depend on time, network data or untracked files. Omit the variable for a fresh compile or delete that directory to clear the cache.

### Previewing initially hidden UI

These optional keys go in the component's props or its export preset in `--samples`. Element consumes them before passing props to the component. Use fictional data. Opening a dialog or mounting a companion can trigger your app's normal effects.

| Key | Example and behavior |
| --- | --- |
| `$showElementRoute` | `"/search?q=notes#details"` supplies a local path, query and fragment to the standalone Next.js router shims. Only the fragment changes in the actual frame URL. Dynamic route params are not inferred. The head shim supports titles and passive metadata. |
| `$showElementRouter` | `{"path":"/notes/:id","loaderData":{"title":"Draft","content":"Sample text"}}` supplies one React Router data route. Set `$showElementRoute` to `"/notes/7"` for the location. The route pattern defaults to `*` and the location defaults to `/`. |
| `$showElementShortcut` | `{"key":"k","mod":true}` dispatches a key press on the preview body after mount. Use a lowercase letter or `/` with optional `mod` (Command or Control), `alt` and `shift`. Browser shortcuts requiring trusted events will not run. |
| `$showElementPlate` | `{"text":"Review this","link":true}` mounts PlateContent with selected text. Optional `link` and `markdown` load the project's Plate plugins. Set `select` to false to skip selection or set `containerId` to wrap the editable area. |
| `$showElementToast` | `"Changes saved"` sends a persistent message to the project's Sonner toaster and dismisses it on cleanup. |
| `$showElementRefBox` | `{"x":80,"y":64,"width":240,"height":110}` shows and positions a forwarded HTML element in pixels. Use `{"$showElement":"sample:root"}` for props or atom values expecting the frame's root element. |
| `$showElementMcp` | `{"input":{"city":"London"},"result":{"structuredContent":{"weather":"Sunny"}}}` supplies an MCP Apps handshake, input and result to the same-origin preview. The host rejects tool calls and resource requests. It does not block the component's own network requests. |

To test a parent that embeds another component, run the directory in standalone mode with `--samples samples.json`. Map an exact local iframe path to a project file and optionally an export (defaults to `default`). The child runs its own preset without the shell or session API. The child can send its usual ready message to the parent. This mapping only handles same-origin iframe navigation. Query strings do not select the export.

```json
{
  "embeds": { "/embed/chart": { "file": "src/Chart.tsx", "export": "Chart" } },
  "presets": { "src/Chart.tsx": { "Chart": { "values": [4, 9, 7] } } }
}
```

For a component that imports a native SDK, standalone previews can substitute a module for just one importing file. Use the exact project-relative importer path and the module specifier as written in the import, including any Vite alias. Define every export that file needs. Use `{"$showElement":{"resolves":{"name":"Demo"}}}` for an async function that returns a promise resolving to the sample object. Use `returns` for a synchronous function. Other files keep their original imports.

```json
{
  "imports": {
    "src/DesktopPanel.tsx": {
      "./platform": {
        "isDesktop": true,
        "getPermissions": { "$showElement": { "returns": { "camera": "denied" } } }
      }
    }
  }
}
```

For a hook that returns functions, wrap its return value in an explicit `object` marker. This creates one object per module, keeping callbacks stable across renders. For example, the following binding supplies a hook with a local async refresh function.

```json
{
  "useAccount": {
    "$showElement": {
      "returns": {
        "$showElement": {
          "object": {
            "loading": false,
            "refresh": { "$showElement": { "resolves": null } }
          }
        }
      }
    }
  }
}
```

Ordinary JSON objects keep their fields as data. Restart Element after editing import replacements. These replacements apply throughout the preview server to imports from that file. They do not isolate other callers, intercept network traffic or switch with auth state. In standalone Next.js previews, `next/script` with a URL leaves an inert `template[data-element-script]` marker for inspection without loading the script.

## Providers

If Chakra UI v3 reports a missing ChakraProvider, Element retries with the installed package’s defaultSystem. Register your own provider to use a project theme. See the [Chakra and Material UI checks](docs/pilots/mui-chakra.md).

When a hook reports a missing provider, Element retries with the project's installed library. NextAuth gets a signed-out session. In standalone Next.js previews with NextAuth v4, the default session GET endpoint starts signed out. TanStack React Query gets an empty client with automatic queries disabled by default. Explicit query options can override those defaults.

Element also recognizes missing Plate editor, dnd kit monitor, React Hook Form, React Flow, cmdk and Radix Dialog, Popover, Toast, Tabs, Select and Tooltip contexts when those packages are installed. These previews use an empty editor or form, a local drag context, or the matching Radix root. Dialog and popover previews start open in non-modal mode. The fallback depends on the library’s diagnostic and does not supply app-specific editor plugins or field data.

When a test helper registers Jest hooks during import, use `--skip-jest-hooks` in standalone mode to preview components that share the module. This skips `beforeEach`, `afterEach`, `beforeAll` and `afterAll` registrations from the installed `@jest/globals` entry. It warns in the browser console. Setup and cleanup callbacks never run, so provide any required data in the preview. Other Jest APIs remain unsupported.

### Preview a compound component

When a component needs parents from the same file, add `$showElementWrap` to its preset or JSON props. List parents from the outside in. Element renders the selected export as the innermost child and keeps the wrapper setting out of its props.

```json
{
  "$showElementWrap": [
    { "export": "Menu", "props": { "open": true, "onDismiss": { "$showElement": "sample:noop" } } },
    { "export": "MenuList" }
  ],
  "children": "Open file"
}
```

Wrapper props support nested samples. Element supplies `children` automatically. To use a synchronous component from another file, register it with `--providers 'component:Shell=src/layout.tsx#default'` or `--providers 'component:Shell=npm:@example/ui#Shell'` and specify `{"component":"Shell"}` in the wrapper list.

For a table cell, use `"$showElementWrap": [{"tag":"table","className":"w-full"},{"tag":"tbody"},{"tag":"tr"}]`. Element nests these from outermost to innermost. Layout parents accept only `tag` and an optional `className`. Supported tags are `div`, `section`, `main`, `nav`, `aside`, `ul`, `ol`, `dl`, `fieldset`, `table`, `thead`, `tbody`, `tfoot`, `tr`, `select`, `svg` and `g`.

For a portal, register its target with `--providers 'component:Target=src/PortalTarget.tsx#default'`. Set `"$showElementSiblings": [{"component":"Target"}]` in the portal’s preset. Element mounts the siblings alongside the selected component, inside the same wrappers. A sibling can take its own `props`, including children. Only registered modules and exports from the selected file are available.

By default siblings mount beside the selected component. Set a sibling’s `depth` to the number of outer wrappers it should share. With `"$showElementWrap": [{"export":"Popover"},{"export":"PopoverContent"}]`, use `"$showElementSiblings": [{"export":"PopoverAnchor","depth":1}]` to mount the anchor inside the popover and outside its content. Zero places a sibling outside all fixture wrappers.

### Mock React context

Register an exported context with `--providers 'context:User=src/account.ts#UserContext'` or `--providers 'context:User=npm:@example/account#UserContext'`. The module loads only when the preview requests it. The fixture supplies the value directly to the context provider around the selected component, its companions and its preview parents. Use synthetic data.

For a constant value, put `"$showElementContexts": {"User": {"name": "Sam"}}` in the preset. To change values with the auth selector, wrap the whole map as follows. The same format works for `$showElementQueries`.

```json
{
  "$showElementContexts": {
    "$showElement": {
      "byAuth": {
        "signed-in": { "User": { "name": "Sam" } },
        "signed-out": { "User": null }
      }
    }
  }
}
```

Omitted modes leave the project default in place. Use `auto` for the default mode or `session:admin` for a named session. Configure mock auth separately to enable the selector.

### Preview translated components

When the app declares one of `next-intl` or `use-intl`, Element looks in `messages/` and then `src/messages/` for locale JSON files. A missing provider loads `en.json` if available or the first locale in filename order.

To change the default or switch languages, register one or more JSON message catalogs with the library your project uses. Run from the app directory.

```sh
npx show-element . --providers next-intl:en=messages/en.json --providers next-intl:de=messages/de.json
```

Use `use-intl:en=messages/en.json` or `react-intl:en=messages/en.json` for those packages. Pick one library per server. The first catalog is the default. In **Props**, set `{"$showElementLocale":"de"}` to switch to a registered locale without changing the source. The Next.js Pages Router shim also supplies `locale`, `locales` and `defaultLocale`.

Catalogs use the library's own message format. A provider inside the component can override the preview language. This supplies client context only. See the [translation examples](docs/pilots/translation-providers.md).

### Use your Redux store

In React Redux projects with Redux Toolkit, Element checks conventional locations such as `src/app/store.ts` and `lib/store.ts` for one unambiguous `configureStore` module exporting `store` or a synchronous `makeStore` factory. With multiple candidates or a custom setup, point Element at a store export or a synchronous factory that takes no arguments. Choose one command matching your project.

```sh
npx show-element . --providers 'redux=src/app/store.ts#store'
npx show-element . --providers 'redux=lib/store.ts#makeStore'
```

Element loads the selected module when a hook reports a missing React Redux context. An existing provider still works. A factory creates a fresh store on Remount and keeps it across ordinary prop edits. A singleton export keeps its state until the preview frame reloads.

Store initialization, middleware and API queries still run. Use a development store with test data. See [the Vite and Next.js examples](docs/pilots/vite-redux.md) for offline query data.

### Seed TanStack Query

Use `"$showElementQueryCache": [{"key": ["account", 1], "data": {"name": "Sam"}}]` to populate exact query keys on Element’s fallback QueryClient, including its tRPC fallback. This also accepts the `byAuth` format above. Switching modes creates a fresh client. The fixture does not intercept network requests. A component can still explicitly enable a query or request a refresh.

### Seed Apollo Client

Add a normalized cache snapshot to a sample preset for components that need an Apollo client.

```json
{
  "$showElementApolloCache": {
    "ROOT_QUERY": {"__typename": "Query", "products": [{"__ref": "Product:1"}]},
    "Product:1": {"__typename": "Product", "id": "1", "title": "Aurora"}
  }
}
```

The fixture client uses the default InMemoryCache. Network operations fail locally. Changing the snapshot or auth mode creates a fresh client. Explicit clients and unrelated requests remain outside this mock. See the [Apollo query and Suspense examples](docs/pilots/apollo.md).

### Seed Jotai state

Pass `--providers jotai=src/atoms.ts` and set `"$showElementAtoms": {"isOpenAtom": true}` in a preset. To use another file, add `--providers jotai:editor=src/editor.ts` and refer to `editor.modeAtom`. The module loads when a preview requests its atoms. Use primitive atoms from the project’s Jotai installation. Custom writes and derived atoms are unsupported.

The component and its companions share an isolated store. Ordinary prop edits preserve that store. Changing the atom fixture, export or auth mode, or resetting the component, creates a new one. Project effects still run.

### Reuse project providers

Element looks for unambiguous providers in conventional JSX and TSX files ending in `Context` or `Provider` under the app root, `src`, and common component, context, provider and library folders. It checks for a provider forwarding children and loads the module when a matching missing-context error occurs. Provider effects can still run. Explicit registrations take precedence.

For a Zustand hook that throws `Store is missing the provider`, you can select a specific module with `--providers 'StoreProvider=src/lib/StoreProvider.tsx#default'`. See [both Zustand examples](docs/pilots/zustand.md) for initial state and isolation checks.

Point Element at a file or folder relative to the project root. Repeat the flag to include more sources.

```sh
npx show-element . --providers src/contexts --providers src/layout/Shell.tsx
npx show-element src/Book.tsx --providers 'LibraryProvider=src/library.tsx#default'
```

At startup Element looks for named exports ending in `Provider` in the specified file or the folder’s immediate JS and TS files. For default exports, different names or duplicate names, map the name in the hook error to a specific export with `NameProvider=path#export`. Restart after adding or renaming exports.

When a hook throws a message such as `useShelf must be used within a ShelfProvider`, Element loads the matching provider inside your preview wrapper and retries. If a later provider depends on an earlier one, Element can move that dependency outward once. Cycles stop at the error panel. The session’s `/render` response lists the providers used. Providers receive `children` and run their normal effects, including any network calls. Use a fixture wrapper in `element.config.tsx` for callbacks or to isolate services.

For a dependency declared with `workspace:`, standalone previews can load only the required exports from a package index. This applies when the index consists entirely of re-exports and the package declares `"sideEffects": false`. Element combines the bindings it needs for auth, tRPC and registered providers. Dynamic imports in your components still receive the full module. Element follows nested relative re-exports and watches skipped files for newly added names. On repeat visits, a named import that resolves to a single `export *` can share the source module’s cached URL. Ambiguous or cyclic branches keep their original imports.

To use an installed package or workspace export, prefix its specifier with `npm:`. A second mapping can supply JSON props to a package or local provider. Use synthetic data only. These arguments are visible in the command line and preview.

```sh
npx show-element src/Book.tsx --providers 'LibraryProvider=npm:@app/library#LibraryProvider' --providers 'LibraryProvider={"value":{"books":[]}}'
```

### Preview components that use tRPC

For apps using tRPC 11 with TanStack React Query, point Element at the module exporting the same `TRPCProvider` that the component's hooks use. The app must have `@trpc/client` and `@tanstack/react-query` installed.

```sh
npx show-element . --trpc-context @my-app/api --auth signed-in
```

Element supplies a fallback only when `useTRPC()` or `useTRPCClient()` reports a missing provider. The fallback shares a query cache with React Query and disables automatic queries by default. To supply offline responses, put `"$showElementQueries": {"books.list": {"items": [{"title": "Dune"}]}}` in a preset. The same JSON response applies to every input for that procedure. Element seeds normal queries and the first page of infinite queries. Matching GET requests through the fallback client receive the fixture. For offline mutations, supply a separate map such as `"$showElementMutations": {"books.save": {"saved": true}}`. Only matching POST requests from the fallback client receive these values. No data is written. Both maps support `byAuth`. Unmatched calls fail locally. Changing the fixtures or auth mode remounts the fallback subtree with a fresh cache. Calls made through your own clients, wrappers and fetch functions are unaffected.

### Mock authentication

If a Clerk React hook reports a missing provider and the project resolves both `@clerk/react` and `@clerk/shared/react`, the preview starts signed out. Select **Signed in** for a synthetic account or **Loading** to check pending UI. The account widget is simulated and signing in does not contact Clerk. The [Clerk example](docs/pilots/clerk.md) adds a wrapper for custom roles. An existing provider keeps control.

Use **Stage → Auth** to switch between **Project default**, **Signed in**, **Signed out** and **Loading**. In comparisons, use the person icon to change every variant together. The default keeps your project’s providers in control.

```sh
npx show-element src/Profile.tsx --auth signed-in
npx show-element compare src/Account.tsx --auth loading
npx show-element src/Profile.tsx --auth 'session:Workspace guest'
npx show-element src/Profile.tsx --auth-context @my-app/auth --auth signed-out
```

In standalone Next.js previews with NextAuth v4, `getSession()` and same-origin `fetch` calls to `GET /api/auth/session` after mount also see the signed-in fixture. This works per frame. An explicit `--mocks` route takes precedence. For requests during module import or custom auth URLs, use a `byAuth` route.

Element supplies the mock through NextAuth's `SessionContext`. If your app has its own session hook, `--auth-context` also supplies the same value through the package's named `AuthContext` export. Change a running preview with a session API patch such as `{"stage":{"auth":"signed-in"}}`. Use `"auto"` to restore the project default.

For a directory with different login states, add an `auth` map to the JSON file passed to `--samples`. For example, run `npx show-element . --samples examples.json --auth signed-in` to use a signed-in session everywhere except these files.

```json
{
  "auth": {
    "src/Login.tsx": "signed-out",
    "src/AccountSkeleton.tsx": "loading"
  }
}
```

Use exact project-relative paths. Save the JSON to update an open directory preview. A role you pick by hand takes precedence over the file’s default in that tab. Remove the file from the map to return it to the shared directory role. An explicit `--auth` on a single-file command overrides that file’s sample. A standalone preview keeps its frame open if a component automatically redirects to the Element server root or a missing extensionless app route.

If NextAuth takes longer than 1.5 seconds to load, the preview offers **Retry session**. You can keep waiting or retry in a fresh frame with the same props and selected role.

Signed in uses a fictional user named Sam Rivera. To customize the default, provide `auth.session` in `element.config.tsx`. To switch between roles, give each user a complete session in `auth.sessions`. For NextAuth alone, omit the custom context and its import.

```tsx
import { AuthContext } from './src/auth'

export default {
  auth: {
    context: AuthContext,
    session: {
      user: { id: 'demo', name: 'Casey', email: 'casey@example.com', role: 'admin' },
      expires: '2099-01-01T00:00:00Z',
    },
    sessions: {
      'Workspace guest': {
        user: { id: 'guest', name: 'Jesse', email: 'guest@example.com', role: 'guest' },
        expires: '2099-01-01T00:00:00Z',
      },
    },
  },
}
```

When browsing the component tree, your selection follows you across files and reloads in the same tab until the server restarts. A file with its own session API uses that session’s settings.

Edit the named sessions in an existing `element.config.tsx` and save. The preview and Auth menu update automatically, even with the menu open. A patch such as `{"stage":{"auth":"session:Workspace guest"}}` selects a fixture across all variants. Only the name is stored in the stage or copied command. Each fixture replaces the full signed-in session so admin fields cannot carry over to a guest.

By default, switching between mocked sessions keeps local React state. If a component loads account data on mount or an old request can overwrite the next user's view, add `remountOnChange: true` inside the `auth` object in `element.config.tsx`. Each change of auth mode then remounts the wrapper, component and any query client supplied by Element. Theme and prop edits still preserve state. This leaves module-level caches and browser storage intact and doesn’t cancel requests.

The wrapper also receives an `auth` prop with `status`, `data` and a read-only `update()` that returns the current fixture. The prop is undefined in Project default. Use it to adapt other providers or skip mounting a provider that fetches a session. Loading and signed out both have null data.

Use fictional fixture data. Mocking a session changes React context only. It doesn't create credentials, grant API access or intercept requests made by your own wrapper or components.

### Mock API responses and media

The [Supabase example](docs/pilots/supabase.md) points the SDK at the preview origin and mocks magic-link and profile requests without credentials.

To preview a player without a backend, put a fictional `demo.webm` next to `fixtures/routes.json` and run `npx show-element src/Player.tsx --auth signed-in --mocks fixtures/routes.json`. The component can fetch a recording URL, play the local file, or display a permission error.

```json
{
  "POST /api/recording": { "json": { "url": "/demo/recording.webm" } },
  "GET /demo/recording.webm": { "file": "demo.webm" },
  "GET /api/private": { "status": 403, "json": { "error": "Access denied" } }
}
```

Routes match the HTTP method and exact preview path. Query strings and request bodies do not affect the response. HEAD uses GET. Other requests still follow the normal app behavior, including calls to external servers. Use only test data. Save the manifest to update subsequent requests. Invalid edits keep the last valid responses. Reload the preview for requests made on mount or import. Adding or removing a `byAuth` route automatically reloads the component frames in open previews. The shell keeps the selected role and edited props. Local component state resets. When all routes are plain, only a configured auth provider or wrapper can apply a role. Media changes apply on the next request.

Media must be inside the manifest directory. Video and audio support byte ranges for seeking. If a paused, muted fixture repeatedly seeks to the same time at least 12 times within 250 ms, Element suppresses one `canplay` event to break the loop and logs a warning. This requires the browser to expose the mock response through Resource Timing. With an attached Vite server, Element uses a separate local preview port so the original app keeps its own routes.

#### Change API responses with Auth

For a component that requests data on mount, wrap the responses in `byAuth`. For example, give a signed-in member read access, a named Admin session edit access, and everyone else a 401.

```json
{
  "GET /api/account": {
    "byAuth": {
      "default": { "status": 401, "json": { "error": "Sign in" } },
      "signed-in": { "json": { "canEdit": false } },
      "session:Admin": { "json": { "canEdit": true } }
    }
  }
}
```

Use the Auth menu or `--auth`. Keys match the selected mode exactly, including `auto`, `loading` and `signed-out`. Define named sessions in `auth.sessions`. The required `default` handles every unlisted mode, including named sessions without their own entry. You can use the built-in modes even if the app has no React auth provider.

Element marks matching same-origin fetch and XMLHttpRequest calls from the component frame. The selected mode applies before the wrapper and component modules load, including requests made during import. Native media requests use the fallback. For a player, mock the API that returns the media URL and serve the video as a separate static route. Changing auth with `byAuth` pauses media and hides the old preview immediately. Element reloads the component frame to clear in-memory caches and local edits, then shows the new role. If a switch stalls, choosing another role or switching back starts a fresh load immediately. Browser storage persists. These fixtures simulate UI states only and provide no access control.

## Frameworks

See the [open-source compatibility trials](docs/pilots/README.md) for first-open results, setup examples and verified interactions.

- **React Router:** When a declarative hook such as `useRoutes` reports a missing router, Element retries with the project's `MemoryRouter` at `/`. Navigation stays inside the preview. A form or navigation indicator that requires data-router hooks can retry on an idle in-memory route without app loaders or actions. For a component that calls `useLoaderData()`, supply a synthetic record with `$showElementRouter`.
- **Vite:** Single-file and `compare` previews attach to your running dev server (pass `--server` or `--port` if needed); directory previews run standalone.
- **Next.js:** Previews App Router and Pages Router client components without running Next (`next/font`, `next/image`, `next/link`, `next/navigation`, `next/router`, CSS Modules, Tailwind, `NEXT_PUBLIC_*`, and SVGR). Same-path `push` and `replace` query updates from `next/navigation` refresh `useSearchParams()` inside the preview. Remount clears those changes. Element can supply synthetic [route inputs](docs/pilots/next-route-inputs.md) to simple App Router pages, including default functions whose only awaits read those inputs. Server data loading and Server Actions still require the application runtime.
- **TanStack Router & Start:** Previews components in a memory router and route files as pages through your app's router, with path params as props. Start file previews attach to your running dev server so server functions work.
- **Tailwind & plain React:** Runs a standalone preview server using your project's own React, `tsconfig`/`jsconfig` paths, PostCSS config, and global CSS.

### Preview a React Router data route

In **Props**, supply the location, the matching path pattern and the value the loader would return.

```json
{
  "$showElementRoute": "/notes/7",
  "$showElementRouter": {
    "path": "/notes/:id",
    "loaderData": { "title": "Draft", "content": "Sample text" }
  }
}
```

Here `useParams().id` is `"7"` and `useLoaderData().title` is `"Draft"`. Element uses the installed `react-router` or `react-router-dom` package to create a memory router with one route. Editing the fixture recreates that router. Use this on a route component that expects a router above it. An app root that creates its own router needs a different preview entry.

For deferred data, add `"deferred": {"details": {"resolves": "Ready"}, "comments": {"rejects": "Offline"}}` alongside object-valued `loaderData`. Those fields are settled promises. To render an error boundary, replace `loaderData` with `"error": "Synthetic route error"`. See the [route fixture examples](docs/pilots/react-router-data.md).

The fixture supplies initial data only. It does not register your app's loaders or actions. Use a project wrapper for nested routes or submissions that depend on real route handlers. Components can still make their own network requests.

### Preview a React Router app root

If the app calls `createBrowserRouter` during import, it can open a 404 for the preview URL. In standalone mode, point the importing file at an in-memory history with this `--samples` entry.

```json
{
  "imports": {
    "src/app.jsx": {
      "react-router": {
        "createBrowserRouter": { "$showElement": { "memoryRouter": "/" } }
      }
    }
  }
}
```

Use the package named in the import, either `react-router` or `react-router-dom`. The replacement must be the only binding in that module entry. It preserves the package's other exports and passes the app's route definitions to `createMemoryRouter`. **Real loaders and actions can still run.** Use isolated development data or replace those dependencies separately, as in the [app root examples](docs/pilots/react-router-roots.md).

## Compare & coding agents

`show-element compare` renders every component export of a file side by side so a person can try options live and pick one; the CLI prints their answer as JSON on stdout and exits.

```sh
npx show-element compare .element/scratch/checkout-cta.tsx --question "Which checkout button?"
# stdout:
# {"file":".element/scratch/checkout-cta.tsx","go":"B","comment":"but with A's headline","viewing":{"device":"desktop","theme":"light","state":null}}
```

To compare with fixtures, pass `--samples examples.json` and list the project-relative component file in `autoFill`. Each option uses its export’s defaults. If the file has presets, only the exports with a preset receive samples. Explicit `--props` override those defaults and `--states` override both. Save the JSON to update affected options while keeping your selection and draft. Generated values stay out of the session API.

Click an option to try it live. Leaving an option pauses its audio and video at the current position. With auth-dependent mocks, Element reloads the visible option first and updates the others in the background. Switching to a waiting option moves it to the front.

Drag across the tabs to compare details, or press ← and → to step through options. In a narrow pane, hold the drag at either edge to reach hidden tabs. Scroll the mouse wheel over the row to browse without switching. Press `\` to flip between the last two you viewed. With multiple states, ↑ and ↓ change the state across every option. Esc returns to your place in the overview. Only Send submits your pick and note. When a mock is active, the answer includes its mode or fixture name in `viewing.auth`. The session data stays in the preview.

Refreshing the same tab restores the open variant, device, named state, pick and unsent note for the current comparison round. Element uses the tab's session storage when available. Reloading never sends a draft. A new round starts with an empty reply, and an answer already received by the server takes precedence.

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
| `--auth <mode>` | `auto`, `signed-in`, `signed-out`, `loading` or `session:<name>` |
| `--skip-jest-hooks` | Skip Jest lifecycle hooks in standalone previews |
| `--mocks <file.json>` | Serve local JSON and media for specified preview routes |
| `--providers <path>` | Try project providers from a file or directory when a hook requests one. Repeatable. |
| `--trpc-context <package>` | Supply an offline tRPC fallback using the named `TRPCProvider` export |
| `--auth-context <package>` | Also supply the mock to the package’s named `AuthContext` |
| `--theme <mode>` | `system`, `light`, or `dark` |
| `--layout <mode>` | `centered`, `padded`, or `full` |
| `--port <n>` | Standalone port, or Vite dev server port to attach to |
| `--server <url>` | Running Element project URL or Vite dev server URL (including any base path) |
| `--open` / `--no-open` | Open or suppress the browser (`compare` and tree open by default) |

Run `show-element --help` for all flags (`--background`, `--grid`, `--question`, `--states`, `--keep`) and session API endpoints.

## License

[MIT](https://github.com/kelindi/show-element/blob/main/LICENSE)
