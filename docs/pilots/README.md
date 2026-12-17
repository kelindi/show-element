# Element compatibility review

Updated December 16, 2026. Each project link below opens a test record with the source revision, fixture details and reproduction steps.

## First-open reliability

To reproduce with the working tree, set `element=$PWD` in the Element checkout, then run `node "$element/bin/show-element.mjs" .` from the app root. The directory now tries typed display data, local React providers, Redux Toolkit stores, Clerk guest state and translation catalogs automatically. Explicit sample files and provider registrations retain precedence. The Commerce, Next.js blog, route inputs, Zustand, Clerk, Redux and translation rows below include fresh no-setup trials. Earlier rows are historical measurements unless marked as rerun.

## Provider compatibility

These counts measure visible output in Chromium for the linked examples. Each guide includes the upstream revision, setup and interaction checks.

| Library | What worked automatically | What needed setup |
| --- | --- | --- |
| [Material UI](mui-chakra.md) | All 16 demos rendered. | Custom themes remain untested. |
| [Chakra UI v3](mui-chakra.md) | Provider recovery cleared all 16 errors. 15 demos rendered. | Giving the progress bar room to expand brought the total to 16/16. |
| [Zustand](zustand.md) | Both module stores worked. 6/7 demos rendered. | Particle props brought the demo to 7/7. Next.js automatically found StoreProvider. 4/5 painted, including a layout showing sample children. Counter actions worked, and the provider itself stayed empty. |
| [Apollo Client](apollo.md) | Both pages needed a client. | A normalized cache rendered 2/2 and updated both on edit. The fixture client runs offline. |
| [Clerk](clerk.md) | The quickstart went from 0/1 to 1/1 with an offline guest. Switching to Sam and back worked. | A wrapper added an admin role. No hosted login or server authorization verified. |
| [Supabase](supabase.md) | All three exports needed SDK configuration. | Local settings, props and mock routes rendered 3/3. Verified magic-link submission and profile reads and writes. |

## New real-world checks

| Project and source | Without project fixtures | Configured check | Remaining limits |
| --- | --- | --- | --- |
| [Vercel Commerce](commerce.md) · [source](https://github.com/vercel/commerce/tree/f7521d57d29f0eb3d23c1399cf9bb299d61fcd21) | 20/33 painted under `components/`, up from 9. Errors fell from 19 to 6. One provider shows only a sample child. | 26/33 painted with synthetic catalog and cart data. Verified gallery image changes, variant selection, cart dismissal and the mobile menu. | The default cart modal still needs a server action. With fixtures, 5 server-only errors and 2 empty desktop previews remain. No checkout or purchase tested. |
| [shadcn/ui](ui-library.md) · [source](https://github.com/shadcn-ui/ui/tree/e6e247e855b0a72d056db5645541a39399ddf6da/apps/v4/registry/new-york-v4/ui) | 13/49 painted after fixes, up from 8. Errors fell from 14 to 1. | 26/49 painted with expanded fixtures, including a controlled FormField. Verified editing, blur and remount. | 23 empty, 0 errors. Tested 13 registry files without the docs app's theme. |
| [React Flow](interactive-editor.md) · [source](https://github.com/xyflow/xyflow/tree/a50bf035631cc993177a5d93745363433bba71ab/examples/react) | 81/111 painted after provider recovery, up from 71. | 20 more custom previews rendered inside a graph. Verified dragging, adding a node, hiding and restoring the canvas, and editing text. | 10 empty. The graph checks used one fixture per failing export. |
| [next-intl and use-intl](translation-providers.md) · [source](https://github.com/amannn/next-intl/tree/fc362229221bd03d67732485f51ccfcd88a5eee7/examples) | 16/20 painted, up from 2, across Next.js App Router, Pages Router and Vite. | 17/20 painted. Checked German text, a localized path and interpolation with the example dictionaries. | Async layout, deliberate not-found route and the framework app entry. |
| [FormatJS](translation-providers.md#formatjs) · [source](https://github.com/formatjs/formatjs/tree/d18ee3b78298a6f860ef05b432728ea8862378f3/packages/react-intl/examples) | 3/3 upstream examples painted. | Switched English to Portuguese and verified German number formatting in a separate local probe. | The three upstream components include their own providers. |

**How to read this review.** Painted means the preview had visible variation in Chromium. Loading states and app error pages can pass that check. The listed interactions are the stronger evidence. Some providers and portals legitimately render nothing alone. Results from different setups should not be added into a single compatibility percentage.

## Framework and application trials

Element works best when a browser can render the component from props, CSS and client-side context. The main predictor is what the app normally supplies before the component mounts. A Vite counter can need more setup than a Next.js page if it reads from a store.

These Chromium trials use pinned public source examples. They exercise different things, so the fractions have different denominators. Each guide lists the inputs and checks.

| Project | First open | With project setup | Check that mattered |
| --- | --- | --- | --- |
| [Plain Vite](vite.md) | 1/1 rendered | None needed | Counter incremented and three images loaded offline. |
| [Next.js route inputs](next-route-inputs.md) | 4/4 painted, up from 0 | None needed | Verified dynamic IDs and slugs on two sync and two async pages. These pages need no backend. |
| [Next.js App Router blog](next.md) | 12/20 painted, up from 6. Verified dates and author names. | 17/20 painted | Loaded images, date text and theme change. One async Server Component still fails. |
| [TanStack Router](tanstack.md) | 7/10 routes showed expected content | 10/10 routes plus a separate error component | Followed a post and switched nested routes. Two errors passed the initial pixel test. |
| [Vite with Redux Toolkit](vite-redux.md) | 3/3 painted, up from 0, with automatic store discovery | 3/3 painted with a store export | Checked counter isolation and quote selection with intercepted API responses. |
| [Next.js with Redux Toolkit](vite-redux.md) | 8/8 painted, up from 3. One provider shows only a sample child. | 7/8 painted with a store factory, 0 errors | The provider alone was empty. Counter and quote interactions passed. |
| [Online Go lessons](large-vite.md#zero-config-lesson-rerun) | 248/249 painted, 1 timeout and 0 errors. 249/249 after recheck. | No wrapper, fixtures or import replacements needed. | Confirmed actual instructions in BothAtari and PreventTwoEyes. |
| [Online Go full app, historical](large-vite.md) | 187/775 painted | 496/775 painted across standalone fixture passes | Only the lesson subset has been rerun. The remaining 526 exports have no current result. |
| [React Router](react-router.md) | 5/15 complete, 1 partial without fixtures, up from 3/15 | [13/15 with route fixtures](react-router-data.md), [15/15 with app root fixtures](react-router-roots.md) | Verified deferred and error states and navigated both apps in memory. No app form submissions. |
| [TanStack Start](tanstack-start.md) | 0/2 run server functions standalone | 2/2 attached to the development server | Both previews called the same counter. A click changed the local file from 41 to 42 and a reload retained 42. |

A large private Next.js workspace also exercised directory indexing, shared packages, authentication and repeated file switches. That pass used project-specific synthetic data. Its high paint rate says little about first-open success in a new checkout. No trial here validates a production backend, full server rendering, or every version of a framework.

## Choose the preview mode

Start with the directory for discovery and client-side UI. Add a fixture when the missing dependency is data that the component reads. When behavior depends on a Vite plugin or a real server function, run the project's dev server and attach a single file with `--server`. Use disposable development data because attached components can perform real writes.

## Repeat the useful part

1. **Pick a distinctive dependency.** Look for something the previous project did not cover, such as file routes, a global store or server-only imports. Pin the source, record installed versions and work in a disposable copy.
2. **Run without overrides first.** Compare the discovered list with the source files. Keep excluded server entries, intentional nonvisual exports, empty frames, errors and unconfirmed results separate. Save each pass as JSONL using the [audit instructions](../../README.md#checking-render-coverage-from-a-source-checkout) and the commands in the individual guides.
3. **Check the intended screen.** Wait for data to settle, assert a particular heading or value and exercise one state change. A loader, fallback or 404 can paint. A metadata component can succeed without painting.
4. **Group failures by cause.** Try one shared provider or synthetic data source before adding per-file fixtures. Rerun unchanged examples after each change. Keep the raw and configured numbers separate.
5. **Promote only reusable behavior into Element.** A precise missing-router error can trigger a memory router. Store shape, user roles and route payloads belong in fixtures. Add a regression test and repeat the original action in the public example.
6. **Stop when the remaining failures are classified.** Measure speed only on working screens, separating cold startup from warm changes. Avoid tuning a single fixture to inflate coverage. Stop temporary servers and remove disposable copies.
