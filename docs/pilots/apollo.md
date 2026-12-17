# Apollo Client

Element ran two unmodified components from [Apollo Client's Next.js integration tests at 21609f56](https://github.com/apollographql/apollo-client/tree/21609f562bf6201b9170771263462c659d2bf077/integration-tests/next/src) in a standalone preview with React 18.3.1, Next.js 15.5.9, Apollo Client 4.1.3, GraphQL 16.12.0 and RxJS 7.8.2. The app's outer providers were intentionally omitted.

| Upstream component | Without fixture | With normalized cache |
| --- | --- | --- |
| `pages/pages-no-ssr.tsx` using `useQuery` | Missing Apollo client | Aurora product row |
| `app/cc/page.tsx` using `useSuspenseQuery` | Missing Apollo client | Aurora product row |

Both pages updated to **Luna** after editing the title in the sample file. A separate local component called `refetch()` and `client.mutate()`. Both rejected with the local offline message. With external traffic blocked in Chromium, there were no attempted GraphQL or external requests in that check.

## Reproduce

From the Element checkout, create a disposable copy of the two components.

```sh
root=$PWD
work=$(mktemp -d)
mkdir -p "$work/app/src/pages" "$work/app/src/app/cc"
cd "$work/app"
base=https://raw.githubusercontent.com/apollographql/apollo-client/21609f562bf6201b9170771263462c659d2bf077/integration-tests/next
for file in src/pages/pages-no-ssr.tsx src/app/cc/page.tsx; do
  curl -fsSL "$base/$file" -o "$file"
done
echo '{"name":"apollo-pilot","type":"module","private":true}' >package.json
npm install --ignore-scripts --no-fund --no-audit react@18.3.1 react-dom@18.3.1 next@15.5.9 @apollo/client@4.1.3 graphql@16.12.0 rxjs@7.8.2
node --input-type=module <<'JS'
import {writeFileSync} from 'node:fs'
const files = ['src/pages/pages-no-ssr.tsx', 'src/app/cc/page.tsx']
const props = {
  $showElementApolloCache: {
    ROOT_QUERY: {__typename: 'Query', products: [{__ref: 'Product:1'}]},
    'Product:1': {__typename: 'Product', id: '1', title: 'Aurora'}
  }
}
const presets = Object.fromEntries(files.map(file => [file, {default: props}]))
writeFileSync('../samples.json', JSON.stringify({autoFill: files, presets}, null, 2))
JS
node "$root/bin/show-element.mjs" . --no-open --port 5316 --samples ../samples.json
```

In the Element checkout, run `node test/render-audit.mjs http://127.0.0.1:5316/ --pixels --expect-text Aurora`. To reproduce the baseline, restart the directory server without `--samples`. The two missing-client errors give a nonzero exit.

## Limits

The fixture is an explicit normalized cache snapshot for the library's default InMemoryCache. Aliases and query variables need the appropriate Apollo store keys. Use synthetic records only. Changing the snapshot, role, export or reset key creates a new client. Unrelated prop edits preserve it.

The fixture client has no network transport. Cache misses and network-only operations get an error from its link, which a component may handle by showing its own fallback. A nested provider, explicit client, unrelated fetch or server loader is outside its scope. No live GraphQL endpoint, production authentication, custom type policies or server rendering was tested.
