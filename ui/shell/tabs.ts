import { $, $$, byHand, instantly, still } from './dom'
import { dismiss } from './kit'

export type Tab = 'stage' | 'props'

/** The Stage | Props titles, and the change of view under them. */
export function createTabs(showProps: () => void) {
  const scroll = $('.pm-scroll')
  const foot = $('.pm-foot')
  const buttons = $$<HTMLButtonElement>('.pm-tabs [role="tab"]')
  let active: Tab = 'stage'
  const transitions: Animation[] = []

  function stop() {
    for (const transition of transitions) transition.cancel()
    transitions.length = 0
  }
  still.addEventListener('change', stop)
  $('#pm-panel').addEventListener('beforetoggle', stop)

  /** Start from the visible height, then measure the new section without the previous tween pinning it. */
  function swap(change: () => void, animate: boolean) {
    dismiss()
    const from = animate && !still.matches ? scroll.offsetHeight : 0
    stop()
    change()
    if (!from) return
    const to = scroll.offsetHeight
    for (const part of [scroll, foot]) {
      transitions.push(part.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' }))
    }
    if (from === to) return
    // Keep clipping local to this animation. Interrupting it restores scrolling immediately.
    transitions.push(scroll.animate(
      [{ height: from + 'px', overflowY: 'hidden' }, { height: to + 'px', overflowY: 'hidden' }],
      { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    ))
  }

  function select(next: Tab, animate = false) {
    if (next === active) return
    swap(() => {
      active = next
      for (const button of buttons) {
        const selected = button.dataset.tab === next
        button.setAttribute('aria-selected', String(selected))
        button.tabIndex = selected ? 0 : -1
      }
      for (const tab of ['stage', 'props'] as const) $('#pm-tab-' + tab).hidden = $('#pm-foot-' + tab).hidden = tab !== next
      if (next === 'props') showProps()
      scroll.scrollTop = 0
    }, animate)
  }

  for (const [index, button] of buttons.entries()) {
    button.onclick = (event) => select(button.dataset.tab as Tab, byHand(event))
    button.onkeydown = (event) => {
      if (event.metaKey || event.altKey || event.ctrlKey || event.isComposing) return
      const next = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1)
        : event.key === 'ArrowLeft' ? buttons.at(index - 1)
        : event.key === 'ArrowRight' ? buttons[(index + 1) % buttons.length] : null
      if (!next) return
      event.preventDefault()
      instantly()
      select(next.dataset.tab as Tab)
      next.focus({ preventScroll: true })
    }
  }
  scroll.addEventListener('scroll', () => dismiss())

  return { swap, select }
}

export type Tabs = ReturnType<typeof createTabs>
