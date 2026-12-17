# Translation providers

We ran three [next-intl examples at fc362229](https://github.com/amannn/next-intl/tree/fc362229221bd03d67732485f51ccfcd88a5eee7/examples) as standalone Element directories. The two Next.js projects installed Next 16.5.2 and next-intl 4.17.3. The Vite project installed Vite 8.4.4 and use-intl 4.16.2. All three resolved React 19.3.1. The examples' own dictionaries supplied the translations.

| Example | Before | Zero config now | With catalogs and sample inputs | What we saw |
| --- | --- | --- | --- | --- |
| example-app-router | 2/14 painted | 11/14 painted | 12/14 painted | The German page showed “next-intl Beispiel”. The select had two options and accepted English. A translated link pointed to `/de/pfadnamen`. |
| example-pages-router | 0/5 painted | 4/5 painted | 4/5 painted | The home page said “Das ist die Startseite.” and offered “Zu Englisch wechseln”. |
| example-use-intl | 0/1 painted | 1/1 painted | 1/1 painted | The real ICU message interpolated a sample user to show “Hello Ada!”. |

The first-open audit improved from 2/20 to 16/20 without flags. Automatic provider recovery alone reached 14/20. The later pass included automatic sample props. We checked the actual English text “next-intl example” on the App Router home page and “This is the home page.” and “Switch to German” in the Pages Router. The Vite example interpolated the generated user as “Hello Sam Rivera!”. Four entries still failed without setup, including NavigationLink without a usable href.

Element looks for locale JSON files under `messages/` then `src/messages/` when the project declares exactly one of `next-intl` or `use-intl`. It prefers `en.json`, then the first filename in sorted order. A missing-context error triggers the import. To select another default or switch languages with `$showElementLocale`, register catalogs explicitly as below.

With fixtures the three remaining entries were an async layout, a route that deliberately calls `notFound()`, and the Pages Router's `_app` without an injected page component. The select check verified the control only. Element does not perform a full Next.js language navigation. We also corrected a dependency bundling issue where the package's own navigation hooks could bypass Element's Next.js shims.

## Reproduce

From the Element checkout, copy each example outside the upstream workspace. Use a disposable directory and a browser restricted to localhost. npm resolves dependency ranges at install time.

```sh
root=$PWD
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/amannn/next-intl.git "$work/src"
git -C "$work/src" checkout fc362229221bd03d67732485f51ccfcd88a5eee7
git -C "$work/src" sparse-checkout set examples/example-app-router examples/example-pages-router examples/example-use-intl
for name in app-router pages-router use-intl; do
  cp -R "$work/src/examples/example-$name" "$work/$name"
  (cd "$work/$name" && npm install --ignore-scripts --no-audit --no-fund)
done
cat >"$work/intl-samples.json" <<'JSON'
{
  "presets": {
    "src/components/NavigationLink.tsx": {"default": {"href":"/pathnames","children":"Routes"}},
    "src/components/PageLayout.tsx": {"default": {"title":"Demo","children":"Example"}}
  },
  "autoFill": ["src/components/PageLayout.tsx","src/components/NavigationLink.tsx"]
}
JSON
echo '{"autoFill":["src/App.tsx"],"props":{"user":{"name":"Ada"}}}' >"$work/user.json"
```

Run the following for each Next.js example, replacing `app-router` with `pages-router` for the second run. Stop the server between trials.

```sh
cd "$work/app-router"
node "$root/bin/show-element.mjs" . --port 5307 --no-open \
  --providers next-intl:de=messages/de.json --providers next-intl:en=messages/en.json \
  --samples ../intl-samples.json
```

For the Vite example use the same port after stopping the previous server.

```sh
cd "$work/use-intl"
node "$root/bin/show-element.mjs" . --port 5307 --no-open \
  --providers use-intl:en=messages/en.json --samples ../user.json
```

In the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5307 --pixels`. For the current zero-config audit remove all provider and sample arguments. The count measures painted output. Verify the strings and link separately. A separate regression test switches catalogs through `$showElementLocale` and checks that local component state survives.

## FormatJS

We also copied [FormatJS examples at d18ee3b7](https://github.com/formatjs/formatjs/tree/d18ee3b78298a6f860ef05b432728ea8862378f3/packages/react-intl/examples) into a separate React 19.3.1 project with react-intl 12.2.3. Hooks, Messages and HandleChange all painted with and without an outer provider. In HandleChange, selecting pt-BR changed “Select a language” to “Selecione uma linguagem”. The component's own provider took precedence.

To check the missing-provider case we added one local probe, excluded from the three upstream examples.

```tsx
import {useIntl} from 'react-intl'
export default function Price() {
  const intl = useIntl()
  return <p>{intl.formatMessage({id: 'price'}, {n: 1234.56})}</p>
}
```

Without setup the probe reported missing context. With `--providers react-intl:de=de.json --providers react-intl:en=en.json` and dictionaries containing `{"price":"Preis {n, number}"}` and `{"price":"Price {n, number}"}`, it displayed “Preis 1.234,56”.
