type Tag = keyof HTMLElementTagNameMap

/** Element properties, plus `aria` and `data` maps that become `aria-*` and `data-*` attributes. */
export type Props<E> = Partial<Omit<E, 'style' | 'dataset'>> & {
  aria?: Record<string, string>
  data?: Record<string, string>
}

/** Creates an element, assigns properties in the order given, then appends children. */
export function h<K extends Tag>(tag: K, props: Props<HTMLElementTagNameMap[K]> = {}, ...children: Array<Node | string>) {
  const element = document.createElement(tag)
  const { aria, data, ...rest } = props
  Object.assign(element, rest)
  for (const [name, value] of Object.entries(aria ?? {})) element.setAttribute('aria-' + name, value)
  for (const [name, value] of Object.entries(data ?? {})) element.dataset[name] = value
  element.append(...children)
  return element
}

/** The one element matching `selector`; the shell markup is static, so a miss is a bug. */
export function $<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E {
  const element = root.querySelector<E>(selector)
  if (!element) throw new Error('Element shell: missing ' + selector)
  return element
}

export const $$ = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document) =>
  [...root.querySelectorAll<E>(selector)]

/** Arrow keys as [dx, dy] steps. */
export const arrowKeys: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/** Whether a key press goes to text entry (shortcuts stand aside); toggles and radios don't count. */
export function typingIn(target: EventTarget | null) {
  // An iframe's input has a different HTMLInputElement constructor from the shell's.
  const element = target as HTMLElement | null
  return !!element && (element.isContentEditable ||
    /^(TEXTAREA|SELECT)$/.test(element.tagName) ||
    (element.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'range', 'submit'].includes((element as HTMLInputElement).type)))
}

let keyed = false

/** Whether the change being made came from the keyboard. */
export const isKeyed = () => keyed

/** Makes what happens next land at once: transitions are off for two frames. For anything done from the keyboard. */
export function instantly() {
  keyed = true
  document.documentElement.setAttribute('data-keyed', '')
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      keyed = false
      document.documentElement.removeAttribute('data-keyed')
    }),
  )
}

/** Whether a click came from a pointer; a click from the keyboard lands at once. */
export function byHand(event: MouseEvent) {
  if (event.detail === 0) instantly()
  return event.detail > 0
}

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))

/** Whether the person asked for reduced motion. */
export const still = matchMedia('(prefers-reduced-motion: reduce)')
