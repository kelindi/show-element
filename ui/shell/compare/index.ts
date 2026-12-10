import type { ShellConfig } from '../../../engine/shell'
import type { Stage } from '../../../engine/stage'
import type { Viewing } from '../../../engine/variants'
import { $, $$, h, typingIn } from '../dom'
import { darkMode, nextTheme, resolvedTheme } from '../stage/theme'
import { createStore } from '../state'
import { createAnswer } from './answer'
import { createCanvas, type Device } from './canvas'

const themeNames: Record<Stage['theme'], string> = { system: 'Auto', light: 'Light', dark: 'Dark' }
const themeIcons: Record<Stage['theme'], string> = {
  system: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.25"/><path d="M8 2.75v10.5a5.25 5.25 0 0 0 0-10.5z" fill="currentColor" stroke="none"/></svg>',
  light: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/></svg>',
  dark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75 5.5 5.5 0 1 0 13.25 9.6z"/></svg>',
}

/**
 * element compare: the overview (scan the options), Try (one option live, filling the window), and the
 * reply at the bottom of both: which one to go with, and anything you want to say.
 */
export function startCompare(config: ShellConfig) {
  document.body.dataset.mode = 'compare'
  $('#viewport-shell').hidden = true
  $('#menu').hidden = true
  $('#compare').hidden = false

  const store = createStore(config)
  const root = document.documentElement
  const question = $('.cmp-question')
  const tabs = $('.cmp-tabs')
  const themeButton = $('.cmp-theme')
  const deviceButtons = $$<HTMLButtonElement>('.cmp-device button')
  // The overview's header and Try's bar each have one; they always agree.
  const stateGroups = $$('.cmp-states')
  let shownState: string | null = null
  const canvas = createCanvas(config.frame, $('.cmp-canvas'), $('.cmp-slot'), () => answer.sync(), (board) => {
    redraw()
    store.reportError(board.variant.id, board.error)
  })
  const answer = createAnswer(store, canvas, redraw, viewing)

  const name = (id: string) => (id === 'default' ? 'Default export' : id)

  /** The states every variant renders in (`--states` over several exports); none otherwise. */
  function states() {
    return store.state.states ?? []
  }

  /** Shows every variant in the named state at once, so the comparison holds still. */
  function showState(state: string) {
    shownState = state
    render()
  }

  /** Steps every board to the next or previous state, wrapping around. */
  function stepState(by: 1 | -1) {
    const names = states().map((state) => state.name)
    showState(names[(names.indexOf(shownState ?? '') + by + names.length) % names.length])
  }

  /** What the person has on screen, sent with their answer. */
  function viewing(): Viewing {
    return { device: canvas.device, theme: resolvedTheme(store.shownStage()), state: states().length ? shownState : null }
  }

  /** Everything that follows the boards, the tried variant and the reply. */
  function redraw() {
    const variants = store.state.variants ?? []
    const trying = canvas.trying
    question.textContent = store.state.question || 'Which direction should we take?'

    // Overview labels: the letter, the caption, whether it's the one you picked, and whether it failed.
    variants.forEach((variant, index) => {
      const board = canvas.boards.get(variant.id)
      if (!board) return
      board.label.replaceChildren(
        h(
          'div',
          { className: 'cmp-label-row', title: 'Try ' + name(variant.id) + ' (' + (index + 1) + ')' },
          h('strong', { className: 'cmp-name', textContent: name(variant.id) }),
          answer.picked === variant.id ? h('span', { className: 'cmp-badge', textContent: 'Picked' }) : '',
          board.error ? h('span', { className: 'cmp-badge', data: { error: '' }, textContent: 'Error' }) : '',
        ),
        variant.caption ? h('p', { className: 'cmp-caption', textContent: variant.caption }) : '',
      )
    })

    // The state control, only when every variant renders in each state.
    for (const group of stateGroups) {
      group.replaceChildren(
        ...states().map((state) =>
          h('button', {
            type: 'button',
            role: 'radio',
            textContent: state.name,
            title: state.name + ' (↑ ↓)',
            aria: { checked: String(state.name === shownState) },
            onclick: () => showState(state.name),
          }),
        ),
      )
    }

    // Try: tabs for every variant; the picked one carries a dot.
    tabs.replaceChildren(
      ...variants.map((variant, index) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: 'cmp-tab',
            title: (variant.caption ?? name(variant.id)) + ' (' + (index + 1) + ')',
            aria: { selected: String(variant.id === trying) },
            data: answer.picked === variant.id ? { picked: '' } : {},
            onclick: () => canvas.open(variant.id),
          },
          name(variant.id),
        ),
      ),
    )
  }

  const cycleTheme = () => store.changeStage({ theme: nextTheme(store.shownStage().theme) }, true)
  themeButton.onclick = cycleTheme
  for (const button of deviceButtons) {
    button.onclick = () => {
      canvas.setDevice(button.dataset.device as Device)
      for (const other of deviceButtons) other.setAttribute('aria-checked', String(other === button))
    }
  }
  $('.cmp-back').onclick = () => canvas.close(true)

  function render() {
    const stage = store.shownStage()
    const theme = resolvedTheme(stage)
    themeButton.innerHTML = themeIcons[stage.theme]
    themeButton.setAttribute('aria-label', 'Theme: ' + themeNames[stage.theme])
    root.toggleAttribute('data-grid', stage.grid > 0)
    root.style.setProperty('--size', stage.grid + 'px')
    canvas.setColorScheme(theme)
    const list = states()
    if (!list.some((state) => state.name === shownState)) shownState = list[0]?.name ?? null
    canvas.setStateProps(list.find((state) => state.name === shownState)?.props ?? {})
    canvas.render(store.state, stage, theme)
    answer.sync()
  }

  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void answer.send()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || typingIn(event.target)) return
    const variants = store.state.variants ?? []
    const key = event.key.toLowerCase()
    const handled = (run: () => void) => {
      event.preventDefault()
      run()
    }
    if (key === 'escape') {
      if (canvas.trying) handled(canvas.close)
    } else if (canvas.trying && key === 'arrowright') handled(() => canvas.step(1))
    else if (canvas.trying && key === 'arrowleft') handled(() => canvas.step(-1))
    else if ((key === 'arrowdown' || key === 'arrowup') && states().length > 1) handled(() => stepState(key === 'arrowdown' ? 1 : -1))
    else if (/^[1-9]$/.test(key) && variants[Number(key) - 1]) handled(() => canvas.open(variants[Number(key) - 1].id))
    else if (key === 'enter' && !canvas.trying && variants.length) handled(() => canvas.open(variants[0].id))
  })

  store.onRender(render)
  darkMode.addEventListener('change', () => render())
  store.connect()
  render()
}
