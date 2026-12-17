# TanStack Start server functions

The [official counter at aa1564a](https://github.com/TanStack/router/tree/aa1564ae045938f5796bb3e25ea4b7ee0bf3b93d/examples/react/start-counter) uses a GET loader and a POST mutation backed by a local file. It ran without app source edits on Node 24.24.0, React 19.3.1, TanStack Start 1.170.1, TanStack Router 1.171.0 and Vite 8.4.4.

| Mode | Result |
| --- | --- |
| Attached file previews | Both index and root showed the counter. Each click changed the displayed count and the file from 41 to 42. Reloading retained 42. |
| Standalone directory | Both entries stopped at the server function diagnostic. The file stayed at 41. |

Both previews exercise the same index loader through the root layout. In Chromium with external browser traffic blocked, each attached run returned HTTP 200 for GET, POST, GET and the reload GET at `/_serverFn/`. The dev server logged a not-found warning during startup probing. The actual preview loaded and the mutation persisted. The audit now explains how to attach when a standalone preview encounters a server function.

Attached previews can perform real writes. Use isolated test data. This example checks local file persistence, without testing authentication, database access or production SSR.

## Reproduce

Start in the Element checkout. The upstream revision is pinned and npm resolves dependency ranges.

```sh
root="$PWD"
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/TanStack/router.git "$work/upstream"
git -C "$work/upstream" sparse-checkout set examples/react/start-counter
git -C "$work/upstream" checkout --detach aa1564ae045938f5796bb3e25ea4b7ee0bf3b93d
cp -R "$work/upstream/examples/react/start-counter" "$work/app"
cd "$work/app"
npm install --ignore-scripts --no-audit --no-fund
echo 41 > count.txt
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5285 --strictPort &
vite_pid=$!
node "$root/bin/show-element.mjs" src/routes/index.tsx --server http://127.0.0.1:5285 --no-open
```

Wait until Vite is ready before running the final command. Open the printed Preview URL, click **Add 1 to 41?** and verify **Add 1 to 42?** after reload. Stop Element with Ctrl+C. Run `cat count.txt`, reset with `echo 41 > count.txt` and repeat with `src/routes/__root.tsx`.

Stop the preview, run `kill "$vite_pid"`, reset the file to 41 and run `node "$root/bin/show-element.mjs" . --port 5286 --no-open`. From a second terminal in the Element checkout, run `node test/render-audit.mjs http://127.0.0.1:5286 --pixels`. Expect two errors and a nonzero exit. Stop the preview and confirm the file is unchanged.
