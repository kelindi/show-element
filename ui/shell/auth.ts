import type { AuthMode } from '../../engine/stage'
import { $, h } from './dom'
import type { Store } from './state'

export function hasAuthMocks() {
  const routes = document.documentElement.dataset.elementRoutes
  return Boolean(routes && routes !== '[]')
}

export function showAuth(store: Store) {
  return Boolean(store.config.auth || store.config.stage.auth || hasAuthMocks())
}

// Module imports can request data before the renderer's ready handshake.
// An empty value tells the frame to wait for the first session snapshot.
export function publishFrameAuth(frame: HTMLIFrameElement, revision: number, auth?: AuthMode) {
  const mode = revision < 0 ? '' : auth ?? 'auto'
  if (frame.dataset.elementAuth !== mode) frame.dataset.elementAuth = mode
}

export function pauseFrameMedia(frame?: HTMLIFrameElement) {
  frame?.contentDocument?.querySelectorAll<HTMLMediaElement>('audio, video').forEach(media => {
    if (!media.paused && !media.ended) media.pause()
  })
}

// A navigation keeps its old document alive until the new response arrives.
// Block both pointer and keyboard interaction during that interval.
export function hidePreviousRole(frame: HTMLIFrameElement, theme: string) {
  frame.inert = true
  pauseFrameMedia(frame)
  const surface = frame.parentElement!
  surface.setAttribute('aria-busy', 'true')
  surface.style.colorScheme = theme
}

export function revealCurrentRole(frame: HTMLIFrameElement, auth: AuthMode = 'auto') {
  if (frame.contentDocument?.documentElement?.dataset.elementAuth !== auth) return false
  if (frame.inert) {
    frame.inert = false
    frame.parentElement!.removeAttribute('aria-busy')
  }
  return true
}

const modes: { value: AuthMode; label: string }[] = [
  { value: 'auto', label: 'Project default' },
  { value: 'signed-in', label: 'Signed in' },
  { value: 'signed-out', label: 'Signed out' },
  { value: 'loading', label: 'Loading' },
]

export function authModes(names: string[]) {
  if (!names.length) return modes
  return [...modes, ...names.map(name => ({ value: `session:${name}` as const, label: name }))]
}

/** Keep the overview and Try controls on the same session as all the boards. */
export function compareAuth(store: Store) {
  if (!store.config.mocksFile && !showAuth(store)) return () => {}
  const controls = ['.cmp-head', '.cmp-view'].map(selector => {
    const select = h('select', { aria: { label: 'Mock auth' } })
    select.onchange = () => store.changeStage({ auth: select.value as AuthMode })
    const name = h('span', { aria: { hidden: 'true' } })
    const label = h('label', { className: 'cmp-auth' }, name, select)
    label.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5" r="2.7"/><path d="M2.7 14a5.3 4.5 0 0 1 10.6 0"/></svg>')
    $(selector).append(label)
    return { label, select, name }
  })
  let shown: string[] | undefined
  return (auth: AuthMode = 'auto') => {
    if (shown !== store.authSessions) {
      shown = store.authSessions
      const options = authModes(shown)
      for (const { select } of controls) {
        select.replaceChildren(...options.map(({ value, label }) => h('option', { value, textContent: label })))
      }
    }
    for (const { label, select, name } of controls) {
      label.hidden = !showAuth(store)
      select.value = auth
      const text = select.selectedOptions[0]?.textContent ?? auth
      name.textContent = auth === 'auto' ? '' : text
      label.title = 'Auth: ' + text
      label.dataset.auth = auth
    }
  }
}
