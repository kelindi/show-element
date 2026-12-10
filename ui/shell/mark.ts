// The element.show mark: the 'seal' eye, a flat symbolic eye inside a ring, ported from the site's
// eye engine and trimmed for the launcher. Light ink (ring and almond) on the launcher's dark
// surface, a rust iris, and a pupil cut through to the surface behind it.
//
// Drawing (256 box): a ring; a solid almond made of two quadratic lids that meet in points at the
// corners; a large iris that the upper lid crops, so the eye looks calm and half-lidded; and a
// pupil about a third of the iris. The static seal is in the markup, so the eye shows before this
// runs and stays as drawn when motion is reduced.
//
// Motion: quick saccades toward the pointer (idle glances when it is still), a slight drift while
// it fixates, an upper lid that follows the gaze, uneven blinks (fast down, slower up, sometimes
// twice), a pupil that widens a little while the launcher is hovered, and an iris that narrows as
// it turns. Its reach is held short so the iris never slips under a lid at this size.
//
// One requestAnimationFrame loop. It stops while the page is hidden, and once the eye settles
// after the panel opens: it glances at the panel, finishes any blink, and then holds still.

import { clamp, still } from './dom'

export interface Mark {
  /** The panel opened or closed. While it is open the eye looks toward `toward` and holds still. */
  setOpen(open: boolean, toward?: DOMRect): void
}

const C = 128
// The seal's opening: half-width, half-height, resting upper lid (share of h), iris radius (share of h).
const W = 112
const H = 58
const LID = 0.84
const IRIS = 0.86
// How far the gaze may travel, as a share of the full turn. Small, so the iris always shows.
const REACH = 0.62

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const f = (n: number) => Math.round(n * 100) / 100

/** The opening: two quadratic lids meeting in points at the corners. */
const opening = (upper: number, lower: number) =>
  `M${C - W} ${C} Q${C} ${f(C - 2 * upper)} ${C + W} ${C} Q${C} ${f(C + 2 * lower)} ${C - W} ${C} Z`

/** Animates the seal eye already drawn in `svg`. `host` is the element whose hover widens the pupil. */
export function createMark(svg: SVGSVGElement, host: HTMLElement): Mark {
  const part = <T extends SVGElement>(name: string) => svg.querySelector<T>(`[data-part="${name}"]`)!
  const lids = [part<SVGPathElement>('opening'), part<SVGPathElement>('almond')]
  const iris = part<SVGEllipseElement>('iris')
  const pupil = part<SVGEllipseElement>('pupil')
  // The seal as drawn in the markup, to return to when motion becomes reduced.
  const drawn = [...lids, iris, pupil].map((node) => [node, node.getAttribute('d') ? ['d'] : ['cx', 'cy', 'rx', 'ry']] as const)
    .map(([node, names]) => [node, names.map((name) => [name, node.getAttribute(name) ?? ''] as const)] as const)
  const rest = () => {
    for (const [node, attrs] of drawn) for (const [name, value] of attrs) node.setAttribute(name, value)
    gx = gy = 0
    from = to = { x: 0, y: 0 }
    sacStart = blinkStart = -1
    interest = 0
  }

  // Pointer, in this document's coordinates.
  let pointer: { x: number; y: number; at: number } | null = null
  // Gaze, -1…1 on each axis.
  let gx = 0
  let gy = 0
  let from = { x: 0, y: 0 }
  let to = { x: 0, y: 0 }
  let sacStart = -1
  let sacDur = 0
  let blinkStart = -1
  let hover = false
  let interest = 0
  let open = false
  let toward: { x: number; y: number } | null = null
  let raf = 0
  const now0 = performance.now()
  let nextBlink = now0 + 1600 + Math.random() * 3000
  let nextGlance = now0 + 800 + Math.random() * 1200

  const set = (node: Element, attrs: Record<string, number>) => {
    for (const key in attrs) node.setAttribute(key, String(f(attrs[key])))
  }

  /** The turn toward a point on the page. Distance maps to a turn that eases off, like the angle to something about 500px away. */
  function gazeAt(x: number, y: number) {
    const box = svg.getBoundingClientRect()
    return { x: Math.tanh((x - (box.left + box.width / 2)) / 500) * 1.15, y: Math.tanh((y - (box.top + box.height / 2)) / 420) * 1.15 }
  }

  function aim(now: number) {
    if (open) return toward
    if (!pointer || now - pointer.at > 4000) return null
    return gazeAt(pointer.x, pointer.y)
  }

  function saccade(now: number, x: number, y: number) {
    x = clamp(x, -1, 1)
    y = clamp(y, -1, 1)
    const amp = Math.hypot(x - gx, y - gy)
    from = { x: gx, y: gy }
    to = { x, y }
    sacStart = now
    sacDur = 30 + amp * 60
    // A big turn sometimes comes with a blink, as real ones do.
    if (amp > 0.8 && Math.random() < 0.35 && blinkStart < 0 && !open) blinkStart = now + 10
  }

  /** Draws one frame; returns whether the eye is still moving. */
  function draw(now: number) {
    let moving = false

    // Gaze
    const target = aim(now)
    const inFlight = sacStart >= 0 && now - sacStart < sacDur
    if (!inFlight) {
      if (target && Math.hypot(target.x - to.x, target.y - to.y) > 0.12) saccade(now, target.x, target.y)
      else if (!target && !open && now > nextGlance) {
        const far = Math.random() < 0.4
        saccade(now, (Math.random() * 2 - 1) * (far ? 1 : 0.3), (Math.random() * 2 - 1) * (far ? 0.8 : 0.2))
        nextGlance = now + 1200 + Math.random() * 2600
      }
    }
    if (sacStart >= 0) {
      const progress = clamp((now - sacStart) / sacDur, 0, 1)
      gx = lerp(from.x, to.x, easeOut(progress))
      gy = lerp(from.y, to.y, easeOut(progress))
      moving ||= progress < 1
    }
    // A slight drift while it fixates; none once it holds still for the open panel.
    const drift = open ? 0 : 1
    const x = (gx + Math.sin(now / 730) * 0.02 * drift) * REACH
    const y = (gy + Math.cos(now / 910) * 0.015 * drift) * REACH

    // Blink: about 75ms down, 30ms shut, 180ms up; every 3 to 7 seconds, sometimes twice.
    let shut = 0
    if (blinkStart < 0 && !open && now > nextBlink) blinkStart = now
    if (blinkStart >= 0) {
      const t = now - blinkStart
      const CLOSE = 75, HOLD = 30, OPEN = 180
      if (t < 0) shut = 0
      else if (t < CLOSE) shut = easeInOut(t / CLOSE)
      else if (t < CLOSE + HOLD) shut = 1
      else if (t < CLOSE + HOLD + OPEN) shut = 1 - easeOut((t - CLOSE - HOLD) / OPEN)
      else {
        blinkStart = -1
        nextBlink = now + (Math.random() < 0.15 ? 170 : 2800 + Math.random() * 4200)
      }
      moving ||= blinkStart >= 0
    }

    // Lids: the upper lid lifts as the eye looks up and lowers as it looks down; in a blink it
    // comes down to just past the lower lid's curve.
    const upper = lerp(H * (LID - y * 0.14), -H * 0.92, shut)
    const lower = H * (1 + y * 0.06)
    const d = opening(upper, lower)
    for (const lid of lids) lid.setAttribute('d', d)

    // Iris: slides within the opening and narrows a little as it turns.
    const r = H * IRIS
    const cx = C + x * (W - r * 1.05)
    const cy = C + H * 0.08 + y * H * 0.3
    const squash = 1 - Math.abs(x) * 0.16
    set(iris, { cx, cy, rx: r * squash, ry: r })
    const goal = hover ? 1 : 0
    interest += (goal - interest) * 0.06
    if (Math.abs(goal - interest) < 0.01) interest = goal
    else moving = true
    const pr = r * (0.36 + interest * 0.1) + Math.sin(now / 1900) * 0.6 * drift
    set(pupil, { cx: cx + x * 2, cy, rx: pr * squash, ry: pr })
    return moving
  }

  function frame(now: number) {
    raf = 0
    if (document.hidden || still.matches) return
    const moving = draw(now)
    // While the panel is open the loop runs only until the eye settles.
    if (!open || moving) raf = requestAnimationFrame(frame)
  }
  const start = () => {
    if (!raf && !document.hidden && !still.matches) raf = requestAnimationFrame(frame)
  }

  const track = (x: number, y: number) => {
    pointer = { x, y, at: performance.now() }
  }
  addEventListener('pointermove', (event) => track(event.clientX, event.clientY), { passive: true })
  // The preview fills most of the page, so follow the pointer inside it too (it is same-origin).
  for (const frameElement of document.querySelectorAll('iframe')) {
    const listen = () => {
      try {
        frameElement.contentWindow?.addEventListener(
          'pointermove',
          (event) => {
            const box = frameElement.getBoundingClientRect()
            track(box.left + event.clientX, box.top + event.clientY)
          },
          { passive: true },
        )
      } catch {
        // A cross-origin preview keeps its pointer to itself.
      }
    }
    frameElement.addEventListener('load', listen)
  }
  host.addEventListener('pointerenter', () => {
    hover = true
    start()
  })
  host.addEventListener('pointerleave', () => {
    hover = false
    start()
  })
  document.addEventListener('visibilitychange', start)
  still.addEventListener('change', () => (still.matches ? rest() : start()))
  start()

  return {
    setOpen(value, rect) {
      open = value
      toward = value && rect ? gazeAt(rect.left + rect.width / 2, rect.top + rect.height / 2) : null
      if (!value) nextGlance = performance.now() + 600
      start()
    },
  }
}
