# Next.js pages with route inputs

Four unchanged files from [Next.js at 2868c3a1](https://github.com/vercel/next.js/tree/2868c3a13eca1a71dd1d5e28848c0a9bf2151509) ran together in an isolated Next.js 16.5.2 project with React 19.3.1. Before the change, all four errored. Afterwards, all four painted with no configuration. Chromium verified the text below with off-origin traffic blocked.

| Source under the pinned revision | Previous result | Text verified |
| --- | --- | --- |
| `examples/with-jest/app/blog/[slug]/page.tsx` | Missing params | Slug: example |
| `examples/with-zones/blog/app/blog/post/[id]/page.tsx` | Missing params | Post #1 |
| `test/e2e/app-dir-export/app/another/[slug]/page.js` | Async component | example and Visit another page |
| `test/e2e/app-dir/app-basepath/app/dynamic/[id]/page.js` | Async component | id:1 |

Element supplies synthetic plain route inputs for supported App Router page functions. Required dynamic segments use `example`, except `id` uses `1`. A required catch-all receives a one-item list. The optional catch-all is omitted. Explicit props override defaults. The preview ignores generateStaticParams.

The async transform targets default function declarations that only await direct params or searchParams inputs. Calls to app functions, server loaders, and other awaits remain unsupported. Element does not run a Next.js server. These checks cover the individual pages, excluding surrounding layouts, real redirects, authentication and data fetching.

## Reproduce

Start in Element's checkout. Use an isolated directory and a local Chromium browser.

```sh
root=$PWD
work=$(mktemp -d)
cd "$work"
git init -q source
git -C source fetch --depth=1 --filter=blob:none https://github.com/vercel/next.js.git 2868c3a13eca1a71dd1d5e28848c0a9bf2151509
for file in 'examples/with-jest/app/blog/[slug]/page.tsx' \
  'examples/with-zones/blog/app/blog/post/[id]/page.tsx' \
  'test/e2e/app-dir-export/app/another/[slug]/page.js' \
  'test/e2e/app-dir/app-basepath/app/dynamic/[id]/page.js'
do
  git -C source --literal-pathspecs checkout FETCH_HEAD -- "$file"
  target="app/app/${file#*/app/}"
  mkdir -p "$(dirname "$target")"
  cp "source/$file" "$target"
done
cd app
echo '{"name":"route-preview","dependencies":{"next":"16.5.2","react":"19.3.1","react-dom":"19.3.1"}}' > package.json
npm install --ignore-scripts --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5357 --no-open
```

Run `node test/render-audit.mjs http://127.0.0.1:5357/ --pixels` from Element's checkout in another terminal. Open the four pages to verify text. After stopping the preview, remove the disposable directory.
