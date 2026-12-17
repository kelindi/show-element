# Next.js App Router pilot

[Next.js blog starter at 2868c3a1](https://github.com/vercel/next.js/tree/2868c3a13eca1a71dd1d5e28848c0a9bf2151509/examples/blog-starter) exercises CSS modules, Tailwind, TypeScript aliases, Next image and link components, a client theme switcher and server-side markdown loading. Tested in standalone Element with Node 24.24.0, Next 16.5.2, React and React DOM 19.3.1 and Tailwind 3.4.19.

| Full directory pass | Painted | Empty | Error | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| Automatic props disabled | 6 | 5 | 9 | 0 |
| Current defaults without setup | 12 | 4 | 4 | 0 |
| Shared synthetic props | 12 | 4 | 4 | 0 |
| Explicit presets, mock post API and theme initialization added | 17 | 2 | 1 | 0 |

These counts cover all 20 discovered entries across 19 files. The pixel check detects visual variation. It can count an image placeholder. In a separate Chromium check on the configured preview, HeroPost displayed February 3, 2026 and both images loaded with natural widths of 2000 and 100 pixels. Clicking ThemeSwitcher changed the saved mode from system to dark.

## First open with no setup

We compared the same installed checkout with the defaults and with `--samples` pointing to an empty JSON object (`{}`). With the defaults, date-fns formatted January 15, 2026 in DateFormatter, HeroPost, PostHeader and PostPreview. Chromium also showed Sam Rivera in all three post components. No image files, posts or theme scripts were supplied. The theme switcher and root layout still require the theme bootstrap. Two page entries still import Node-only code.

## What mattered

- A valid date, author and post list fixed five crashes. Article content made PostBody visible. Optional children needed explicit presets for Container and PostTitle.
- ThemeSwitcher and RootLayout both reported a props error for `updateDOM is not a function`. They actually depended on a script installed by the app. Calling the same initialization function from the preview config fixed both.
- Two routes imported a module that reads local files. Substituting synthetic posts let the synchronous homepage render. The dynamic post route remained blocked as an async Server Component. Element did not run a Next.js server.
- The two empty results were NoFOUCScript, a nonvisual helper discovered as a component, and SectionSeparator, a single horizontal rule. Review the separator manually before counting it as visible.

## Reproduce

Start at the Element checkout with dependencies and Playwright Chromium installed. Use a fresh disposable copy. The starter has floating dependency ranges, so the install pins the main runtime versions used in the pilot.

```sh
root=$PWD
work=$(mktemp -d)
cd "$work"
git init -q source
git -C source fetch --depth=1 --filter=blob:none https://github.com/vercel/next.js.git 2868c3a13eca1a71dd1d5e28848c0a9bf2151509
git -C source checkout FETCH_HEAD -- examples/blog-starter
cp -R source/examples/blog-starter app
cd app
npm install --ignore-scripts --no-audit --no-fund --no-save next@16.5.2 react@19.3.1 react-dom@19.3.1 tailwindcss@3.4.19

audit() (
  name=$1
  shift
  node "$root/bin/show-element.mjs" . --port 5271 --no-open "$@" > "../$name.log" 2>&1 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true' EXIT
  for attempt in $(seq 1 60)
  do
    curl -fs http://127.0.0.1:5271/__show_element__/ >/dev/null && break
    sleep 0.25
  done
  node "$root/test/render-audit.mjs" http://127.0.0.1:5271 --pixels --workers 3 > "../$name.jsonl"
)
audit base
```

Each audit exits nonzero when errors remain. Keep each JSONL output separate. For the next two passes, stay in the same app directory.

```sh
node <<'JS'
const post = {title:"Sample post",date:"2026-02-03",slug:"hello-world",excerpt:"Example text",coverImage:"/assets/blog/hello-world/cover.jpg",author:{name:"Sam",picture:"/assets/blog/authors/jj.jpeg"}}
const props = {...post,...post.author,src:post.coverImage,dateString:post.date,posts:[post],content:"<p>Example article</p>",children:"Example heading"}
const autoFill = require("fs").readdirSync("src/app/_components").filter(f=>f.endsWith(".tsx")).map(f=>"src/app/_components/"+f)
require("fs").writeFileSync("../samples.json", JSON.stringify({props,autoFill}))
const presets = {
  "src/app/_components/container.tsx": {default:{children:"Example content"}},
  "src/app/_components/post-title.tsx": {PostTitle:{children:post.title}},
  "src/app/posts/[slug]/page.tsx": {default:{params:{slug:post.slug}}}
}
const api = {
  getAllPosts: {$showElement:{returns:[post]}},
  getPostBySlug: {$showElement:{returns:{...post,content:"Example body"}}}
}
const imports = {
  "src/app/page.tsx":{"@/lib/api":api},
  "src/app/posts/[slug]/page.tsx":{"@/lib/api":api}
}
require("fs").writeFileSync("../extended.json",JSON.stringify({props,autoFill:[...autoFill,"src/app/posts/[slug]/page.tsx"],presets,imports}))
JS
audit sampled --samples ../samples.json

cat > element.config.tsx <<'EOF'
import { NoFOUCScript } from "./src/app/_components/theme-switcher"
NoFOUCScript("nextjs-blog-starter-theme")
export default {}
EOF
audit extended --samples ../extended.json
```
