import type { Viewing } from '../../../engine/variants'
import { $, h } from '../dom'
import type { Store } from '../state'
import type { Canvas } from './canvas'

/**
 * The reply to the agent: which variant to go with, if any, and anything you want to say. Picking is one
 * click from anywhere; the words are optional. Without a pick, the words ask for another round. It stays
 * read-only until the agent starts a new round. `viewing` says what was on screen when it was sent.
 */
export function createAnswer(store: Store, canvas: Canvas, redraw: () => void, viewing: () => Viewing) {
  const form = $<HTMLFormElement>('.cmp-reply')
  const options = $('.cmp-go-options', form)
  const note = $<HTMLInputElement>('.cmp-comment', form)
  const submit = $<HTMLButtonElement>('.cmp-submit', form)
  const status = $('.cmp-sent', form)
  let go: string | null = null
  let sending = false
  let wasSent = false

  const sent = () => store.state.choice !== null
  const ids = () => (store.state.variants ?? []).map((variant) => variant.id)
  const hasAnswer = () => Boolean(go || note.value.trim())

  function sync() {
    const done = sent()
    document.body.toggleAttribute('data-answered', done)
    form.toggleAttribute('data-sent', done)
    status.textContent = done ? (store.state.choice?.go ? 'Sent: go with ' + store.state.choice.go + '.' : 'Sent. The agent’s on it.') : ''
    options.replaceChildren(
      ...ids().map((id) =>
        h('button', {
          type: 'button',
          role: 'radio',
          className: 'cmp-go-option',
          textContent: id === 'default' ? 'Default' : id,
          disabled: done,
          aria: { checked: String(go === id) },
          onclick: () => pick(id),
        }),
      ),
    )
    note.placeholder = go ? 'Anything to change? (optional)' : 'Not quite? Say what to try next…'
    note.disabled = done
    submit.disabled = done || sending || !hasAnswer()
    submit.textContent = go && !note.value.trim() ? 'Go with ' + go : 'Send'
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
    if (wasSent && !sent()) {
      go = null
      note.value = ''
    }
    wasSent = sent()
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
  note.oninput = sync

  return {
    send,
    get picked() {
      return go
    },
    sync() {
      reset()
      sync()
    },
  }
}
