// The server list: a tree of categories with selection, search and drag-and-drop.

import { api, type Category, type Server } from './api'
import * as broadcast from './broadcast'
import * as forms from './forms'
import { iconEl } from './icons'
import { address, byName, category, childrenOf, findServers, isWithin, reload, ROOT, serversIn, state } from './state'
import * as tabs from './tabs'
import { byId, closeMenu, confirmDialog, el, fail, menu, toast, type MenuItem } from './ui'

const list = byId('servers')
const search = byId<HTMLInputElement>('search')

const folded = new Set<string>(JSON.parse(localStorage.getItem('folded') ?? '[]'))
const selected = new Set<string>()
/** Where a Shift range starts, and where the arrow keys are. */
let anchor = ''
let cursor = ''

// ---- Drawing

export function render() {
  const match = findServers(search.value)
  const top = list.scrollTop
  const out: HTMLElement[] = []
  const count = (id: string): number =>
    serversIn(id).filter((s) => !match || match.has(s.id)).length +
    childrenOf(id).reduce((n, c) => n + count(c.id), 0)
  const level = (parent: string, depth: number) => {
    for (const c of childrenOf(parent)) {
      const n = count(c.id)
      if (match && !n) continue
      const open = !!match || !folded.has(c.id)
      out.push(heading(c, depth, n, open))
      if (!open) continue
      level(c.id, depth + 1)
      for (const s of serversIn(c.id)) if (!match || match.has(s.id)) out.push(row(s, depth + 1))
    }
  }
  level(ROOT, 0)
  if (match && !match.size) out.push(el('p', { className: 'none' }, 'No server matches.'))
  list.replaceChildren(...out)
  list.scrollTop = top

  for (const id of selected) if (!state.servers.some((s) => s.id === id)) selected.delete(id)
  paintSelection()
}

const indent = (node: HTMLElement, depth: number) => {
  node.style.paddingLeft = `${8 + depth * 14}px`
  node.ariaLevel = String(depth + 1)
}

function heading(c: Category, depth: number, count: number, open: boolean) {
  const more = el('button', { className: 'edit', title: 'More', ariaLabel: `More for ${c.name}`, tabIndex: -1 }, '⋯')
  const h = el(
    'div',
    { className: open ? 'category' : 'category shut', role: 'treeitem' },
    iconEl(c.icon),
    el('span', { className: 'name' }, c.name),
    el('span', { className: 'total' }, String(count)),
    more,
  )
  // A long name is cut off; show it whole on hover then, and only then.
  h.onpointerenter = () => {
    const name = h.querySelector<HTMLElement>('.name')!
    h.title = name.scrollWidth > name.clientWidth ? c.name : ''
  }
  h.dataset.category = c.id
  h.ariaExpanded = String(open)
  indent(h, depth)
  h.onclick = () => {
    if (search.value) return
    fold(c.id, open)
    render()
  }
  const options = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    menu(e.clientX, e.clientY, categoryMenu(c))
  }
  h.oncontextmenu = options
  more.onclick = options
  return h
}

function fold(id: string, shut: boolean) {
  if (shut) folded.add(id)
  else folded.delete(id)
  localStorage.setItem('folded', JSON.stringify([...folded]))
}

/** Opens a category and everything above it, so that its contents can be seen. */
export function reveal(id: string) {
  for (let c = category(id); c; c = category(c.parent)) fold(c.id, false)
}

function row(s: Server, depth: number) {
  const open = tabs.tabCount(s.id)
  const more = el('button', { className: 'edit', title: 'More', ariaLabel: `More for ${s.name}`, tabIndex: -1 }, '⋯')
  const r = el(
    'div',
    { className: 'server', role: 'treeitem', title: `${s.name}\n${address(s)}\nDouble-click to connect` },
    el('span', { className: 'name' }, s.name),
    el('span', { className: 'host' }, s.host),
    open > 0 && openCount(open),
    more,
  )
  r.dataset.id = s.id
  indent(r, depth)
  // No re-render here: that would replace the row between the two clicks of a double-click.
  r.onclick = (e) => pick(s.id, e)
  r.ondblclick = () => tabs.openTab(s)
  const options = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!selected.has(s.id)) selectOnly(s.id)
    menu(e.clientX, e.clientY, serverMenu())
  }
  r.oncontextmenu = options
  more.onclick = options
  more.ondblclick = (e) => e.stopPropagation()
  return r
}

const openCount = (n: number) => el('span', { className: 'count', title: `${n} open` }, String(n))

/** Tab changes alter only the counts; the rows stay in place. */
export function updateCounts() {
  for (const r of rows()) {
    const n = tabs.tabCount(r.dataset.id!)
    r.querySelector('.count')?.remove()
    if (n) r.querySelector('.edit')!.before(openCount(n))
  }
}

// ---- Menus

function serverMenu(): MenuItem[] {
  const chosen = state.servers.filter((s) => selected.has(s.id))
  const [s] = chosen
  const ids = chosen.map((s) => s.id)
  const move = { label: 'Move to…', run: () => forms.moveServers(ids) }
  const script = { label: 'Run a script…', run: () => broadcast.open({ servers: ids }) }
  if (chosen.length > 1)
    return [
      { label: `Open ${chosen.length} servers`, run: () => chosen.forEach((s) => tabs.openTab(s)) },
      script,
      move,
      { label: `Delete ${chosen.length} servers…`, run: () => void removeServers(chosen), danger: true },
    ]
  return [
    { label: 'Open in new tab', run: () => tabs.openTab(s) },
    script,
    { label: 'Edit…', run: () => forms.editServer(s) },
    { label: 'Duplicate…', run: () => forms.editServer({ ...s, id: '', name: `${s.name} copy` }) },
    move,
    { label: 'Delete…', run: () => void removeServers(chosen), danger: true },
  ]
}

function categoryMenu(c: Category): MenuItem[] {
  const items: MenuItem[] = [
    { label: 'Add server here…', run: () => forms.editServer(undefined, c.id) },
    { label: 'Add category inside…', run: () => forms.editCategory(undefined, c.id) },
    { label: 'Name and icon…', run: () => forms.editCategory(c) },
    { label: 'Move to…', run: () => forms.moveCategory(c) },
    { label: 'Sort contents A to Z', run: () => sort(c.id) },
  ]
  const inside = state.servers.filter((s) => isWithin(s.category, c.id)).map((s) => s.id)
  if (inside.length) items.unshift({ label: 'Run a script on these servers…', run: () => broadcast.open({ servers: inside }) })
  if (c.id !== 'default') items.push({ label: 'Delete category…', run: () => void removeCategory(c), danger: true })
  return items
}

const sort = (id: string) => {
  const ids = [...childrenOf(id).sort(byName), ...serversIn(id).sort(byName)].map((x) => x.id)
  api.arrange(ids).then(reload).catch(fail)
}

async function removeServers(chosen: Server[]) {
  const what = chosen.length > 1 ? `${chosen.length} servers` : chosen[0].name
  const where = chosen.length > 1 ? 'They are' : 'It is'
  const ok = await confirmDialog(
    `Delete ${what}?`,
    `${where} removed from Shoal only. PuTTY and the ${chosen.length > 1 ? 'servers' : 'server'} are not touched.`,
    'Delete',
  )
  if (ok) await api.deleteServers(chosen.map((s) => s.id)).then(reload).catch(fail)
}

async function removeCategory(c: Category) {
  const filled = serversIn(c.id).length || childrenOf(c.id).length
  const goes = c.parent ? category(c.parent)!.name : 'the default category'
  const ok =
    !filled ||
    (await confirmDialog(
      `Delete ${c.name}?`,
      c.parent
        ? `No servers are deleted. Everything inside moves to ${goes}.`
        : `No servers are deleted. Servers directly inside move to ${goes}, and categories inside move to the top level.`,
      'Delete category',
    ))
  if (ok) await api.deleteCategory(c.id).then(reload).catch(fail)
}

// ---- Selection

const rows = () => [...list.querySelectorAll<HTMLElement>('.server')]

function paintSelection() {
  for (const r of rows()) r.ariaSelected = String(selected.has(r.dataset.id!))
}

function selectOnly(id: string) {
  selected.clear()
  if (id) selected.add(id)
  anchor = cursor = id
  paintSelection()
}

function selectRange(to: string) {
  const ids = rows().map((r) => r.dataset.id!)
  const [a, b] = [ids.indexOf(anchor), ids.indexOf(to)]
  if (a < 0) return selectOnly(to)
  selected.clear()
  for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(id)
  cursor = to
  paintSelection()
}

function pick(id: string, e: MouseEvent) {
  if (e.shiftKey) selectRange(id)
  else if (e.ctrlKey || e.metaKey) {
    if (!selected.delete(id)) selected.add(id)
    anchor = cursor = id
    paintSelection()
  } else selectOnly(id)
}

function keys(e: KeyboardEvent) {
  const ids = rows().map((r) => r.dataset.id!)
  const at = ids.indexOf(cursor)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (!next) return
    if (e.shiftKey) selectRange(next)
    else selectOnly(next)
    list.querySelector(`[data-id="${next}"]`)?.scrollIntoView({ block: 'nearest' })
  } else if (e.key === 'Enter') {
    const s = state.servers.find((s) => s.id === (ids[at] ?? ids[0]))
    if (s) tabs.openTab(s)
  } else if (e.key === 'Escape') {
    search.value = ''
    render()
    tabs.focusActive()
  } else if (e.code === 'KeyA' && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.currentTarget === list) {
    for (const id of ids) selected.add(id)
    paintSelection()
  } else return
  e.preventDefault()
}

search.oninput = () => {
  selectOnly('')
  render()
  selectOnly(rows()[0]?.dataset.id ?? '')
}
search.onkeydown = keys
list.onkeydown = keys

// ---- Drag and drop
// Pointer events rather than HTML drag-and-drop: the two webviews differ in the
// latter, and Tauri takes it over on Windows.

type Drop =
  | { kind: 'server'; category: string; before: string | null }
  | { kind: 'category'; parent: string; before: string | null }

interface Drag {
  servers: string[]
  category: string | null
  ghost: HTMLElement
  drop: Drop | null
  x: number
  y: number
  scroll: number
  hover: { id: string; timer: number } | null
}

let press: { x: number; y: number; item: HTMLElement; pointer: number } | null = null
let drag: Drag | null = null

list.addEventListener('pointerdown', (e) => {
  const target = e.target as HTMLElement
  const item = target.closest<HTMLElement>('.server, .category')
  if (e.button === 0 && item && !target.closest('.edit')) press = { x: e.clientX, y: e.clientY, item, pointer: e.pointerId }
})

list.addEventListener('pointermove', (e) => {
  if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) begin(press)
  if (!drag) return
  drag.x = e.clientX
  drag.y = e.clientY
  aim()
})

list.addEventListener('pointerup', () => {
  press = null
  if (!drag) return
  // The click that follows would otherwise fold a category or change the selection.
  addEventListener('click', swallow, { capture: true, once: true })
  setTimeout(() => removeEventListener('click', swallow, true))
  const { drop, servers, category } = drag
  end()
  if (drop) void apply(drop, servers, category)
})
list.addEventListener('pointercancel', end)
addEventListener('blur', end)
addEventListener(
  'keydown',
  (e) => {
    if (!drag || e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    end()
  },
  true,
)

const swallow = (e: Event) => {
  e.preventDefault()
  e.stopPropagation()
}

function begin(p: NonNullable<typeof press>) {
  closeMenu()
  const { id, category: cat } = p.item.dataset
  if (id && !selected.has(id)) selectOnly(id)
  const servers = id ? state.servers.filter((s) => selected.has(s.id)).map((s) => s.id) : []
  const label = servers.length > 1 ? `${servers.length} servers` : p.item.querySelector('.name')!.textContent!
  const ghost = el('div', { className: 'ghost' }, label)
  document.body.append(ghost)
  document.body.classList.add('dragging')
  list.setPointerCapture(p.pointer)
  // Keeps scrolling while the pointer rests near an edge.
  const scroll = window.setInterval(() => {
    if (!drag) return
    const box = list.getBoundingClientRect()
    const by = drag.y < box.top + 28 ? -9 : drag.y > box.bottom - 28 ? 9 : 0
    if (!by) return
    list.scrollTop += by
    aim()
  }, 16)
  drag = { servers, category: cat ?? null, ghost, drop: null, x: p.x, y: p.y, scroll, hover: null }
}

function end() {
  press = null
  if (!drag) return
  clearInterval(drag.scroll)
  clearTimeout(drag.hover?.timer)
  drag.ghost.remove()
  drag = null
  document.body.classList.remove('dragging')
  unmark()
}

const unmark = () => {
  for (const n of list.querySelectorAll('.into, .before, .after')) n.classList.remove('into', 'before', 'after')
  list.classList.remove('into')
}

/** The next sibling, or null for the end. */
const after = (all: { id: string }[], id: string) => all[all.findIndex((x) => x.id === id) + 1]?.id ?? null

/** Works out what releasing here would do, and shows it. */
function aim() {
  const d = drag!
  d.ghost.style.transform = `translate(${d.x + 12}px, ${d.y + 8}px)`
  unmark()
  d.drop = null

  const under = document.elementFromPoint(d.x, d.y)
  const over = under?.closest<HTMLElement>('.server, .category')
  const heading = over?.dataset.category
  if (heading !== d.hover?.id) {
    clearTimeout(d.hover?.timer)
    d.hover = heading ? { id: heading, timer: window.setTimeout(() => unfold(heading), 600) } : null
  }
  if (!over || !list.contains(over)) {
    // The empty space below the tree.
    if (under === list && d.category) {
      list.classList.add('into')
      d.drop = { kind: 'category', parent: ROOT, before: null }
    }
    return
  }
  const box = over.getBoundingClientRect()
  const at = (d.y - box.top) / box.height
  d.drop = d.category ? aimCategory(d.category, over, at) : aimServers(over, at)
}

function unfold(id: string) {
  if (!drag || !folded.has(id)) return
  fold(id, false)
  render()
  aim()
}

function aimServers(over: HTMLElement, at: number): Drop {
  const { id, category: cat } = over.dataset
  if (cat) {
    over.classList.add('into')
    return { kind: 'server', category: cat, before: null }
  }
  const s = state.servers.find((s) => s.id === id)!
  over.classList.add(at < 0.5 ? 'before' : 'after')
  return { kind: 'server', category: s.category, before: at < 0.5 ? s.id : after(serversIn(s.category), s.id) }
}

function aimCategory(moving: string, over: HTMLElement, at: number): Drop | null {
  const { id, category: cat } = over.dataset
  // Over a server means into the category that holds it.
  const target = category(cat ?? state.servers.find((s) => s.id === id)!.category)!
  if (isWithin(target.id, moving)) return null
  if (cat && at < 0.3) {
    over.classList.add('before')
    return { kind: 'category', parent: target.parent, before: target.id }
  }
  // Below an open category is its contents, so "after" makes sense only for a closed one.
  const closed = over.classList.contains('shut') || over.querySelector('.total')?.textContent === '0' && !childrenOf(target.id).length
  if (cat && at > 0.7 && closed) {
    over.classList.add('after')
    return { kind: 'category', parent: target.parent, before: after(childrenOf(target.parent), target.id) }
  }
  list.querySelector(`[data-category="${target.id}"]`)?.classList.add('into')
  return { kind: 'category', parent: target.id, before: null }
}

async function apply(drop: Drop, servers: string[], moving: string | null) {
  try {
    if (drop.kind === 'category') await api.moveCategory(moving!, drop.parent, drop.before)
    else {
      const left = servers.some((id) => state.servers.find((s) => s.id === id)?.category !== drop.category)
      await api.moveServers(servers, drop.category, drop.before)
      if (left && servers.length > 1) toast(`Moved ${servers.length} servers to ${category(drop.category)?.name}`)
    }
    await reload()
  } catch (e) {
    fail(e)
  }
}
