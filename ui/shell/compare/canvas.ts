import { refreshSamples } from '../props/samples'
import { createEmptyPreview } from '../empty-preview'
import { createLoadNotice } from '../preview-load'
import { replyToToolPreview, setToolPreview } from '../tool-preview'
import type { Stage } from '../../../engine/stage'
import type { Variant, VariantError, Viewing } from '../../../engine/variants'
import type { ShellConfig } from '../../../engine/shell'
import { hasAuthMocks, hidePreviousRole, pauseFrameMedia, publishFrameAuth, revealCurrentRole } from '../auth'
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
  notice: ReturnType<typeof createLoadNotice>
  empty: ReturnType<typeof createEmptyPreview>
  ready: boolean
  auto?: string
  samples?: { name: string | null; props: Props; revision: number }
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
 * `changed` runs after Try opens, closes or switches. `failed` runs when a
 * frame reports an error, and when it renders again after one.
 */
export function createCanvas(config: ShellConfig, canvas: HTMLElement, slot: HTMLElement, changed: (id: string | null, animate: boolean) => void, failed: (board: Board) => void, sessions: (names: unknown) => void) {
  const world = canvas.querySelector<HTMLElement>('.cmp-world')!
  const boards = new Map<string, Board>()
  const camera = { x: 0, y: 0, k: 0.5 }
  let last: Settings | null = null
  let scheme = ''
  let trying: string | null = null
  let zoom: Animation | undefined
  let previousVariant: string | null = null
  // Reload the visible variant first when an auth change invalidates every
  // frame. Give it a chance to paint before rebuilding the hidden module graphs.
  const deferred = new Set<Board>()
  let fallback: number | undefined
  function flushDeferred() {
    clearTimeout(fallback)
    for (const board of deferred) {
      deferred.delete(board)
      if (boards.get(board.variant.id) === board) send(board)
    }
  }

  let device: Device = 'desktop'
  // The selected state's props, over every variant's own, when each variant renders in each state.
  let stateProps: Props = {}
  // Frames repaint only for a newer revision. A state switch never reaches the server, so it counts its own.
  let switches = 0
  let moved = false
  // World units above each row of artboards for their labels, enough at the overview's zoom.
  let labelRoom = LABEL_PX
  let worldWidth = 0
  let worldHeight = 0
  let scheduledLayout = 0

  function apply() {
    if (!trying) bound()
    const k = trying ? 1 : camera.k
    world.style.transform = trying ? 'none' : `translate(${camera.x}px, ${camera.y}px) scale(${k})`
    canvas.style.setProperty('--k', String(k))
    canvas.style.setProperty('--inv', String(1 / k))
  }

  /** The artboards' extent in world units (labels included), the room for them on screen, and the zoom that fits one in the other. */
  function extent() {
    const width = worldWidth
    const height = worldHeight
    const room = roomOnScreen()
    const fit = width ? Math.min(MAX_ZOOM, room.width / width, room.height / height) : MAX_ZOOM
    return { width, height, room, fit }
  }

  /** The screen pixels the artboards get in the overview: clear of the header and the reply. */
  function roomOnScreen() {
    const bottom = canvas.clientWidth <= 760 ? BOTTOM + 44 : BOTTOM
    return { width: Math.max(1, canvas.clientWidth - SIDE * 2), height: Math.max(1, canvas.clientHeight - TOP - bottom) }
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
    if (scheduledLayout) cancelAnimationFrame(scheduledLayout)
    scheduledLayout = 0
    if (trying) return place()
    worldWidth = worldHeight = 0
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
      const rowCount = Math.ceil(list.length / columns)
      const width = columns * list[0].width + (columns - 1) * GAP
      // Fewer columns cannot help once labels consume the entire vertical space.
      if (rowCount * LABEL_PX >= room.height) break
      let heights = (rowCount - 1) * GAP
      for (let start = 0; start < list.length; start += columns) {
        let tallest = 0
        for (let i = start; i < Math.min(start + columns, list.length); i++) tallest = Math.max(tallest, list[i].height)
        heights += tallest
      }
      // Labels take fixed screen pixels per row, so only what's left scales.
      const k = Math.min(MAX_ZOOM, room.width / width, (room.height - rowCount * LABEL_PX) / heights)
      if (k > best.k * 1.05) best = { columns, k }
    }
    labelRoom = LABEL_PX / Math.max(best.k, 0.05)
    worldWidth = best.columns * list[0].width + (best.columns - 1) * GAP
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
    worldHeight = y - GAP
    place()
  }

  /** Puts the boards where the current view wants them: on the canvas, or the tried one in the slot. */
  function place() {
    const box = slot.getBoundingClientRect()
    const origin = canvas.getBoundingClientRect()
    const requested = device === 'desktop' ? box.width : deviceWidths[device]
    const scale = trying && requested > box.width && box.width > 0 ? box.width / requested : 1
    world.style.setProperty('--device-scale', String(scale))
    // In Try every variant takes the same size, so switching swaps them in place without a reflow.
    for (const [id, board] of boards) {
      const live = id === trying
      board.element.toggleAttribute('data-live', live)
      board.element.style.visibility = trying && !live ? 'hidden' : ''
      if (trying) {
        const width = requested * scale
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
    if (next === trying) return
    zoom?.cancel()
    if (trying) pauseFrameMedia(boards.get(trying)?.frame)
    if (next && !trying) {
      for (const [id, board] of boards) if (next !== id) pauseFrameMedia(board.frame)
    }
    const target = next ? boards.get(next) : undefined
    if (target && deferred.delete(target)) send(target)
    if (!next && deferred.size) flushDeferred()
    if (trying && next) {
      // Try already sized every frame. Only the outgoing and incoming boards change.
      const previous = boards.get(trying)!.element
      const incoming = boards.get(next)!.element
      previous.removeAttribute('data-live')
      previous.style.visibility = 'hidden'
      incoming.setAttribute('data-live', '')
      incoming.style.visibility = ''
      previousVariant = trying
      trying = next
      changed(next, animate)
      return
    }
    const moving = next ?? trying
    const from = animate && moving ? boards.get(moving)?.element.getBoundingClientRect() : null
    trying = next
    canvas.toggleAttribute('data-try', trying !== null)
    canvas.closest('#compare')!.toggleAttribute('data-try', trying !== null)
    previousVariant = null
    // The overview camera is independent of Try. Preserve the exact position on return.
    if (!trying) layout()
    else place()
    if (animate && moving && from && !still.matches) {
      const element = boards.get(moving)!.element
      const to = element.getBoundingClientRect()
      // The translation is in the board's own units, which the overview's zoom scales.
      const k = trying ? 1 : camera.k
      zoom = element.animate(
        [
          { transformOrigin: '0 0', transform: `translate(${(from.left - to.left) / k}px, ${(from.top - to.top) / k}px) scale(${from.width / to.width})` },
          { transformOrigin: '0 0', transform: 'none' },
        ],
        { duration: trying ? 260 : 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      )
    }
    changed(trying, false)
  }

  // Each export owns its own generated defaults. Never write these to
  // shared session props or advance a sibling's render revision.
  function updateDefaults(board: Board) {
    const name = board.variant.export ?? board.auto ?? null
    const previous = board.samples
    const props = refreshSamples(config, name, {}, new Map(), true).props
    if (previous?.name === name && JSON.stringify(previous.props) === JSON.stringify(props)) return false
    board.samples = { name, props, revision: (previous?.revision ?? 0) + 1 }
    return true
  }
  function revisionOf(board: Board, state: ShellState) {
    return state.revision + switches + (board.samples?.revision ?? 0)
  }

  function send(board: Board) {
    if (!last || last.state.revision < 0) return
    const { state, stage, theme } = last
    if (deferred.has(board)) return
    if (config.mocksFile) publishFrameAuth(board.frame, state.revision, stage.auth)
    if (!board.ready) return
    if (config.autoFill && board.samples?.name !== (board.variant.export ?? board.auto ?? null)) updateDefaults(board)
    const props = { ...board.samples?.props, ...state.props, ...board.variant.props, ...stateProps }
    setToolPreview(board.frame, props.$showElementMcp, theme)
    const revision = revisionOf(board, state)
    board.frame.contentWindow!.postMessage(
      { type: 'show-element:render', state: { resetKey: state.resetKey, stage, export: board.variant.export, props, revision }, theme },
      location.origin,
    )
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== location.origin) return
    const board = [...boards.values()].find((candidate) => candidate.frame.contentWindow === event.source)
    if (!board) return
    replyToToolPreview(board.frame, event)
    if (event.data?.type === 'show-element:ready') {
      board.auto = typeof event.data.auto === 'string' ? event.data.auto : undefined
      sessions(event.data.authSessions)
      if (!board.frame.inert) board.notice.clear()
      board.ready = true
      board.frame.contentDocument?.addEventListener('play', event => {
        const media = event.target as HTMLMediaElement | null
        if (trying && board.variant.id !== trying && media?.matches?.('audio,video')) media.pause()
      }, true)
      // Shortcuts work while a live variant has focus, except when typing into it.
      board.frame.contentWindow!.addEventListener('keydown', (key: KeyboardEvent) => {
        const target = key.composedPath()[0] as HTMLElement
        if (Reflect.get(key, Symbol.for('show-element.shortcut')) || key.defaultPrevented || key.isComposing || typingIn(target)) return
        // Native arrow handling runs after keydown. Such controls can consume
        // a key without setting defaultPrevented first.
        if (key.key.startsWith('Arrow') && target.closest?.(
          'input, audio, video, [role=slider], [role=radio], [role=tab], [role=combobox], [role=menu], [role=listbox], [role=tree], [role=grid], [role=spinbutton]',
        )) return
        document.dispatchEvent(new KeyboardEvent('keydown', key))
      })
      send(board)
    } else if (event.data?.type === 'show-element:size' && typeof event.data.height === 'number') {
      if (board.contentHeight === event.data.height) return
      board.contentHeight = event.data.height
      if (!trying && last?.stage.layout !== 'full' && !scheduledLayout) scheduledLayout = requestAnimationFrame(layout)
    } else if (event.data?.type === 'show-element:error') {
      if (last && event.data.revision !== revisionOf(board, last.state)) return
      if (hasAuthMocks() && last) {
        if (!revealCurrentRole(board.frame, last.stage.auth)) return
        if (deferred.size && board.variant.id === trying) {
          // A rapid second change must not release the next batch early.
          const batch = fallback
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (batch === fallback) flushDeferred()
          }))
        }
      }
      board.notice.clear()
      const error = event.data.error ?? null
      if (error) board.empty.clear()
      else board.empty.check(board.frame, event.data.revision)
      // Frames confirm a good render after every change; only the way back from an error is news.
      if (!error && !board.error) return
      board.error = error
      board.element.toggleAttribute('data-error', error !== null)
      failed(board)
    }
  })

  function create(variant: Variant): Board {
    const frame = h('iframe', { title: 'Variant ' + variant.id, src: config.frame })
    frame.style.colorScheme = scheme
    const label = h('div', { className: 'cmp-label' })
    // Over the frame in the overview, so a click opens the variant instead of reaching the component.
    const cover = h('div', { className: 'cmp-cover', title: 'Try ' + variant.id })
    const element = h('section', { className: 'cmp-board', data: { id: variant.id } }, label, frame, h('div', { className: 'cmp-overlay', aria: { hidden: 'true' } }), cover)
    const notice = createLoadNotice(element, () => reloadBoard(board))
    notice.watch(frame)
    const board: Board = { variant, element, frame, label, notice, empty: createEmptyPreview(element), ready: false, error: null, contentHeight: 0, x: 0, y: 0, width: 0, height: 0 }
    return board
  }

  function reloadBoard(board: Board) {
    board.empty.clear()
    deferred.delete(board)
    const previous = board.frame
    board.ready = false
    board.frame = previous.cloneNode(false) as HTMLIFrameElement
    delete board.frame.dataset.elementRetried
    send(board)
    board.notice.watch(board.frame)
    previous.replaceWith(board.frame)
  }

  function sync(variants: Variant[]) {
    const ids = new Set(variants.map((variant) => variant.id))
    const previous = [...boards.keys()]
    const structure = previous.length !== variants.length || variants.some((variant, i) => previous[i] !== variant.id)
    for (const [id, board] of boards) {
      if (ids.has(id)) continue
      deferred.delete(board)
      board.notice.clear()
      board.empty.clear()
      board.element.remove()
      boards.delete(id)
    }
    const ordered = new Map<string, Board>()
    for (const variant of variants) {
      let board = boards.get(variant.id)
      if (!board) {
        board = create(variant)
        // Appending never moves an existing frame, which would reload it.
        world.append(board.element)
      }
      board.variant = variant
      ordered.set(variant.id, board)
    }
    if (previousVariant && !ids.has(previousVariant)) previousVariant = null
    boards.clear()
    for (const [id, board] of ordered) boards.set(id, board)
    if (trying && !boards.has(trying)) open(null)
    return structure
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
  canvas.addEventListener('lostpointercapture', event => {
    if (drag?.id !== event.pointerId) return
    canvas.removeAttribute('data-panning')
    drag = null
  })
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
    // Alternate two non-adjacent variants without visiting the ones between them.
    alternate() {
      if (trying && previousVariant) open(previousVariant)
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
    updateSamples() {
      for (const board of boards.values()) {
        if (board.ready && updateDefaults(board)) send(board)
        else if (!board.ready) board.samples = undefined
      }
    },
    reloadMocks() {
      clearTimeout(fallback)
      deferred.clear()
      for (const board of boards.values()) {
        board.frame.inert = false
        board.element.removeAttribute('aria-busy')
        reloadBoard(board)
      }
    },
    setColorScheme(theme: string) {
      scheme = theme
      for (const board of boards.values()) board.frame.style.colorScheme = theme
    },
    render(state: ShellState, stage: Stage, theme: string) {
      const relayout = last?.stage.layout !== stage.layout
      const previous = last?.state.variants
      const changingRole = hasAuthMocks() && last && (last.stage.auth ?? 'auto') !== (stage.auth ?? 'auto')
      last = { state, stage, theme }
      const reordered = previous !== state.variants && sync(state.variants ?? [])
      if (relayout || reordered) layout()
      if (changingRole) {
        clearTimeout(fallback)
        deferred.clear()
        for (const [id, board] of boards) {
          if (board.frame.dataset.elementAuth === (stage.auth ?? 'auto')) {
            if (board.ready && revealCurrentRole(board.frame, stage.auth)) board.notice.clear()
            continue
          }
          board.empty.clear()
          hidePreviousRole(board.frame, theme)
          if (board.notice.visible) {
            reloadBoard(board)
            continue
          }
          board.notice.watch(board.frame)
          if (trying && id !== trying && board.ready) deferred.add(board)
        }
        // A stalled import in the foreground must not block the other options.
        if (deferred.size) fallback = window.setTimeout(flushDeferred, 900)
      }
      for (const board of boards.values()) send(board)
    },
  }
}

export type Canvas = ReturnType<typeof createCanvas>
