# TanStack Router pilot

[Official React basic-file-based example at 68ea0b6](https://github.com/TanStack/router/tree/68ea0b6e3a8463d1f51433a7529f5f95ee296dd4/examples/react/basic-file-based) uses a checked-in route tree, pathless layouts and post loaders. Element ran standalone. No upstream source changes were needed.

| Check | Default | With synthetic data |
| --- | ---: | ---: |
| Exports with visible pixels | 10/11 | 11/11 |
| Routes with expected content | 7/10 | 10/10 |
| Separate PostErrorComponent export | 1/1 | 1/1 |
| Median first React report | 100 ms | 107 ms |

The root and home routes showed “Welcome Home!”, the anchor page showed its scroll controls and both nested branches showed their own text. Two post pages rendered TanStack’s “Failed to fetch” boundary while external traffic was blocked. The detail route requested a postId. The extra named export intentionally renders an error UI, so a blanket error-text check would also miscount.

I checked frame text again 1.5 seconds after Element’s render marker in Chromium with external traffic blocked. With the fixture I clicked **Pilot post** from the posts index and verified **Pilot body**, then clicked **Go to route B** from layout A and verified **I'm layout B!**. Check these behaviors alongside the pixel count. First-report times include three optimizer reloads in each run and can precede loader completion. These single runs do not establish a speed difference.

## Reproduce

From the Element checkout with dependencies and Playwright Chromium installed, run the following in one shell. The upstream source is pinned. The example uses dependency ranges. This run used Node 24.24.0, npm 11.21.3, React 19.3.1, @tanstack/react-router 1.171.0 and project Vite 8.4.4.

```sh
root="$PWD"
work=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/TanStack/router.git "$work/upstream"
git -C "$work/upstream" sparse-checkout set examples/react/basic-file-based
git -C "$work/upstream" checkout --detach 68ea0b6e3a8463d1f51433a7529f5f95ee296dd4
cp -R "$work/upstream/examples/react/basic-file-based" "$work/app"
cd "$work/app"
npm install --ignore-scripts --no-fund --no-audit
node "$root/bin/show-element.mjs" . --no-open --port 5272
```

In another shell at the Element root run this once per configuration.

```sh
node test/render-audit.mjs http://127.0.0.1:5272 --pixels --workers 3
```

Stop the first server with Ctrl+C. Run this in that same shell and repeat the audit. The fixture replaces only the two loader imports and supplies a detail ID. It uses one fixed response for every post ID.

```sh
cat > ../sample.json <<'JSON'
{
  "autoFill": ["src/routes/posts.$postId.tsx"],
  "props": {"postId": "7"},
  "imports": {
    "src/routes/posts.route.tsx": {
      "../posts": {
        "fetchPosts": {"$showElement": {"resolves": [{"id":"7","title":"Pilot post","body":"Pilot body"}]}}
      }
    },
    "src/routes/posts.$postId.tsx": {
      "../posts": {
        "fetchPost": {"$showElement": {"resolves": {"id":"7","title":"Pilot post","body":"Pilot body"}}}
      }
    }
  }
}
JSON
node "$root/bin/show-element.mjs" . --samples ../sample.json --no-open --port 5272
```

This exercises client-side file routing. TanStack Start server functions, generating a missing route tree, CSS fidelity, real API behavior and authentication remain outside this pilot.
