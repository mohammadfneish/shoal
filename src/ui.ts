export const isMac = navigator.userAgent.includes('Mac')
export const isLinux = !isMac && navigator.userAgent.includes('Linux')

type Child = Node | string | null | undefined | false

/** Creates an element. Text always goes in as text, never as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((c): c is Node | string => !!c))
  return node
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

let toastTimer = 0
export function toast(message: string) {
  const t = byId('toast')
  t.textContent = message
  t.hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (t.hidden = true), 5000)
}

export const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e))

/** A modal dialog. Esc closes it. */
export function dialog(title: string, ...body: Child[]) {
  const d = el('dialog', { ariaLabel: title }, el('h2', {}, title), ...body)
  d.addEventListener('close', () => d.remove())
  document.body.append(d)
  d.showModal()
  return d
}

export function confirmDialog(title: string, message: string, action: string, ...more: Child[]): Promise<boolean> {
  return new Promise((resolve) => {
    const ok = el('button', { className: 'danger' }, action)
    const cancel = el('button', {}, 'Cancel')
    const d = dialog(title, el('p', {}, message), ...more, el('div', { className: 'actions' }, cancel, ok))
    let result = false
    ok.onclick = () => {
      result = true
      d.close()
    }
    cancel.onclick = () => d.close()
    d.addEventListener('close', () => resolve(result))
    cancel.focus()
  })
}

export interface MenuItem {
  label: string
  run: () => void
  danger?: boolean
}

let openMenu: HTMLElement | null = null

export function closeMenu() {
  openMenu?.remove()
  openMenu = null
}

export function menu(x: number, y: number, items: MenuItem[]) {
  closeMenu()
  const m = el('div', { className: 'menu', role: 'menu' })
  for (const item of items) {
    const b = el('button', { role: 'menuitem', className: item.danger ? 'danger-text' : '' }, item.label)
    b.onclick = () => {
      closeMenu()
      item.run()
    }
    m.append(b)
  }
  document.body.append(m)
  m.style.left = `${Math.min(x, innerWidth - m.offsetWidth - 8)}px`
  m.style.top = `${Math.min(y, innerHeight - m.offsetHeight - 8)}px`
  openMenu = m
  m.querySelector('button')?.focus()
}

addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.contains(e.target as Node)) closeMenu()
})
addEventListener('blur', closeMenu)
addEventListener(
  'keydown',
  (e) => {
    if (!openMenu) return
    const items = [...openMenu.querySelectorAll('button')]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') closeMenu()
    else if (e.key === 'ArrowDown') items[(at + 1) % items.length].focus()
    else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length].focus()
    else return
    e.preventDefault()
    e.stopPropagation()
  },
  true,
)
