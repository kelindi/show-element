import type { Viewing } from '../../../engine/variants'
import { $, h } from '../dom'
import type { Store } from '../state'
import { createStrip, stripLabel } from './strip'
import type { Canvas } from './canvas'

/**
 * The reply to the agent: which variant to go with, if any, and anything you want to say. Picking is one
 * click from anywhere; the words are optional. Without a pick, the words ask for another round. It stays
 * read-only until the agent starts a new round. `viewing` says what was on screen when it was sent.
 */
export function createAnswer(store: Store, canvas: Canvas, redraw: () => void, viewing: () => Viewing) {
  const form = $<HTMLFormElement>('.cmp-reply')
  const options = createStrip($('.cmp-go-options', form), 'reply')
  const note = $<HTMLInputElement>('.cmp-comment', form)
  const submit = $<HTMLButtonElement>('.cmp-submit', form)
  const status = $('.cmp-sent', form)
  let go: string | null = null
  let sending = false
  let round = store.state.round

  const sent = () => store.state.choice !== null
  const ids = () => (store.state.variants ?? []).map((variant) => variant.id)
  const hasAnswer = () => Boolean(go || note.value.trim())

  function syncSubmit() {
    submit.disabled = sent() || sending || !hasAnswer()
    const choice = go && !note.value.trim() ? go : null
    const label = choice && choice.length <= 16 ? 'Go with ' + choice : 'Send'
    const detail = choice && label === 'Send' ? 'Send choice: ' + choice : ''
    if (submit.title !== detail) submit.title = detail
    if (submit.textContent !== label) submit.textContent = label
  }

  function sync() {
    const done = sent()
    document.body.toggleAttribute('data-answered', done)
    form.toggleAttribute('data-sent', done)
    status.textContent = done ? (store.state.choice?.go ? 'Sent: go with ' + store.state.choice.go + '.' : 'Sent. The agent’s on it.') : ''
    options.update(ids(), go, id => {
      const label = id === 'default' ? 'Default' : id
      return h('button', {
        type: 'button', role: 'radio', className: 'cmp-go-option',
        aria: { label }, title: label, onclick: () => pick(id),
      }, stripLabel(label))
    })
    for (const button of options.buttons.values()) button.disabled = done || sending
    note.placeholder = go ? 'Anything to change? (optional)' : 'Not quite? Say what to try next…'
    note.disabled = done || sending
    syncSubmit()
    for (const board of canvas.boards.values()) board.element.toggleAttribute('data-picked', board.variant.id === go)
    redraw()
  }

  /** Picks a variant to go with; picking it again clears the pick. */
  function pick(id: string) {
    if (sent()) return
    go = go === id ? null : id
    sync()
  }

  /** A new round (the agent changed the variants or the question) starts with a blank reply. */
  function reset() {
    if (store.state.choice) {
      go = store.state.choice.go
      note.value = store.state.choice.comment
    } else if (round !== store.state.round) {
      go = null
      note.value = ''
    }
    round = store.state.round
    if (go && !ids().includes(go)) go = null
  }

  async function send() {
    if (sent() || sending || !hasAnswer()) return
    sending = true
    sync()
    await store.answer({ go, comment: note.value, viewing: viewing() })
    sending = false
    sync()
  }

  form.onsubmit = (event) => {
    event.preventDefault()
    void send()
  }
  note.oninput = syncSubmit

  return {
    send,
    get picked() {
      return go
    },
    get draft() {
      return sent() ? undefined : { go, comment: note.value }
    },
    sync(draft?: { go: string | null; comment: string }) {
      reset()
      if (draft && !sent()) {
        go = draft.go
        note.value = draft.comment
      }
      sync()
    },
  }
}
