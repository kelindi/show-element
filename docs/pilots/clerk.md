# Clerk React with offline identities

[Clerk React Quickstart at 077c2a32](https://github.com/clerk/clerk-react-quickstart/tree/077c2a32e37c38baeaba2f87e294eedfb4b08f65) has one discovered preview, `src/App.tsx`. Before automatic recovery, Clerk's `Show` reported a missing ClerkProvider. After recovery the same unmodified checkout painted 1/1, starting signed out with no flags. We verified that clicking Sign in displays a local explanation with no redirect or off-origin traffic. Switching Auth to Signed in showed Sam, then Signed out restored the button. A separate hook probe also verified Loading. The Admin role below used an optional project wrapper. This is a version-specific adapter for React SDK 6.22.2 and shared 4.54.0. The test uses React 19.3.1. No key or app server is required.

| Auth selection | Unmodified App.tsx | Separate local useAuth and useUser probe |
| --- | --- | --- |
| Signed out | Sign in | Guest no access |
| Signed in | Preview account: Sam | Sam no access |
| Admin | Preview account: Alex | Alex admin |
| Signed out again | Sign in | Guest no access |

The real Clerk hooks, role check, `Show` and signed-out button ran in Chromium. The account label is a **synthetic mount callback** in place of Clerk's hosted widget. The preview remounts the Clerk subtree when the identity changes. A project provider already covering the hook takes precedence. Automatic recovery needs both `@clerk/react` and `@clerk/shared/react` resolvable from the app. We changed roles using Element controls and observed zero off-origin browser requests. We did not exchange tokens, render the hosted account UI or test server-side access control. The role check is a UI scenario only.

## Reproduce

From the Element checkout with Playwright Chromium installed, prepare a temporary copy. The test runs through Element's standalone directory server and skips the app's normal main entry point.

```sh
root=$PWD
work=$(mktemp -d)
git clone https://github.com/clerk/clerk-react-quickstart.git "$work/app"
cd "$work/app"
git checkout --detach 077c2a32e37c38baeaba2f87e294eedfb4b08f65
npm install --no-save --ignore-scripts --no-fund --no-audit @clerk/react@6.22.2 @clerk/shared@4.54.0 react@19.3.1 react-dom@19.3.1
```

To verify first open before adding files, run `node "$root/bin/show-element.mjs" . --no-open --port 5318`. From the Element checkout run `node test/render-audit.mjs http://127.0.0.1:5318 --pixels`. Expect one visible result with ClerkProvider. Stop that server before proceeding.

Save this companion probe as `src/Status.tsx`. The official component has no role check, so this separate probe exercises Clerk's `has` with fictional membership data.

```tsx
import {useAuth, useUser} from '@clerk/react'
export default function Status(){
  const {isLoaded,isSignedIn,has} = useAuth()
  const {user} = useUser()
  if(!isLoaded) return <p>Loading</p>
  return <p>{isSignedIn ? user?.firstName : 'Guest'} {has({role:'org:admin'}) ? 'admin' : 'no access'}</p>
}
```

Run the opt-in integration test in the original shell. It starts and stops a temporary preview and blocks off-origin HTTP requests.

```sh
cd "$root"
ELEMENT_CLERK_PROJECT="$work/app" node --test test/clerk.test.mjs
```

## Optional custom roles

To check a project-provided context, save this as `element.config.jsx` in the temporary app. Project default also shows the guest fixture. Do not ship the mock in a real app.

```jsx
import { ClerkContextProvider } from '@clerk/shared/react'

export default {
  auth: {
    session: { user: { id: 'user_member', firstName: 'Sam', role: 'org:member' } },
    sessions: { Admin: { user: { id: 'user_admin', firstName: 'Alex', role: 'org:admin' } } }
  },
  wrapper({ auth, children }) {
    const user = auth?.data?.user ?? null
    const state = {
      user, userId: user?.id ?? null,
      sessionClaims: user ? { sub: user.id } : null,
      sessionId: user ? 'sess_preview' : null,
      sessionStatus: user ? 'active' : null,
      orgId: user ? 'org_preview' : null,
      orgRole: user?.role ?? null,
      orgPermissions: user ? [] : null
    }
    const clerk = {
      loaded: true,
      addListener: () => () => {},
      mountUserButton(el) { el.textContent = 'Preview account: ' + user.firstName },
      unmountUserButton(el) { el.textContent = '' }
    }
    return <ClerkContextProvider key={user?.id ?? 'guest'} clerk={clerk} initialState={state}>
      {children}
    </ClerkContextProvider>
  }
}
```

Rerun the integration test. It detects the wrapper and verifies the Admin role in place of the built-in loading check.

The test uses the installed SDK in the disposable project. Delete the disposable checkout after review.
