# Vercel Commerce

[Commerce at f7521d57](https://github.com/vercel/commerce/tree/f7521d57d29f0eb3d23c1399cf9bb299d61fcd21) ran in standalone Element with Next.js 15.6.0-canary.60, React 19.0.0 and Tailwind CSS 4.3.5. The audit covered the 33 entries under `components/`. It excluded the app routes. Chromium could reach only the local preview server.

| Setup | Painted | Empty | Errors | Unconfirmed |
| --- | ---: | ---: | ---: | ---: |
| Before automatic props | 9 | 5 | 19 | 0 |
| Same checkout with automatic props, no flags or fixtures | 18 | 7 | 8 | 0 |
| Automatic props and local context discovery | 20 | 7 | 6 | 0 |
| Synthetic catalog, cart wrapper and props | 26 | 2 | 5 | 0 |

We repeated the same 33 previews with no wrapper, sample files or provider flags. Eight formerly failing exports painted and three became empty. The ninth new visible result was a cart provider displaying only “Sample content”. Chromium verified generated titles in both footer exports and the search filter item, plus $24.00 USD in Price. At that stage three exports needed CartProvider, four are async Server Components and one uses Node-only code. The gallery and product grid have no images or inventory by default. Passing `--samples` with an empty JSON object disables automatic props. It leaves provider discovery active.

We then repeated both sides of the context discovery comparison using the same checkout with no flags. Element found the real CartProvider in `components/cart/cart-context.tsx` and supplied a stable promise resolving to undefined, allowed by the declared input type. The product description showed Title, $24.00 USD and Out Of Stock. The standalone AddToCart showed Out Of Stock too. The modal still tried to run the server action `createCartAndSetCookie`, counted as an error. The remaining five errors were four async Server Components and one Node-only import. The manual fixture below exercises a populated catalog and modal interaction.

The configured pass below uses project-specific fixtures. The rendering fix addressed interactions that a pixel count missed.

Before the fix, **Next product image** left the gallery on Blue and choosing Red did not update the variant selector. Both components use `router.replace('?…')` from `next/navigation`. Element now updates `useSearchParams()` in memory for same-path query changes via `push` and `replace`. It keeps the frame URL intact and resets the query on remount. This does not implement cross-page navigation, history traversal, or fetching new Server Component payloads.

## Browser checks

- Gallery switched from Blue to Red. Both local SVGs loaded at 300 pixels wide.
- **Red** gained the selected ring in VariantSelector and ProductDescription. The latter also showed Travel mug and $24.00 USD.
- **Open cart** showed “Your cart is empty.” Escape dismissed it.
- At 390 × 840, **Open mobile menu** showed the Catalog link and **Close mobile menu** hid it. This responsive control was one of the two empty results in the desktop audit. The other was WelcomeToast.

Four async Server Components remained unsupported (Carousel, ThreeItemGrid, Navbar and Footer). The Open Graph image component imports a Node-only path helper. We did not exercise Shopify, checkout, cart mutations or Server Actions. A painted entry can contain only sample children.

## Reproduce

From the Element checkout, use a disposable copy. npm resolved package ranges with lifecycle scripts disabled.

```sh
root=$PWD
d=$(mktemp -d)
git clone https://github.com/vercel/commerce.git "$d/app"
git -C "$d/app" checkout f7521d57d29f0eb3d23c1399cf9bb299d61fcd21
cd "$d/app"
npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund
node "$root/bin/show-element.mjs" . --port 5303 --no-open
```

In a second shell in the Element checkout set `d` to the temporary directory above. Run the audit and expect a nonzero exit for the failed entries.

```sh
node test/render-audit.mjs http://127.0.0.1:5303/ --pixels --filter components/ --workers 4 > "$d/before.jsonl"
```

Stop the server. In the original shell, create these fixtures and restart.

```sh
cd "$d"
cat > "$d/app/element.config.tsx" <<'EOF'
import { CartProvider } from './components/cart/cart-context'
const cartPromise = Promise.resolve({id:'sample',lines:[],totalQuantity:0})
export default {wrapper:({children})=><CartProvider cartPromise={cartPromise}>{children}</CartProvider>}
EOF
node --input-type=module <<'JS'
import fs from 'node:fs'
const menu=[{title:'Shop',path:'/shop'},{title:'Catalog',path:'/catalog'}]
const images=['Blue','Red'].map((altText,i)=>({altText,src:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect fill="'+altText+'" width="300" height="300"/></svg>')}))
const options=[{id:'color',name:'Color',values:['Blue','Red']}]
const variants=options[0].values.map(value=>({id:value,availableForSale:true,selectedOptions:[{name:'Color',value}]}))
const price={amount:'24',currencyCode:'USD'}
const product={title:'Travel mug',handle:'mug',options,variants,availableForSale:true,featuredImage:{...images[0],url:images[0].src},priceRange:{maxVariantPrice:price}}
const item={merchandise:{id:'Blue',product},quantity:1}
const props={options,variants,images,product,products:[product],menu,list:menu,title:'Travel mug',...price,html:'<p>Hello</p>',children:'Card',item,type:'plus'}
const files={'components/layout/search/filter/item.tsx':{item:menu[0]},'components/layout/footer-menu.tsx':{item:menu[0]}}
const autoFill=[...new Set(fs.readFileSync('before.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l).file))]
fs.writeFileSync('sample.json',JSON.stringify({autoFill,props,files,presets:{'components/grid/index.tsx':{default:{children:'Demo card'}},'components/loading-dots.tsx':{default:{className:'bg-black'}}}},null,2))
JS
cd "$d/app"
node "$root/bin/show-element.mjs" . --port 5303 --no-open --samples ../sample.json
```

Repeat the audit in the second shell with `after.jsonl` as the destination. Try the browser checks with external traffic blocked. Stop Element with Ctrl+C before removing the disposable checkout.
