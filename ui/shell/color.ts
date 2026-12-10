export interface Hsl {
  /** Hue in degrees, 0 to 360. */
  h: number
  /** Saturation, 0 to 1. */
  s: number
  /** Lightness, 0 to 1. */
  l: number
}

export const unit = (value: number) => Math.max(0, Math.min(1, value))

/** '#abc', 'abc', '#aabbcc' or 'aabbcc' (any case, padded) as lowercase '#aabbcc'; anything else is null. */
export function parseHex(raw: unknown) {
  if (typeof raw !== 'string') return null
  const match = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(raw.trim())
  if (!match) return null
  const digits = match[1].toLowerCase()
  return '#' + (digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits)
}

export function toHex({ h, s, l }: Hsl) {
  const spread = s * Math.min(l, 1 - l)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    return l - spread * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return '#' + [channel(0), channel(8), channel(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
}

export function toHsl(hex: string): Hsl {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min,
    l = (max + min) / 2
  let h = 0
  if (delta) h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  return { h: (h * 60 + 360) % 360, s: delta ? delta / (1 - Math.abs(2 * l - 1)) : 0, l }
}
