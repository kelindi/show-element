import { type Hsl, parseHex, toHex, toHsl, unit } from '../color'
import { $, arrowKeys } from '../dom'
import { dismiss, float, floatingFrom } from '../kit'

/**
 * The custom background picker, which opens over the panel: across the field is hue, down is light
 * to dark, with a vividness slider and a hex input. `pick` receives each chosen colour as '#rrggbb'.
 */
export function createColorPicker(pick: (hex: string) => void) {
  const picker = $('#pm-picker')
  const field = $('.pm-field')
  const thumb = $('.pm-field-thumb')
  const vivid = $<HTMLInputElement>('.pm-vivid')
  const hexInput = $<HTMLInputElement>('#background')
  let color: Hsl = { h: 210, s: 0.6, l: 0.5 }
  // The background the picker last followed or picked, so it only moves when that changes.
  let followed: string | undefined

  function paint() {
    if (!picker.matches(':popover-open')) return
    const hex = toHex(color)
    field.style.setProperty('--s', color.s * 100 + '%')
    thumb.style.translate = (color.h / 360) * field.offsetWidth + 'px ' + (1 - color.l) * field.offsetHeight + 'px'
    thumb.style.setProperty('--c', hex)
    thumb.setAttribute('aria-valuenow', String(Math.round(color.h)))
    thumb.setAttribute('aria-valuetext', hex)
    vivid.value = String(Math.round(color.s * 100))
    vivid.style.setProperty('--from', `hsl(${color.h} 0% ${color.l * 100}%)`)
    vivid.style.setProperty('--to', `hsl(${color.h} 100% ${color.l * 100}%)`)
    vivid.style.setProperty('--c', hex)
  }

  function pickHex(hex: string) {
    followed = hex
    pick(hex)
  }

  function pickColor(next: Partial<Hsl>) {
    color = { ...color, ...next }
    pickHex(toHex(color))
  }

  /** Shows the current background; a grey keeps the hue and vividness already chosen. */
  function follow(hex: string) {
    if (hex === followed || 'holding' in field.dataset) return
    followed = hex
    if (hex === toHex(color)) return
    const next = toHsl(hex)
    color = next.s < 0.04 ? { ...color, l: next.l } : next
  }

  function dragField(event: PointerEvent) {
    const box = field.getBoundingClientRect()
    pickColor({ h: unit((event.clientX - box.left) / box.width) * 359.9, l: 1 - unit((event.clientY - box.top) / box.height) })
  }

  field.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    field.dataset.holding = ''
    field.setPointerCapture(event.pointerId)
    // focusVisible is not in TypeScript's DOM types yet.
    thumb.focus({ focusVisible: false } as FocusOptions)
    dragField(event)
  }
  field.onpointermove = (event) => {
    if ('holding' in field.dataset && field.hasPointerCapture(event.pointerId)) dragField(event)
  }
  field.onlostpointercapture = () => {
    delete field.dataset.holding
  }
  thumb.onkeydown = (event) => {
    const delta = arrowKeys[event.key]
    if (!delta) return
    event.preventDefault()
    const big = event.shiftKey
    pickColor({ h: (color.h + delta[0] * (big ? 15 : 3) + 360) % 360, l: unit(color.l - delta[1] * (big ? 0.1 : 0.02)) })
  }
  vivid.oninput = () => pickColor({ s: Number(vivid.value) / 100 })
  hexInput.oninput = () => {
    const hex = parseHex(hexInput.value)
    if (!hex) return
    color = toHsl(hex)
    pickHex(hex)
  }

  return {
    /** Follows the shown background into the field and the hex input (unless it is being typed in). */
    sync(background: string) {
      follow(background)
      if (document.activeElement !== hexInput) hexInput.value = background
      paint()
    },
    /** Opens under `swatch`, in line with the controls, or closes if it is open. */
    toggle(swatch: HTMLElement, instant: boolean) {
      if (floatingFrom(swatch)) return void dismiss()
      float(picker, swatch, { gap: 8, left: swatch.parentElement!.getBoundingClientRect().left - 8, instant })
      paint()
    },
  }
}
