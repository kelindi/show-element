import { $, h } from './dom'

const notice = $('#notice')
const message = h('div', { hidden: true })
const connection = h('div', { className: 'connection', hidden: true })
const status = h('span', {})
const button = h('button', { type: 'button' })
connection.append(status, button)
notice.append(message, connection)

export function showNotice(text: string) {
  message.textContent = text
  message.hidden = false
  notice.hidden = false
}

export function hideNotice() {
  message.hidden = true
  message.textContent = ''
  notice.hidden = connection.hidden
}

// A successful PATCH does not mean live updates have resumed, and a new
// snapshot does not mean an earlier rejected edit was saved.
export function connectionNotice(text = '', retry?: () => void) {
  if (!text && connection.hidden) return
  status.textContent = text
  button.textContent = retry ? 'Reconnect' : ''
  button.hidden = !retry
  button.onclick = retry ?? null
  connection.hidden = !text
  notice.hidden = message.hidden && connection.hidden
}
