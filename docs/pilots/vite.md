# Plain Vite React pilot

[Official React TypeScript template at 25517bc](https://github.com/vitejs/vite/tree/25517bc10862ddcf6e72a56c4ad48d6d8e1ec3b8/packages/create-vite/template-react-ts) exposed one component, `src/App.tsx`. It painted on first open with zero reloads, retries or added providers. In Chromium with external requests blocked, the **Get started** heading appeared, all three hero images loaded and clicking **Count is 0** changed it to **Count is 1**. No fixtures or app edits were needed.

This is a smoke test for local state, CSS, PNG and SVG imports. The template installed React 19.3.1 and Vite 8.4.4. Element ran standalone, so the test does not establish compatibility with every Vite plugin or a running Vite server.

## Reproduce

From the Element checkout with dependencies and Playwright Chromium installed, run the following.

```sh
root=$PWD
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/vitejs/vite.git "$work/repo"
git -C "$work/repo" checkout 25517bc10862ddcf6e72a56c4ad48d6d8e1ec3b8
git -C "$work/repo" sparse-checkout set packages/create-vite/template-react-ts
cp -R "$work/repo/packages/create-vite/template-react-ts" "$work/app"
cd "$work/app"
npm install --ignore-scripts --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5274 --no-open
```

In a second shell in the Element checkout, run `node test/render-audit.mjs http://127.0.0.1:5274/__show_element__/ --pixels`. Open the reported URL and check the counter separately. The pixel audit does not click it.
