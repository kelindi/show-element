import { $ } from './dom'

const notice = $('#notice')

export function showNotice(text: string) {
  notice.textContent = text
  notice.hidden = false
}

export function hideNotice() {
  notice.hidden = true
}
