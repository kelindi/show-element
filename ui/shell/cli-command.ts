import type { Layout, Stage } from '../../engine/stage'
import { $ } from './dom'
import { showNotice } from './notice'
import type { Props } from './state'

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

const argument = (value: string) => /^[a-zA-Z0-9_@./-]+$/.test(value) ? value : shellQuote(value)

/** The `show-element` command line that reopens the preview as it is now. */
export function cliCommand(file: string, exportName: string | null, stage: Stage, defaultLayout: Layout, props: Props, { authContext, trpcContext, providerInputs, samplesFile, mocksFile, skipJestHooks }: { skipJestHooks?: boolean; samplesFile?: string; providerInputs?: string[]; trpcContext?: string; authContext?: string; mocksFile?: string }) {
  const parts = ['show-element', argument(file.startsWith('-') ? './' + file : file)]
  if (skipJestHooks) parts.push('--skip-jest-hooks')
  if (exportName && exportName !== 'default') parts.push('--export', argument(exportName))
  if (authContext) parts.push('--auth-context', authContext)
  if (trpcContext) parts.push('--trpc-context', trpcContext)
  for (const input of providerInputs ?? []) parts.push('--providers', shellQuote(input))
  if (samplesFile) parts.push('--samples', shellQuote(samplesFile))
  if (mocksFile) parts.push('--mocks', shellQuote(mocksFile))
  if (stage.auth && (stage.auth !== 'auto' || samplesFile)) parts.push('--auth', stage.auth.startsWith('session:') ? shellQuote(stage.auth) : stage.auth)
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
