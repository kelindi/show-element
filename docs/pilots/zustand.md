# Zustand stores

We tested two patterns in standalone Chromium previews with nonlocal traffic blocked. Both projects resolved Zustand 4.5.7. Neither needed changes to the upstream components.

| Source | Without setup | With setup |
| --- | --- | --- |
| [Zustand demo at e76346b3](https://github.com/pmndrs/zustand/tree/e76346b36c1e29e4de747996748fda3b22cda6d9/examples/demo) | 6/7 painted. The two module-level stores worked directly. | 7/7 painted with a canvas and particle props for Fireflies. |
| [Next.js with-zustand at 2868c3a1](https://github.com/vercel/next.js/tree/2868c3a13eca1a71dd1d5e28848c0a9bf2151509/examples/with-zustand) | 4/5 painted with automatic discovery, including one layout displaying only sample content. The provider itself had no children. | Page, Counter and Clock painted with the real store provider. Layout and StoreProvider stayed empty without children. |

In the Vite demo, clicking **one up** changed 1 to 2. A second isolated preview started at 1. Switching to TypeScript in that preview displayed the typed store source. The demo used React 18.3.1 and Vite 4.5.14. The particle check measures painted output only.

The Next.js hook throws `Store is missing the provider`. Element now maps this diagnostic to a registered `StoreProvider`. The current default finds `src/lib/StoreProvider.tsx` and lets the app create its own state. Before discovery and with automatic props, only the layout painted. We repeated the directory audit with discovery, no flags and the same checkout. Page, Counter and Clock recovered, and no errors remained. Clicking the counter buttons changed 0 → 1 → 2 → 1 → 0.

Explicit registration still overrides discovery. Chromium verified 7 → 8 → 7 → 0 with the increment, decrement and reset buttons, then confirmed a separate page started at 7. This runs the project's actual actions. It does not infer arbitrary store schemas or isolate stores persisted to shared browser storage.

## Reproduce

Start in the Element checkout and use an isolated browser restricted to the local preview origin. The examples use dependency ranges. The Next.js run used Next 16.5.2 and React 18.2.0.

```sh
root=$PWD
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/pmndrs/zustand.git "$work/src"
git -C "$work/src" checkout --detach e76346b36c1e29e4de747996748fda3b22cda6d9
git -C "$work/src" sparse-checkout set examples/demo
cp -R "$work/src/examples/demo" "$work/demo"
cd "$work/demo"
npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
cat >../particles.json <<'JSON'
{
  "autoFill": ["src/components/Fireflies.jsx"],
  "presets": {
    "src/components/Fireflies.jsx": {
      "default": {
        "count": 20,
        "colors": ["#fe8a5c", "#2b93f0"],
        "$showElementWrap": [{
          "component": "Canvas",
          "props": {
            "style": {"width":"480px","height":"320px","background":"#101010"},
            "camera": {"position":[0,0,45]}
          }
        }]
      }
    }
  }
}
JSON
node "$root/bin/show-element.mjs" . --port 5320 --no-open --samples ../particles.json \
  --providers 'component:Canvas=npm:@react-three/fiber#Canvas'
```

From the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5320 --pixels`. Try the two controls in App. Stop the server before preparing Next.js.

```sh
cd "$work"
git init -q source
git -C source fetch --depth=1 --filter=blob:none https://github.com/vercel/next.js.git 2868c3a13eca1a71dd1d5e28848c0a9bf2151509
git -C source checkout FETCH_HEAD -- examples/with-zustand
cp -R source/examples/with-zustand next
cd next
npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5321 --no-open \
  --providers 'StoreProvider=src/lib/StoreProvider.tsx#default' \
  --providers 'StoreProvider={"count":7,"lastUpdate":1700000000000}'
```

Repeat the audit on port 5321. Open Counter and Page in separate tabs. For either baseline remove all sample and provider arguments. Stop the servers and discard the temporary checkouts after the test.
