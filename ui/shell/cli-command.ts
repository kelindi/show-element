import type { Layout, Stage } from '../../engine/stage'
import { $ } from './dom'
import { showNotice } from './notice'
import type { Props } from './state'

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

/** The `show-element` command line that reopens the preview as it is now. */
export function cliCommand(file: string, exportName: string | null, stage: Stage, defaultLayout: Layout, props: Props) {
  const parts = ['show-element', file]
  if (exportName && exportName !== 'default') parts.push('--export', exportName)
  if (stage.theme !== 'system') parts.push('--theme', stage.theme)
  if (stage.background !== null) parts.push('--background', shellQuote(stage.background))
  if (stage.grid !== 0) parts.push('--grid', String(stage.grid))
  if (stage.layout !== defaultLayout) parts.push('--layout', stage.layout)
  if (Object.keys(props).length) parts.push('--props', shellQuote(JSON.stringify(props)))
  return parts.join(' ')
}

/** The header's copy button: copies the command, or shows it when the clipboard is unavailable. */
export function setupCopyCommand(command: () => string) {
  const button = $('.pm-copy-cli')
  let timer = 0
  const label = (text: string) => {
    button.title = text
    button.setAttribute('aria-label', text)
  }

  button.onclick = async () => {
    const text = command()
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return showNotice(text) // no clipboard access: show the command to copy by hand
    }
    window.clearTimeout(timer)
    button.setAttribute('data-copied', '')
    label('Copied CLI command')
    timer = window.setTimeout(() => {
      button.removeAttribute('data-copied')
      label('Copy CLI command')
    }, 1400)
  }
}
