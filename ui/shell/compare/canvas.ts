import type { Stage } from '../../../engine/stage'
import type { Variant, VariantError, Viewing } from '../../../engine/variants'
import { h, still, typingIn } from '../dom'
import type { Props, ShellState } from '../state'

/** World units between artboards. */
const GAP = 160
/** A label's height on screen (name, two caption lines, padding). Labels keep their size at any zoom. */
const LABEL_PX = 76
/** Screen pixels kept clear for the header and the reply in the overview. */
const TOP = 104
const BOTTOM = 112
const SIDE = 48
const PAGE_HEIGHT = 800
const MIN_HEIGHT = 280
const MAX_HEIGHT = 1400
// Room around a component: the centered layout's padding on both sides, and some air.
const PADDING = 96
/** The closest the overview zooms in: real size. Zooming out stops where everything fits. */
const MAX_ZOOM = 1

/** Try's sizes: the window's width, or a tablet or phone width centered in it. */
export type Device = Viewing['device']
const deviceWidths: Record<Device, number> = { desktop: Infinity, tablet: 768, phone: 375 }

export interface Board {
  variant: Variant
  element: HTMLElement
  frame: HTMLIFrameElement
  label: HTMLElement
  ready: boolean
  /** What the frame's error panel shows, or null while the variant renders. */
  error: VariantError | null
  contentHeight: number
  x: number
  y: number
  width: number
  height: number
}

type Settings = { state: ShellState; stage: Stage; theme: string }

/**
 * The variants as artboards on a pannable, zoomable canvas (the overview), and Try: one variant live in
 * the window at real size. Switching variants in Try is instant and in place, so differences stand out.
 * `changed` runs after Try opens, closes or switches, and after the boards change. `failed` runs when a
 * frame reports an error, and when it renders again after one.
 */
export function createCanvas(src: string, canvas: HTMLElement, slot: HTMLElement, changed: () => void, failed: (board: Board) => void) {
  const world = canvas.querySelector<HTMLElement>('.cmp-world')!
  const boards = new Map<string, Board>()
  const camera = { x: 0, y: 0, k: 0.5 }
  let last: Settings | null = null
  let scheme = ''
  let trying: string | null = null
  let device: Device = 'desktop'
  // The selected state's props, over every variant's own, when each variant renders in each state.
  let stateProps: Props = {}
  // Frames repaint only for a newer revision. A state switch never reaches the server, so it counts its own.
  let switches = 0
  let moved = false
  // World units above each row of artboards for their labels, enough at the overview's zoom.
  let labelRoom = LABEL_PX

  function apply() {
    if (!trying) bound()
    const k = trying ? 1 : camera.k
    world.style.transform = trying ? 'none' : `translate(${camera.x}px, ${camera.y}px) scale(${k})`
    canvas.style.setProperty('--k', String(k))
    canvas.style.setProperty('--inv', String(1 / k))
  }

  /** The artboards' extent in world units (labels included), the room for them on screen, and the zoom that fits one in the other. */
  function extent() {
    const list = [...boards.values()]
    const width = list.length ? Math.max(...list.map((board) => board.x + board.width)) : 0
    const height = list.length ? Math.max(...list.map((board) => board.y + board.height)) + labelRoom : 0
    const room = roomOnScreen()
    const fit = width ? Math.min(MAX_ZOOM, room.width / width, room.height / height) : MAX_ZOOM
    return { width, height, room, fit }
  }

  /** The screen pixels the artboards get in the overview: clear of the header and the reply. */
  function roomOnScreen() {
    return { width: Math.max(1, canvas.clientWidth - SIDE * 2), height: Math.max(1, canvas.clientHeight - TOP - BOTTOM) }
  }

  /**
   * Keeps the camera on the artboards: the zoom between "everything fits" and real size, and the pan so
   * the content never leaves the room. Along an axis where it fits, it stays centered.
   */
  function bound() {
    const { width, height, room, fit } = extent()
    if (!width) return
    camera.k = Math.min(MAX_ZOOM, Math.max(fit, camera.k))
    const along = (start: number, size: number, roomStart: number, roomSize: number) =>
      size <= roomSize ? roomStart + (roomSize - size) / 2 : Math.min(roomStart, Math.max(roomStart + roomSize - size, start))
    camera.x = along(camera.x, width * camera.k, SIDE, room.width)
    // The first row's labels sit above its top edge, which is the world's y = 0.
    camera.y = along(camera.y - labelRoom * camera.k, height * camera.k, TOP, room.height) + labelRoom * camera.k
  }

  /** Fits every artboard between the header and the reply, at most 1:1. */
  function overview() {
    camera.k = extent().fit
    apply()
  }

  /**
   * Places each artboard on the canvas: pages at 1280×800, components 640 wide and as tall as their
   * content. They wrap into the grid that shows them largest in the window, reading left to right.
   */
  function layout() {
    const page = last?.stage.layout === 'full'
    const list = [...boards.values()]
    if (!list.length) return place()
    for (const board of list) {
      board.width = page ? 1280 : 640
      board.height = page ? PAGE_HEIGHT : Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, board.contentHeight + PADDING))
    }
    const rowsOf = (columns: number) =>
      Array.from({ length: Math.ceil(list.length / columns) }, (_, row) => list.slice(row * columns, (row + 1) * columns))
    const room = roomOnScreen()
    let best = { columns: list.length, k: 0 }
    // From one row down: fewer columns only when they're clearly bigger.
    for (let columns = list.length; columns >= 1; columns--) {
      const rows = rowsOf(columns)
      const width = Math.max(...rows.map((row) => row.reduce((sum, board) => sum + board.width, 0) + (row.length - 1) * GAP))
      const heights = rows.reduce((sum, row) => sum + Math.max(...row.map((board) => board.height)), 0) + (rows.length - 1) * GAP
      // Labels take fixed screen pixels per row, so only what's left scales.
      const k = Math.min(MAX_ZOOM, room.width / width, (room.height - rows.length * LABEL_PX) / heights)
      if (k > best.k * 1.05) best = { columns, k }
    }
    labelRoom = LABEL_PX / Math.max(best.k, 0.05)
    let y = 0
    for (const row of rowsOf(best.columns)) {
      let x = 0
      for (const board of row) {
        board.x = x
        board.y = y
        x += board.width + GAP
      }
      y += Math.max(...row.map((board) => board.height)) + GAP + labelRoom
    }
    place()
  }

  /** Puts the boards where the current view wants them: on the canvas, or the tried one in the slot. */
  function place() {
    const box = slot.getBoundingClientRect()
    const origin = canvas.getBoundingClientRect()
    // In Try every variant takes the same size, so switching swaps them in place without a reflow.
    for (const [id, board] of boards) {
      const live = id === trying
      board.element.toggleAttribute('data-live', live)
      board.element.style.visibility = trying && !live ? 'hidden' : ''
      if (trying) {
        const width = Math.min(box.width, deviceWidths[device])
        Object.assign(board.element.style, {
          left: box.left - origin.left + (box.width - width) / 2 + 'px',
          top: box.top - origin.top + 'px',
          width: width + 'px',
          height: box.height + 'px',
        })
      } else {
        Object.assign(board.element.style, { left: board.x + 'px', top: board.y + 'px', width: board.width + 'px', height: board.height + 'px' })
      }
    }
    if (trying) apply()
    else if (!moved) overview()
    else apply()
  }

  /**
   * Opens a variant in Try, or closes Try with null. Between variants it swaps in place. With `animate`
   * (a pointer, never a key), opening grows the variant out of its artboard and closing shrinks it back.
   */
  function open(id: string | null, animate = false) {
    const next = id && boards.has(id) ? id : null
    // A switch lands at once: an animation still in flight jumps to its end, so clicks map to the page.
    for (const board of boards.values()) for (const animation of board.element.getAnimations()) animation.finish()
    const moving = (next && !trying ? next : !next ? trying : null) ?? null
    const from = moving ? boards.get(moving)!.element.getBoundingClientRect() : null
    trying = next
    canvas.toggleAttribute('data-try', trying !== null)
    canvas.closest('#compare')!.toggleAttribute('data-try', trying !== null)
    if (!trying) moved = false
    place()
    if (animate && moving && from && !still.matches) {
      const element = boards.get(moving)!.element
      const to = element.getBoundingClientRect()
      // The translation is in the board's own units, which the overview's zoom scales.
      const k = trying ? 1 : camera.k
      element.animate(
        [
          { transformOrigin: '0 0', transform: `translate(${(from.left - to.left) / k}px, ${(from.top - to.top) / k}px) scale(${from.width / to.width})` },
          { transformOrigin: '0 0', transform: 'none' },
        ],
        { duration: trying ? 260 : 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      )
    }
    changed()
  }

  function send(board: Board) {
    if (!board.ready || !last || last.state.revision < 0) return
    const { state, stage, theme } = last
    const props = { ...state.props, ...board.variant.props, ...stateProps }
    const revision = state.revision + switches
    board.frame.contentWindow!.postMessage(
      { type: 'show-element:render', state: { ...state, stage, export: board.variant.export, props, revision }, theme },
      location.origin,
    )
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== location.origin) return
    const board = [...boards.values()].find((candidate) => candidate.frame.contentWindow === event.source)
    if (!board) return
    if (event.data?.type === 'show-element:ready') {
      board.ready = true
      // Shortcuts work while a live variant has focus, except when typing into it.
      board.frame.contentWindow!.addEventListener('keydown', (key: KeyboardEvent) => {
        if (!typingIn(key.target)) document.dispatchEvent(new KeyboardEvent('keydown', key))
      })
      send(board)
    } else if (event.data?.type === 'show-element:size' && typeof event.data.height === 'number') {
      if (board.contentHeight === event.data.height) return
      board.contentHeight = event.data.height
      layout()
    } else if (event.data?.type === 'show-element:error') {
      const error = event.data.error ?? null
      // Frames confirm a good render after every change; only the way back from an error is news.
      if (!error && !board.error) return
      board.error = error
      board.element.toggleAttribute('data-error', error !== null)
      failed(board)
    }
  })

  function create(variant: Variant): Board {
    const frame = h('iframe', { title: 'Variant ' + variant.id, src })
    frame.style.colorScheme = scheme
    const label = h('div', { className: 'cmp-label' })
    // Over the frame in the overview, so a click opens the variant instead of reaching the component.
    const cover = h('div', { className: 'cmp-cover', title: 'Try ' + variant.id })
    const element = h('section', { className: 'cmp-board', data: { id: variant.id } }, label, frame, h('div', { className: 'cmp-overlay', aria: { hidden: 'true' } }), cover)
    return { variant, element, frame, label, ready: false, error: null, contentHeight: 0, x: 0, y: 0, width: 0, height: 0 }
  }

  function sync(variants: Variant[]) {
    const ids = variants.map((variant) => variant.id)
    let structure = false
    for (const [id, board] of boards) {
      if (ids.includes(id)) continue
      board.element.remove()
      boards.delete(id)
      structure = true
    }
    const ordered = new Map<string, Board>()
    for (const variant of variants) {
      let board = boards.get(variant.id)
      if (!board) {
        board = create(variant)
        // Appending never moves an existing frame, which would reload it.
        world.append(board.element)
        structure = true
      }
      const propsChanged = JSON.stringify(board.variant.props) !== JSON.stringify(variant.props)
      board.variant = variant
      ordered.set(variant.id, board)
      if (propsChanged) send(board)
    }
    boards.clear()
    for (const [id, board] of ordered) boards.set(id, board)
    if (trying && !boards.has(trying)) open(null)
    if (structure) {
      layout()
      changed()
    }
  }

  // The overview pans and zooms: drag or scroll to pan, pinch or ⌘/Ctrl-scroll to zoom at the pointer.
  canvas.addEventListener(
    'wheel',
    (event) => {
      if (trying) return
      event.preventDefault()
      moved = true
      if (event.ctrlKey || event.metaKey) {
        const { fit } = extent()
        const k = Math.min(MAX_ZOOM, Math.max(fit, camera.k * Math.exp(-event.deltaY * 0.01)))
        // Zoomed all the way out is the overview again, which refits when the window changes.
        if (k <= fit) moved = false
        const box = canvas.getBoundingClientRect()
        const px = event.clientX - box.left
        const py = event.clientY - box.top
        camera.x = px - ((px - camera.x) * k) / camera.k
        camera.y = py - ((py - camera.y) * k) / camera.k
        camera.k = k
      } else {
        camera.x -= event.deltaX
        camera.y -= event.deltaY
      }
      apply()
    },
    { passive: false },
  )

  let drag: { id: number; x: number; y: number; cx: number; cy: number; panned: boolean; board: string | null } | null = null
  canvas.addEventListener('pointerdown', (event) => {
    if (trying || event.button !== 0) return
    const board = (event.target as Element).closest<HTMLElement>('.cmp-cover')?.parentElement?.dataset.id ?? null
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, cx: camera.x, cy: camera.y, panned: false, board }
    canvas.setPointerCapture(event.pointerId)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.panned && Math.hypot(dx, dy) < 4) return
    drag.panned = true
    moved = true
    canvas.setAttribute('data-panning', '')
    camera.x = drag.cx + dx
    camera.y = drag.cy + dy
    apply()
  })
  canvas.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return
    canvas.removeAttribute('data-panning')
    // A click without a drag on an artboard opens it.
    if (!drag.panned && drag.board) open(drag.board, true)
    drag = null
  })
  canvas.addEventListener('pointercancel', () => (drag = null))
  new ResizeObserver(layout).observe(canvas)
  apply()

  return {
    boards,
    get trying() {
      return trying
    },
    open,
    close: (animate = false) => open(null, animate),
    /** Switches Try to the next or previous variant, wrapping around. */
    step(by: 1 | -1) {
      const ids = [...boards.keys()]
      if (!trying || ids.length < 2) return
      open(ids[(ids.indexOf(trying) + by + ids.length) % ids.length])
    },
    get device() {
      return device
    },
    setDevice(next: Device) {
      device = next
      place()
    },
    /** Lays a state's props over every variant's; the next `render` shows them on every board at once. */
    setStateProps(props: Props) {
      if (JSON.stringify(props) === JSON.stringify(stateProps)) return
      stateProps = props
      switches++
    },
    setColorScheme(theme: string) {
      scheme = theme
      for (const board of boards.values()) board.frame.style.colorScheme = theme
    },
    render(state: ShellState, stage: Stage, theme: string) {
      const relayout = last?.stage.layout !== stage.layout
      last = { state, stage, theme }
      sync(state.variants ?? [])
      if (relayout) layout()
      for (const board of boards.values()) send(board)
    },
  }
}

export type Canvas = ReturnType<typeof createCanvas>
