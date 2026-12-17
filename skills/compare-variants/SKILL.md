---
name: compare-variants
description: Show UI options as real, rendered React components side by side and let the person pick, instead of describing options in text. Use whenever a UI decision has more than one reasonable answer (layout, hierarchy, copy, density, a component's states) in a React project, or the person asks to see options, variations, alternatives or directions.
---

# Compare variants with Element

When a UI choice is open, don't list options in prose and ask. Build each option as a real component in the
project, open them side by side with Element, and wait for the person's pick. Element renders them with
the project's own build, styles and components, so what they choose between is what will ship.

## 1. Write the variants

Work from the app package, even in a monorepo. For a comparison of states, pass the existing component
file directly with `--states`. For new designs, use one file per question under `.element/scratch/` and
leave it untracked. Each variant is a component export with a doc comment for its caption.

```tsx
// .element/scratch/checkout-cta.tsx
import { Button } from '../../src/components/Button'
import '../../src/index.css' // if the project's global styles aren't picked up automatically

/** Full-width solid button: the loudest option, price inside the label. */
export const A = () => <Button size="lg" className="w-full">Pay $42.00</Button>

/** Quieter button with the price set apart, so the total reads first. */
export const B = () => (
  <div className="flex items-center justify-between gap-4">
    <span className="text-lg font-semibold">$42.00</span>
    <Button>Pay</Button>
  </div>
)
```

- 2 to 4 variants. Make them genuinely different directions, not one idea with tweaked padding.
- Redesigning something that already exists? Put what ships today in the lineup as the baseline, with a
  re-export: `/** What ships today. */ export { Nav as Current } from '../../src/components/Nav'`.
- Use the project's real components, tokens and classes. Variants that ignore the design system are useless.
- Captions say what each variant is betting on, in one sentence. They are the only text the person reads. The name is already above the caption; don't repeat it.
- Name exports `A`, `B`, `C` unless descriptive names read better.
- To compare one component in several states instead, pass `--export Name --states '{"Empty":{},"Long text":{"title":"…"}}'`.
- When the variants should hold up in several states (each nav logged in and out, each card empty and full),
  pass `--states` without `--export`: every variant renders in every state, and the person switches all of
  them between states at once. Write the variants to take those props.

## 2. Show them and wait

```sh
npx --yes show-element@latest compare .element/scratch/checkout-cta.tsx --question "Which checkout button?"
```

- In a Vite project, the app's dev server must be running (Element attaches to it); other projects need nothing.
- It opens the page in the person's browser, prints `Preview <url>` (or `Element <url>`) and `API <url>` on stderr,
  then waits. Run it in the background or with a long timeout: it only ends when the person answers.
- If your environment has its own browser or preview pane, pass `--no-open` and open the URL there instead.
- In terminal-browser, leave the viewport matched to the pane. Use Element's device controls to check
  widths. A fixed landscape viewport can stretch the whole comparison in a tall split.
- After a browser opens the page, check every variant and requested state when possible. Watch stderr for
  `element compare: B failed: <error>`. Errors appear once per round after rendering. Check that the cards
  show the intended data, since a signed-out session or disabled queries can leave them empty.
- Use `--auth signed-out` or `--auth signed-in` for an offline identity with supported auth providers.
  Verify what each variant shows. A synthetic session cannot authorize backend requests.
- Directory sample defaults do not apply to comparisons. Use `--props`, `--states` or a `--samples` file
  with the project-relative variant filename in `autoFill`. Explicit state props take precedence.
- If a variant fails, check its props and imports first. For missing context, check `element.config.*`,
  tests and stories. Reuse just the needed providers in the scratch file with local fixtures. Preserve
  existing wrappers and avoid app startup code, live credentials and writes. Save and verify again.
- If you have the `show_compare` tool (from `show-element mcp`), run the command with `--keep --no-open` in the
  background and call `show_compare` with the API URL: the options appear in the chat as pictures to pick from,
  with a link to the live page. Then end your turn with one line at most; the chat already shows the captions.
  Their answer arrives as their next message ("Go with B: …"). For another round, save the scratch file and call
  `show_compare` again.
- Show the person the URL. They scan the variants on a canvas, open one to use it at real size, pick one and say
  anything they'd change. Tell them in one line what you're asking. Don't repeat the captions.

## 3. Read the answer

The command exits with one line of JSON on stdout:

```json
{"file":".element/scratch/checkout-cta.tsx","go":"B","comment":"but with A's headline","viewing":{"device":"phone","theme":"dark","state":null}}
```

- `go`: the variant they chose, or null if none of them is right yet.
- `comment`: what they want changed, in their own words. They may refer to parts of any variant ("A's headline");
  you wrote the variants, so resolve those yourself. Follow their words over your own preferences.
- `viewing`: what was on screen when they answered: the width they tried it at (`desktop`, `tablet` or `phone`),
  the theme (`light` or `dark`), and the state when every variant ran in each state (otherwise null).
  If `viewing.auth` is present, use that mock mode or fixture name with `--auth` to reproduce the same view. Read
  their comment against it: "feels cramped" on `phone` is about the narrow layout.

## 4. Iterate or finish

- If `go` is null, rewrite the scratch file with a new round built from their answer and
  rerun the command above. For several rounds, run it once with `--keep`. Every save of the file
  starts a new round in the same tab, each answer is printed as a JSON line, and
  `curl -s "<API>/choice?wait=600"` waits for the next one.
- When there's a `go`, build that variant into the real component or page with their comment applied. Delete
  only the scratch file you created. If the comment changes it substantially, show one more round first.
