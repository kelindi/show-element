# Material UI and Chakra UI controls

We used 16 unmodified TSX demos from [Material UI at 3d16fecb](https://github.com/mui/material-ui/tree/3d16fecbc566947cdc21aace9ca408e45f01b93e/docs/data/material/components) and 16 from [Chakra UI at 293136e2](https://github.com/chakra-ui/chakra-ui/tree/293136e2a890547e88bb65cf7b3edac71842dd07/apps/compositions/src/examples). Each collection ran in its own standalone React 19.3.1 project. Chromium could reach only the local preview server. This covers the listed controls independently of either documentation site, custom themes, dark mode or server rendering.

| Demos and setup | Painted | Empty | Errors | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| Material UI 9.6.0, before and after | 16 | 0 | 0 | 0 |
| Chakra UI 3.38.0, before | 0 | 0 | 16 | 0 |
| Chakra UI with automatic provider recovery | 15 | 1 | 0 | 0 |
| Chakra UI with the progress layout override | 16 | 0 | 0 | 0 |

All Chakra failures originally reported the same missing ChakraProvider. On that exact context error Element retries with the installed package’s ChakraProvider and defaultSystem. A registered local ChakraProvider takes precedence. This does not infer app theme tokens. A separate regression test checks local provider precedence, state preservation through prop edits, and propagation of unrelated errors.

The progress demo declares a maximum width but no intrinsic width. Its progressbar measured 0 × 10 pixels centered. A full-width stage for that file alone gave it 240 × 10 pixels. No component source changed.

## Interaction checks

For both libraries we selected the second tab and checked the panel text, typed “Sample” and verified the field value, and opened the modal or dialog then pressed Escape and checked the title disappeared. In Material UI we also selected Twenty in BasicSelect and used Space to toggle the first switch. In Chakra UI we clicked “Accept terms and conditions” and checked the checkbox state, then pressed ArrowRight on the slider and verified its value changed from 40 to 41.

## Reproduce

Start in the Element checkout. The following script downloads the exact demo files and installs published packages with lifecycle scripts disabled.

```sh
set -e
element=$PWD
work=$(mktemp -d)
mkdir -p "$work/mui" "$work/chakra"
cd "$work/mui"
base=https://raw.githubusercontent.com/mui/material-ui/3d16fecbc566947cdc21aace9ca408e45f01b93e/docs/data/material/components
for pair in alert:Alerts breadcrumbs:Breadcrumbs button-group:ButtonGroup buttons:Buttons cards:Card chips:Chips grid:Grid menus:Menu modal:Modal pagination:Pagination popover:Popover rating:Rating selects:Select switches:Switches tabs:Tabs text-fields:TextFields; do
  name="Basic${pair#*:}.tsx"
  curl -fsSL "$base/${pair%:*}/demos/basic/$name" -o "$name"
done
cd "$work/chakra"
base=https://raw.githubusercontent.com/chakra-ui/chakra-ui/293136e2a890547e88bb65cf7b3edac71842dd07/apps/compositions/src/examples
for part in accordion alert badge button checkbox dialog input kbd menu number-input progress skeleton slider switch tabs textarea; do
  curl -fsSL "$base/$part-basic.tsx" -o "$part-basic.tsx"
done
for app in mui chakra; do
  cd "$work/$app"
  echo '{"name":"pilot","private":true,"type":"module"}' > package.json
  npm install --ignore-scripts --no-audit --no-fund react@19.3.1 react-dom@19.3.1 @emotion/react@11.14.0 @emotion/styled@11.14.1
done
(cd "$work/mui" && npm install --ignore-scripts --no-audit --no-fund @mui/material@9.6.0)
(cd "$work/chakra" && npm install --ignore-scripts --no-audit --no-fund @chakra-ui/react@3.38.0 react-icons@5.7.0)
echo '{"layouts":{"progress-basic.tsx":"full"}}' > "$work/layout.json"
cd "$work/mui"
node "$element/bin/show-element.mjs" . --port 5314 --no-open
```

Run `node test/render-audit.mjs http://127.0.0.1:5314/ --pixels --workers 5` from another shell in Element. Stop the server. Repeat from `"$work/chakra"` on port 5315, updating the audit URL. To test the layout override restart the Chakra server with `--samples ../layout.json` and audit again. Stop the server and remove the disposable directory when finished.
