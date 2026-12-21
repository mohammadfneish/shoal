// The server list's width: drag its right edge, or use the arrow keys on it. Double-click puts
// it back. Remembered between starts; the terminals refit on their own as their space changes.

import { byId } from './ui'

const USUAL = 260
const NARROWEST = 180
const side = byId('sidebar')
const edge = byId('side-edge')

/** Leaves the terminal at least 360 pixels. */
const widest = () => Math.max(NARROWEST, Math.min(720, innerWidth - 360))

function setWidth(width: number, keep: boolean) {
  const w = Math.round(Math.min(widest(), Math.max(NARROWEST, width)))
  side.style.width = `${w}px`
  edge.ariaValueNow = String(w)
  if (keep) localStorage.setItem('sideWidth', String(w))
}

edge.ariaValueMin = String(NARROWEST)
setWidth(Number(localStorage.getItem('sideWidth')) || USUAL, false)

edge.onpointerdown = (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  edge.setPointerCapture(e.pointerId)
  edge.classList.add('dragging')
  document.body.classList.add('resizing')
}
edge.onpointermove = (e) => {
  if (edge.hasPointerCapture(e.pointerId)) setWidth(e.clientX - side.getBoundingClientRect().left, false)
}
edge.onpointerup = edge.onpointercancel = (e) => {
  if (!edge.hasPointerCapture(e.pointerId)) return
  edge.releasePointerCapture(e.pointerId)
  edge.classList.remove('dragging')
  document.body.classList.remove('resizing')
  setWidth(side.offsetWidth, true)
}
edge.ondblclick = () => setWidth(USUAL, true)
edge.onkeydown = (e) => {
  const step = e.shiftKey ? 64 : 16
  if (e.key === 'ArrowLeft') setWidth(side.offsetWidth - step, true)
  else if (e.key === 'ArrowRight') setWidth(side.offsetWidth + step, true)
  else return
  e.preventDefault()
}
// A smaller window must not squeeze the terminal away.
addEventListener('resize', () => {
  if (side.offsetWidth > widest()) setWidth(widest(), false)
  edge.ariaValueMax = String(widest())
})
edge.ariaValueMax = String(widest())
