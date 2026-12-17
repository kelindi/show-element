import { h, still } from './dom'

/** One highlight for the whole tree. Never move the text or its hit target. */
export function treeHover(holder: HTMLElement) {
  const fine = matchMedia('(hover: hover) and (pointer: fine)')
  const fill = h('i', { className: 'tree-hover', aria: { hidden: 'true' } })
  let row: HTMLAnchorElement | null = null
  let move: Animation | undefined
  function clear() {
    if (!row) return
    row = null
    move?.cancel()
    fill.remove()
  }
  holder.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || !fine.matches || event.buttons) return
    const next = (event.target as Element).closest('a')
    if (!next || next.matches('[aria-current],[data-opening]')) {
      if (row) clear()
      return
    }
    if (next === row && fill.isConnected) return
    const from = fill.isConnected && !still.matches ? fill.getBoundingClientRect() : null
    const to = next.getBoundingClientRect()
    const box = holder.getBoundingClientRect()
    row = next
    move?.cancel()
    Object.assign(fill.style, {
      left: to.left - box.left + 'px', top: to.top - box.top + holder.scrollTop + 'px',
      width: to.width + 'px', height: to.height + 'px',
    })
    if (!fill.isConnected) holder.append(fill)
    // Retarget from the in-flight position. Skip long jumps and scrolling.
    if (from && Math.abs(from.top - to.top) <= to.height * 2 && to.width) {
      move = fill.animate([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scaleX(${from.width / to.width})` },
        { transform: 'none' },
      ], { duration: 105, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
    }
  })
  holder.addEventListener('pointerleave', clear)
  holder.addEventListener('pointerdown', clear)
  document.addEventListener('keydown', clear)
  holder.addEventListener('scroll', clear, { passive: true })
  window.addEventListener('scroll', clear, { passive: true })
  window.addEventListener('resize', clear)
  still.addEventListener('change', clear)
  return clear
}
