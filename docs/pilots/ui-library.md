# shadcn/ui Radix components

[New York registry at e6e247e](https://github.com/shadcn-ui/ui/tree/e6e247e855b0a72d056db5645541a39399ddf6da/apps/v4/registry/new-york-v4/ui) · 13 unmodified TSX files in an isolated React 19 project · 49 exports. Chromium ran with external traffic blocked. This tests component behavior without the documentation app or its Tailwind theme. It does not measure visual fidelity to the site.

| Standalone directory | Painted | Empty | Errors |
| --- | ---: | ---: | ---: |
| Before automatic Tabs, Select and Tooltip context | 8 | 27 | 14 |
| After context and positioning fixes | 13 | 35 | 1 |
| After fixes with initial sample props | 18 | 30 | 1 |
| Same 49 exports with a controlled FormField and additional labels | 26 | 23 | 0 |

Thirteen missing-context errors came from individual Radix parts. Element now supplies the missing ancestors only on recognized errors. Standalone Select and Popover content originally mounted above the viewport at y = −36 px. A hidden anchor gives the library a position to measure. After the fix SelectItem and SelectLabel appeared at y = 361 px and PopoverContent at y = 365 px in the test viewport. The initial samples still failed on FormField. The final run added a live React Hook Form instance and a controller render callback. The other gains came from additional text props. All 49 reported, including five frame reloads. Empty providers, lists, portals and unlabeled parts can be expected without composition. An empty output alone does not establish success.

## Reproduce

From the Element checkout, prepare a disposable project.

```sh
element=$PWD
work=$(mktemp -d)
mkdir -p "$work/app/ui"
cd "$work/app"
base=https://raw.githubusercontent.com/shadcn-ui/ui/e6e247e855b0a72d056db5645541a39399ddf6da/apps/v4/registry/new-york-v4/ui
for part in input switch checkbox button tooltip label textarea slider dialog popover tabs form select; do
  curl -fsSL "$base/$part.tsx" -o "ui/$part.tsx"
done
echo '{"name":"element-shadcn-pilot","private":true,"type":"module"}' > package.json
echo '{"compilerOptions":{"baseUrl":".","paths":{"@/registry/new-york-v4/*":["./*"]},"jsx":"react-jsx"}}' > tsconfig.json
npm install --ignore-scripts --no-fund --no-audit react@19.3.1 react-dom@19.3.1 radix-ui@1.8.4 class-variance-authority@0.7.1 lucide-react@1.93.0 react-hook-form@7.93.0 clsx@2.1.1 tailwind-merge@3.7.3 cn@0.2.6
node "$element/bin/show-element.mjs" . --no-open --port 5301
```

From another terminal at the Element checkout, run `node test/render-audit.mjs http://127.0.0.1:5301 --pixels --workers 7`. The remaining FormField error causes a nonzero exit. Stop the first server and repeat the audit after running these commands from the disposable app.

```sh
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs'
const presets = {
  "ui/tabs.tsx": {"TabsContent":{"value":"one","children":"Tab contents"},"TabsTrigger":{"value":"one","children":"First tab"}},
  "ui/button.tsx": {"Button":{"children":"Save"}},
  "ui/input.tsx": {"Input":{"placeholder":"Type here"}},
  "ui/tooltip.tsx": {"TooltipContent":{"children":"Help text"},"TooltipTrigger":{"children":"Help"}},
  "ui/select.tsx": {"SelectItem":{"value":"green","children":"Green"},"SelectLabel":{"children":"Colors"},"SelectTrigger":{"children":"Choose a color"}},
  "ui/dialog.tsx": {"DialogTitle":{"children":"Welcome"}},
  "ui/popover.tsx": {"PopoverContent":{"children":"Details"}},
  "ui/form.tsx": {"FormLabel":{"children":"Full name"}},
}
writeFileSync('../samples.json',JSON.stringify({presets,autoFill:Object.keys(presets)}))
JS
node "$element/bin/show-element.mjs" . --no-open --port 5301 --samples ../samples.json
```

## Controller and label pass

Keep the initial samples for comparison. In the disposable app, run this after stopping the initial server. The additional presets reuse the same pinned components.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const { presets } = JSON.parse(readFileSync('../samples.json', 'utf8'))
presets['ui/form.tsx'].FormField = {
  name: 'displayName', defaultValue: 'Ada',
  form: { $showElement: 'sample:form' },
  render: { $showElement: 'sample:form-input' }
}
const labels = {
  dialog: { DialogContent: 'Delete this draft?', DialogDescription: 'This will remove your unsaved changes.', DialogTrigger: 'Open draft' },
  form: { FormDescription: 'Shown on your public profile.', FormMessage: 'Enter at least two characters.' },
  label: { Label: 'Display name' },
  popover: { PopoverTitle: 'Booking details', PopoverDescription: 'Tuesday, 5 PM', PopoverTrigger: 'Details' }
}
for (const [file,entries] of Object.entries(labels)) {
  const target = presets['ui/' + file + '.tsx'] ??= {}
  for (const [name,children] of Object.entries(entries)) target[name] = { children }
}
presets['ui/textarea.tsx'] = { Textarea: { placeholder: 'Add a note' } }
presets['ui/select.tsx'].SelectValue = { placeholder: 'Choose a color' }
writeFileSync('../fields.json',JSON.stringify({presets,autoFill:Object.keys(presets)}))
JS
node "$element/bin/show-element.mjs" . --no-open --port 5301 --samples ../fields.json
```

Repeat the pixel audit. In Chromium, FormField initially showed **Ada**. We typed **Grace**, blurred the input and verified both its live value and React-updated value attribute. Choosing **Remount** restored **Ada**. This uses the library's real Controller with a preview-supplied text input. The sample does not provide a submission endpoint or support file or checkbox values.

For the interaction check we entered **Preview** in Input, clicked Checkbox and Switch to verify `aria-checked=true`, then clicked TabsTrigger and checked `aria-selected=true`. We verified visible text and bounds in the viewport for TabsContent, SelectItem, SelectLabel, SelectTrigger, TooltipContent, TooltipTrigger, DialogTitle, PopoverContent and FormLabel. These checks cover standalone parts. They do not establish end-to-end form submission or keyboard behavior across an assembled widget.
