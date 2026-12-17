# Vite with a custom source root

[Online Go at 6ea54daf](https://github.com/online-go/online-go.com/tree/6ea54daf2f7b18d9df42a4d8651d15fbf391cca1) uses React 19.2.8, Vite 8.2.0, a custom PostCSS pipeline, two submodules and a development proxy. The checkout had 860 TSX files under `src`. Element exposed 810 directory links. The full baseline follows, then four targeted checks with sample props.

## Zero-config lesson rerun

In a fresh checkout at the revision above, we opened the directory with no wrapper, samples, mocks or provider flags. The historical trial needed an import replacement and wrapper for this collection. The new run used the app's original modules.

| Scope | Painted | Empty | Error | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| All lesson exports in one pass | 248 | 0 | 0 | 1 |
| Latest result including a targeted recheck | 249 | 0 | 0 | 0 |

The first pass recorded six frame reloads. The first render report took 332 ms at the median and 860 ms at the 95th percentile. PreventTwoEyes timed out waiting for scripts and passed on a warm recheck with expected text and pixels. Fresh Chromium pages separately confirmed the instructions for BothAtari and PreventTwoEyes with traffic restricted to localhost. The diagnostic can still time out tracking outstanding script requests on a retry. These checks do not establish that all puzzles are playable or that progress is saved. The other 526 exports were not remeasured.

On a before-initialization error, Element checks Vite's static import graph for a registry that leads back to the selected module or a shared dependency. The preview can retry once, loading that registry first. It rechecks the static path before reusing this order for siblings. The search is bounded and skips dynamic imports. Directory defaults also recognize class views whose base render method consumes a corresponding static list of child components and literal labels. They can start at index zero. Arbitrary static calls and computed titles are skipped.

To repeat, use the disposable checkout and environment below, start the directory server from the baseline instructions and run these commands from the Element checkout. Rerun the second command on the same server if the first load times out.

```sh
node test/render-audit.mjs http://127.0.0.1:5282/ --filter src/views/LearningHub/Sections/ --pixels --workers 6
node test/render-audit.mjs http://127.0.0.1:5282/ --filter PreventTwoEyes.tsx --pixels --expect-text "Prevent two eyes killing the black group" --workers 1
```

## Historical full directory baseline

Element scanned 715 files. Skipping the 35 file shortcuts that duplicate separately listed exports left 775 distinct preview targets. All 775 have a result. The standalone server ran without a samples file, wrapper, auth overrides or request fixtures. Six Chromium workers shared a browser cache with external traffic blocked.

| Painted | Empty | Error | Unconfirmed |
| ---: | ---: | ---: | ---: |
| 187 | 74 | 510 | 4 |

The largest cluster was 251 failures reading `LearningPage` before initialization. A cycle in `src/views/LearningHub` runs through `LearningPage.tsx`, `util.ts`, `sections.ts` and individual lessons that extend `LearningPage`. Other repeated errors included reading `id` (28) or `anonymous` (25) from undefined, missing `GobanControllerContext` (22) and reading `socket` before initialization (18). The four unconfirmed targets were still loading scripts near the deadline.

The first React report took 422 ms at the median and 2,595 ms at the 95th percentile, including error reports. The pass observed 31 frame reloads and one Element retry. A painted frame can be a loading state or error boundary. Empty frames may require props or interaction. This pass did not verify expected application content for each export.

To reproduce the baseline, use the checkout and environment below but start only the directory server with `node "$element/bin/show-element.mjs" . --port 5282 --no-open`. In the Element checkout run both commands separately. The audit exits nonzero when any target fails.

```sh
node test/render-audit.mjs http://127.0.0.1:5282/ --pixels --workers 6 > dist/online-go-pixels.jsonl
node test/render-report.mjs dist/online-go-pixels.jsonl > dist/online-go-report.html
```

## Rechecking the missing previews

We retried all 588 entries that did not paint in the baseline. An initial pass used typed sample props and replaced the socket import only in two modules that register listeners at import time. Vite aliases such as `@/lib/sockets` must match before expansion. A separate lesson pass broke a circular dependency on the full course catalog and passed each actual section its own pages. We retried the 67 unconfirmed results from these passes with three workers, retaining the same fixtures.

| Latest result per file and export | Painted | Empty | Error | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| Baseline plus fixture rechecks | 496 | 77 | 202 | 0 |

All 249 section previews painted. We checked the instructions in Both Atari separately. This does not establish that every exercise works, that the app can persist progress, or that every screen shows the intended state. The remaining errors include 28 reads of `anonymous` on undefined, 24 reads of `id` on undefined, and 23 missing Goban controller contexts. These counts group identical messages and do not establish a shared root cause.

### Reproduce the fixtures

Use the standalone checkout described below. After saving the baseline JSONL, run this from the Element checkout to generate two sample files. The inputs are synthetic. No import override changes the original project on disk.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const rows = readFileSync('dist/online-go-pixels.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
const noop = { $showElement: { returns: null } }
const socket = { $showElement: { object: { on: noop, send: noop } } }
const imports = {
  'src/lib/ITC.ts': { '@/lib/sockets': { socket } },
  'src/lib/data.ts': { '@/lib/sockets': { socket } }
}
const autoFill = [...new Set(rows.map(row => row.file))]
writeFileSync('dist/online-go-samples.json', JSON.stringify({ imports, autoFill }))
imports['src/views/LearningHub/util.ts'] = { './sections': { sections: [], all_sections: [] } }
writeFileSync('dist/online-go-lessons.json', JSON.stringify({ imports }))
JS
```

Restart the directory server with `--samples "$element/dist/online-go-samples.json"`. Run the following from the Element checkout.

```sh
node test/render-audit.mjs http://127.0.0.1:5282/ --pixels --workers 5 --recheck dist/online-go-pixels.jsonl > dist/online-go-sampled.jsonl
```

For the lesson pass only, save this wrapper in the disposable app as `element.config.tsx`. It selects the first page and skips progress lookup. Restart the server with `--samples "$element/dist/online-go-lessons.json"`.

```tsx
import React from 'react'

export default {
  wrapper({children}) {
    const Lesson = children.type
    if (typeof Lesson?.pages !== 'function' || typeof Lesson.section !== 'function') return children
    return React.cloneElement(children, {
      pages: Lesson.pages(), section: Lesson.section(), title: Lesson.title(),
      nextSection: '', page: '0'
    })
  }
}
```

From the Element checkout, run the following commands separately. If an audit times out, rerun the unconfirmed entries with the same setup and append the new results to the report command. Its last row for each file and export wins.

```sh
node test/render-audit.mjs http://127.0.0.1:5282/ --filter src/views/LearningHub/Sections/ --pixels --workers 6 > dist/online-go-section-check.jsonl
node test/render-report.mjs dist/online-go-{pixels,sampled,section-check}.jsonl > dist/online-go-combined.html
```

## What changed

The app sets Vite's root to `src`. Element looked for the entry under `src/src` when attached, missing the global CSS imported by `src/main.tsx` through a TypeScript alias. The disclosure still opened, but its caret disappeared. Attached previews now look up the package entry as well and keep only styles under the Vite root.

| Check in Chromium | Standalone directory | Attached to the app's Vite server |
| --- | --- | --- |
| Collapsible, 10 open and close cycles after fixes | 10 passed | 10 passed |
| Toggle gap and closed caret pseudo-element | 6.4 px and U+F0DA | 6.4 px and U+F0DA, previously no caret |
| StarRating with value 3 | Three full and two empty star classes | Untested |
| InfoBall | Click revealed Game 42 | Untested |
| NavBar/Hamburger without props | Menu button and link to `/` verified after fixing React Router DOM 7.9.4 LinkWithRef missing router context | Untested |

One cold attached close failed during the original run. Vite logged a dependency reload for the hoisted react-router package. After Element selected only the directly declared react-router-dom package, a fresh optimizer run showed no such log. The attached frame still navigated twice before the first interaction. This does not establish a startup speedup.

## Repeat the comparison

Use a disposable checkout. This run used npm in an isolated copy with lifecycle scripts disabled. The upstream project uses Yarn, so dependency resolution may differ.

```sh
element=$PWD
work=$(mktemp -d)
git clone https://github.com/online-go/online-go.com.git "$work/app"
cd "$work/app"
git checkout 6ea54daf2f7b18d9df42a4d8651d15fbf391cca1
git submodule update --init --depth=1
npm install --ignore-scripts --no-audit --no-fund --legacy-peer-deps
export OGS_BACKEND=LOCAL OGS_PORT=5283 OGS_SKIP_BUILD_CHECKS=true
cat > ../samples.json <<'JSON'
{
  "presets": {
    "src/components/Collapsible/Collapsible.tsx": {
      "Collapsible": {
        "summary": "Details",
        "children": "Game 42"
      }
    },
    "src/components/InfoBall/InfoBall.tsx": {
      "InfoBall": {
        "children": "Game 42"
      }
    },
    "src/components/StarRating/StarRating.tsx": {
      "StarRating": {
        "value": 3
      }
    }
  },
  "autoFill": [
    "src/components/Collapsible/Collapsible.tsx",
    "src/components/InfoBall/InfoBall.tsx",
    "src/components/StarRating/StarRating.tsx"
  ]
}
JSON
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5283 --strictPort &
vite_pid=$!
node "$element/bin/show-element.mjs" . --port 5282 --no-open --samples ../samples.json &
tree_pid=$!
# Wait for the native dev server to print its local URL.
node "$element/bin/show-element.mjs" src/components/Collapsible/Collapsible.tsx \
  --server http://127.0.0.1:5283 --props '{"summary":"Details","children":"Game 42"}' --no-open
```

Block non-loopback browser traffic. Open the printed attached URL and the directory's Collapsible preview. Check that Details has aria-expanded false, click to show Game 42 and true, then click again to remove the content and restore false. Compare the computed gap on the button and the computed content of its icon's ::before pseudo-element. This checks the CSS rule, not font rendering. Stop the attached CLI with Ctrl+C and run `kill "$tree_pid" "$vite_pid"` in the same shell.
