import { $, $$, byHand, still } from './dom'
import { dismiss } from './kit'

export type Tab = 'stage' | 'props'

/** The Stage | Props titles, and the change of view under them. */
export function createTabs() {
  const scroll = $('.pm-scroll')
  const foot = $('.pm-foot')
  const buttons = $$<HTMLButtonElement>('.pm-tabs [role="tab"]')
  let active: Tab = 'stage'

  /**
   * Changes what the panel shows. By hand, the new content fades in and the panel's lower edge eases to its new
   * height; the top never moves.
   */
  function swap(change: () => void, animate: boolean) {
    dismiss()
    const from = scroll.offsetHeight
    change()
    if (!animate || !from) return
    for (const part of [scroll, foot]) part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
    const to = scroll.offsetHeight
    if (from === to || still.matches) return
    scroll.style.overflow = 'hidden'
    scroll
      .animate([{ height: from + 'px' }, { height: to + 'px' }], { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
      .finished.finally(() => (scroll.style.overflow = ''))
  }

  function select(next: Tab, animate = false) {
    if (next === active) return
    swap(() => {
      active = next
      for (const button of buttons) button.setAttribute('aria-selected', String(button.dataset.tab === next))
      for (const tab of ['stage', 'props'] as const) $('#pm-tab-' + tab).hidden = $('#pm-foot-' + tab).hidden = tab !== next
      scroll.scrollTop = 0
    }, animate)
  }

  for (const button of buttons) button.onclick = (event) => select(button.dataset.tab as Tab, byHand(event))
  scroll.addEventListener('scroll', () => dismiss())

  return { swap, select }
}

export type Tabs = ReturnType<typeof createTabs>
