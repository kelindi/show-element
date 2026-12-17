# React Flow interactive editor

[The official xyflow React examples at a50bf035](https://github.com/xyflow/xyflow/tree/a50bf035631cc993177a5d93745363433bba71ab/examples/react) include complete canvases, toolbars, node renderers and edges. The isolated Vite example used the published React Flow 13.1.0 and system 1.0.2 packages, React 18.3.1 and Vite 8.4.4. Element ran standalone with Chromium at 1500 × 900 and nonlocal browser traffic blocked.

| All 111 entries under src/examples | Painted | Empty | Errors | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| Before automatic recovery | 71 | 5 | 35 | 0 |
| With automatic recovery and no fixtures | 81 | 10 | 20 | 0 |

All 21 missing-provider errors triggered a retry with the project's ReactFlowProvider. Ten then painted, five had no visible content and six needed more data. The new fallback matches the specific React Flow diagnostic for missing context. It supplies no graph nodes or business data.

In Basic, Chromium dragged Node 1 by 80 px horizontally and 40 px vertically and measured that same displacement. Clicking addNode changed four nodes to five. Hide Flow and Show Flow restored the canvas. These actions passed before and after the change. In Middlewares/RestrictExtent the isolated checkbox went from unchecked to checked after the fix.

We separately retried the 20 remaining errors with a small graph. Chromium checked the bounding box of a descendant of the custom node or the custom edge path, so painting a blank canvas did not qualify. Eighteen passed initially. FixedExtentNode required explicit extent coordinates. ResultNode required a replacement to break a circular import. Both then appeared. We also changed a TextNode input to “Changed”. These targeted checks cover one state per export. The ten empty entries in the second scan were not counted as successes. Some helpers only draw while connecting or selecting nodes.

## Reproduce

From an Element checkout with Playwright Chromium installed, copy the example out of the monorepo. Only the workspace dependencies and catalog references in the copy need adjustment.

```sh
root=$PWD
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/xyflow/xyflow.git "$work/repo"
git -C "$work/repo" sparse-checkout set examples/react
git -C "$work/repo" checkout a50bf035631cc993177a5d93745363433bba71ab
cp -R "$work/repo/examples/react" "$work/app"
cd "$work/app"
npm pkg set 'dependencies.@xyflow/react=13.1.0' 'dependencies.@xyflow/system=1.0.2' \
  'dependencies.react=18.3.1' 'dependencies.react-dom=18.3.1' \
  'devDependencies.@types/react=^18.3.31' 'devDependencies.@types/react-dom=^18.3.7' \
  'devDependencies.typescript=^6.0.3' 'devDependencies.vite=8.4.4'
npm install --ignore-scripts --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5305 --no-open
```

From another terminal in the Element checkout, run the following. The command exits nonzero on errors.

```sh
node test/render-audit.mjs http://127.0.0.1:5305 --filter src/examples/ --pixels --workers 5 > flow.jsonl
```

For the targeted recheck only, stop the server and save this as `element.config.tsx` in the copied app. Use it exclusively for the custom nodes and edges that failed in the second scan. The wrapper passes the real component to React Flow so the graph supplies its identity, coordinates and handles.

```tsx
import { ReactFlow } from '@xyflow/react'

export default {
  wrapper({children}) {
    const type = { pilot: children.type }
    const data = { label: 'Sample', text: 'Editor', color: '#777777', extent: [[0, 0], [300, 200]] }
    const first = { id: 'a', position: {x: 20, y: 20}, data }
    if (/CustomEdge/.test(new URL(parent.location.href).searchParams.get('path'))) {
      const second = { ...first, id: 'b', position: {x: 280, y: 180} }
      const edge = { id: 'ab', source: 'a', target: 'b', type: 'pilot', data }
      return <ReactFlow fitView edgeTypes={type} defaultNodes={[first, second]} defaultEdges={[edge]} />
    }
    return <ReactFlow fitView nodeTypes={type} defaultNodes={[{ ...first, type: 'pilot' }]} />
  }
}
```

Save the following as `../samples.json` beside the copied app. ResultNode imports its own example index for a predicate, and the index imports ResultNode. This isolated graph has no incoming text nodes. Returning false for the predicate only covers that state.

```json
{"imports":{"src/examples/UseNodesData/ResultNode.tsx":{".":{"isTextNode":{"$showElement":{"returns":false}}}}}}
```

Restart with `node "$root/bin/show-element.mjs" . --port 5305 --no-open --samples ../samples.json`. Open the error URLs from the second scan. Inspect the rendered node or edge and check the text input separately. Stop the server and remove the disposable copy after review.
