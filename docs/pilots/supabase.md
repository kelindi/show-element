# Supabase React User Management

The [official example at 7b5b0540](https://github.com/supabase/supabase/tree/7b5b05402ee7867e8a04368d9e8469fd1543dc48/examples/user-management/react-user-management) ran with React 19.3.1, Vite 7.3.8 and Supabase JS 2.120.1. With no environment settings, the SDK raised `supabaseUrl is required` for all three exports. With the setup below, Auth, Account and Avatar all painted. App.jsx has no exported component and was excluded.

In Chromium with external traffic blocked, Account displayed the disabled email field with `alex@example.invalid` and loaded Alex from the mocked profile. Changing the name to Sky and pressing Update returned HTTP 200. In Auth, submitting `test@example.invalid` with Send magic link displayed “Check your email for the login link!” All three requests stayed on the preview origin. The mock sends no email and stores no changes. This checks client behavior only. Live login, storage uploads and row-level security remain untested.

## Reproduce

Start in the Element checkout with its dependencies installed. Use an isolated copy with disposable settings. Keep the SDK URL and preview port in sync.

```sh
root=$PWD
work=$(mktemp -d)
git init -q "$work/src"
git -C "$work/src" fetch --depth=1 --filter=blob:none https://github.com/supabase/supabase.git 7b5b05402ee7867e8a04368d9e8469fd1543dc48
git -C "$work/src" checkout FETCH_HEAD -- examples/user-management/react-user-management
cp -R "$work/src/examples/user-management/react-user-management" "$work/supabase"
cd "$work/supabase"
npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
cat > .env.local <<'ENV'
VITE_SUPABASE_URL=http://127.0.0.1:5322
VITE_SUPABASE_PUBLISHABLE_KEY=fixture-only
ENV
cat > ../routes.json <<'JSON'
{
  "POST /auth/v1/otp": {"json":{}},
  "GET /rest/v1/profiles": {"json":{"username":"Alex","website":"https://example.invalid","avatar_url":null}},
  "POST /rest/v1/profiles": {"json":{}}
}
JSON
cat > ../profile.json <<'JSON'
{"autoFill":["src/Account.jsx","src/Avatar.jsx"],"presets":{
 "src/Account.jsx":{"default":{"user":{"id":"42","email":"alex@example.invalid"}}},
 "src/Avatar.jsx":{"default":{"size":120}}
}}
JSON
node "$root/bin/show-element.mjs" . --port 5322 --no-open --samples ../profile.json --mocks ../routes.json
```

From the Element checkout in a second terminal, run `node test/render-audit.mjs http://127.0.0.1:5322 --pixels`. Open the same URL for the interaction checks. After stopping the server, return to the checkout and remove the temporary directory created above.
