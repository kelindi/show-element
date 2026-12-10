// TanStack Router support for the preview frame. engine/tanstack.ts splices this after render.js in TanStack
// projects, so it is compiled by the target with the project's own @tanstack/react-router.
import { createContext as tsrCreateContext, createElement as tsrH, useContext as tsrUseContext, useEffect as tsrUseEffect, useState as tsrUseState } from 'react'
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'

function tsrPreviewError(kind, title, hint) {
  const error = new Error(title)
  error.showElement = { kind, title, hint }
  return error
}

/** A route object from createFileRoute, createRootRoute, createRoute or createLazyFileRoute. */
function isTanStackRoute(value) {
  return Boolean(
    value && typeof value === 'object' && value.options && typeof value.useParams === 'function' &&
      typeof value.useLoaderData === 'function',
  )
}

/** Path params of a full path such as /posts/$postId, /files/$ or /{-$lang}/about, and whether each is required. */
function tsrPathParams(fullPath) {
  const params = []
  for (const segment of String(fullPath ?? '').split('/')) {
    if (segment === '$') params.push({ name: '_splat', required: false })
    for (const match of segment.matchAll(/\{(-?)\$([\w$]+)\}|^\$([\w$]+)$/g)) {
      params.push({ name: match[2] ?? match[3], required: match[1] !== '-' })
    }
  }
  return params
}

function tsrChildren(route) {
  return Array.isArray(route.children) ? route.children : Object.values(route.children ?? {})
}

/**
 * The route the preview navigates to. A pathless layout (`_auth.tsx`) has no URL of its own, so it previews
 * through its index child, or its first child.
 */
function tsrTarget(route) {
  let target = route
  for (let depth = 0; depth < 10 && !target.isRoot && !target.options.path; depth++) {
    const children = tsrChildren(target)
    const next = children.find((child) => child.options.path === '/') ?? children[0]
    if (!next) break
    target = next
  }
  return target
}

/** The page's props are its path params, plus `search` for search params. */
function tsrLocation(target, props) {
  const { search, ...params } = props ?? {}
  const missing = tsrPathParams(target.fullPath).filter(
    (param) => param.required && (params[param.name] === undefined || params[param.name] === null || params[param.name] === ''),
  )
  if (missing.length) {
    const names = missing.map((param) => param.name)
    const example = JSON.stringify(Object.fromEntries(names.map((name) => [name, '…'])))
    throw tsrPreviewError(
      'route-params',
      'Choose ' + (names.length === 1 ? 'a value for ' + names[0] : 'values for ' + names.join(', ')),
      'This page’s URL is ' + target.fullPath + '. Set its params in the Props tab of the Element menu, or pass --props \'' + example + '\'.',
    )
  }
  const stringParams = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))
  return { to: target.fullPath, params: stringParams, search: search && typeof search === 'object' ? search : undefined }
}

/** The shell a Start root route renders (<html>, <head>, <body>) cannot go inside the preview's #root. */
function PreviewShell({ children }) {
  return children
}

async function tsrPageRouter(route, props, loaders) {
  let router = null
  // The app's own router (src/router.tsx): its context, default components and options apply to the preview.
  const app = loaders.router ? await loaders.router() : null
  const factory = app && [app.getRouter, app.createRouter, app.default].find((value) => typeof value === 'function')
  const created = factory ? await factory() : app?.router
  if (created && typeof created.buildLocation === 'function') router = created
  if (!router) {
    if (!loaders.routeTree) {
      throw tsrPreviewError('tanstack-route-tree', 'No generated route tree found', 'Element renders pages through routeTree.gen.ts. Run your dev server or `tsr generate` to create it, or set generatedRouteTree in tsr.config.json.')
    }
    const tree = await loaders.routeTree()
    if (!tree.routeTree) {
      throw tsrPreviewError('tanstack-route-tree', 'The route tree has no routeTree export', 'Element imports the generated route tree to render pages. Run your dev server or `tsr generate` to regenerate it.')
    }
    router = createRouter({ routeTree: tree.routeTree })
  }
  const routes = Object.values(router.routesById ?? {})
  const found = routes.includes(route) ? route : routes.find((candidate) => route.options.id && candidate.id === route.options.id)
  if (!found) {
    throw tsrPreviewError(
      'tanstack-route-tree',
      'This route isn’t in the route tree',
      'Element renders pages through your generated route tree. Run your dev server or `tsr generate` so the route tree includes this file.',
    )
  }
  if (router.routeTree?.options?.shellComponent) router.routeTree.options.shellComponent = PreviewShell
  const target = tsrTarget(found)
  const location = router.buildLocation(tsrLocation(target, props))
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [location.href] }) })
  return { router, target, key: JSON.stringify(props ?? {}) }
}

/** The page component for a route export: the app's router at the route's URL, so layouts, loaders and params run. */
function tsrPage(route, name, loaders) {
  function RoutePage(props) {
    const [state, setState] = tsrUseState({ value: null, error: null })
    tsrUseEffect(() => {
      let live = true
      tsrPageRouter(route, props, loaders).then(
        (value) => live && setState({ value, error: null }),
        (error) => live && setState({ value: null, error }),
      )
      return () => {
        live = false
      }
    }, [])
    const value = state.value
    const key = JSON.stringify(props ?? {})
    // Changed params navigate the same router, so the loaders run again for the new URL.
    const location = value ? tsrLocation(value.target, props) : null
    // Errors Element explains (a server function in a standalone preview) show Element's panel rather than
    // the route's error component.
    tsrUseEffect(() => {
      if (!value) return
      const check = () => {
        const failed = value.router.state.matches.find((match) => match.status === 'error' && match.error?.showElement)
        if (failed) setState({ value: null, error: failed.error })
      }
      check()
      return value.router.subscribe('onResolved', check)
    }, [value])
    tsrUseEffect(() => {
      if (!value || value.key === key) return
      value.key = key
      value.router.navigate({ ...location, replace: true })
    }, [value, key])
    if (state.error) throw state.error
    return value ? tsrH(RouterProvider, { router: value.router }) : null
  }
  RoutePage.displayName = name
  RoutePage.previewRoute = true
  return RoutePage
}

const TanStackChildren = tsrCreateContext(null)

function TanStackSlot() {
  return tsrUseContext(TanStackChildren)
}

/** A memory router around a plain component, so <Link> and router hooks work. Any URL renders the component. */
function TanStackComponentRouter({ path, children }) {
  const [router] = tsrUseState(() => {
    const root = createRootRoute({ component: TanStackSlot })
    const any = createRoute({ getParentRoute: () => root, path: '$' })
    return createRouter({ routeTree: root.addChildren([any]), history: createMemoryHistory({ initialEntries: [path] }) })
  })
  return tsrH(TanStackChildren.Provider, { value: children }, tsrH(RouterProvider, { router }))
}

/**
 * mountPreview's framework hooks. `config.router` (element.config) is false to render components without a
 * router, or `{ path }` to start the components' memory router at another URL.
 */
function previewFramework(config, loaders) {
  const option = config?.router
  const path = (option && typeof option === 'object' && typeof option.path === 'string' && option.path) || '/'
  return {
    adapt(exports) {
      const adapted = {}
      let preferred = null
      for (const [name, value] of Object.entries(exports ?? {})) {
        // @tanstack/router-plugin adds this null component to route files for Fast Refresh.
        if (name === 'TSRFastRefreshAnchor') continue
        if (isTanStackRoute(value)) {
          adapted[name] = tsrPage(value, name, loaders)
          preferred ??= name
        } else {
          adapted[name] = value
        }
      }
      return { exports: adapted, preferred }
    },
    wrap(element, component) {
      if (component?.previewRoute || option === false) return element
      return tsrH(TanStackComponentRouter, { path }, element)
    },
  }
}
