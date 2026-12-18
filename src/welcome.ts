// The screen without a terminal: connect by address, recent servers, shortcuts.

import logo from '../src-tauri/icons/128x128.png'
import type { Server } from './api'
import * as forms from './forms'
import { iconEl } from './icons'
import { recent } from './recent'
import { address, category, state } from './state'
import * as tabs from './tabs'
import { byId, el, isMac, toast } from './ui'
import * as update from './update'

const target = el('input', {
  type: 'text',
  placeholder: 'user@host:port and press Enter',
  ariaLabel: 'Connect to user@host:port',
  spellcheck: false,
  autocomplete: 'off',
})
const start = el('section')

/** Reads `user@host:port`. The user and the port may be left out; IPv6 goes in brackets. */
export function parseTarget(text: string): Server | null {
  const m = /^(?:ssh\s+)?(?:(\S+)@)?(?:\[([\da-f:.]+)\]|([^\s:@/[\]]+))(?::(\d+))?$/i.exec(text.trim())
  const port = Number(m?.[4] ?? 22)
  if (!m || port < 1 || port > 65535) return null
  const [user, host] = [m[1] ?? '', m[2] ?? m[3]]
  return { id: '', name: host, host, port, user, keyPath: '', category: '' }
}

function quickConnect() {
  const typed = parseTarget(target.value)
  if (!typed) {
    if (target.value.trim()) toast('Type the server as user@host:port, for example root@203.0.113.7')
    return
  }
  // A saved server brings its key along.
  const saved = state.servers.find(
    (s) => s.host === typed.host && s.port === typed.port && (!typed.user || s.user === typed.user),
  )
  target.value = ''
  tabs.openTab(saved ?? typed)
}

const bar = el(
  'form',
  { className: 'quick' },
  el('span', { className: 'glyph bolt' }),
  target,
  el('button', { type: 'submit', className: 'primary' }, 'Connect'),
)
bar.onsubmit = (e) => {
  e.preventDefault()
  quickConnect()
}
target.onkeydown = (e) => {
  if (e.key === 'Escape' && tabs.hasTabs()) tabs.showView('terminals')
}

const about = el('footer', { className: 'about' })
void update.ready.then((i) => {
  if (i.channel === 'store') {
    about.replaceChildren(`Shoal ${i.version} · Updates come from ${isMac ? 'the App Store' : 'the Microsoft Store'}`)
    return
  }
  const link = el('button', { className: 'link' }, 'Check for updates')
  link.onclick = async () => {
    link.disabled = true
    link.textContent = 'Checking…'
    await update.check(true)
    link.disabled = false
    link.textContent = 'Check for updates'
  }
  about.replaceChildren(`Shoal ${i.version} · `, link)
})

const key = (k: string) => (isMac ? `⌘${k}` : `Ctrl+Shift+${k}`)
const SHORTCUTS: [string, string][] = [
  ['Find a server', key('O')],
  ['New connection', key('N')],
  ['Same server in another tab', key('T')],
  ['Close tab', key('W')],
  ['Next / previous tab', 'Ctrl+Tab'],
  ['Go to tab 1–9', isMac ? '⌘1–9' : 'Ctrl+1–9'],
  ['Broadcast a script', key('E')],
  ['Snippets', key('S')],
  ['Find in terminal', key('F')],
  ['Copy / paste', isMac ? '⌘C / ⌘V' : 'Ctrl+Shift+C / V'],
  ['Show or hide servers', key('B')],
  ['Select several servers', `${isMac ? '⌘' : 'Ctrl'} or Shift+click`],
]

byId('welcome').append(
  el(
    'div',
    { className: 'welcome' },
    el(
      'header',
      {},
      el('img', { src: logo, alt: '' }),
      el(
        'div',
        {},
        el('h1', {}, 'Welcome to Shoal'),
        el('p', {}, 'A light SSH client with tabs, snippets and broadcast.'),
      ),
    ),
    bar,
    start,
    el(
      'section',
      {},
      el('h3', {}, 'Shortcuts'),
      el(
        'dl',
        { className: 'keys' },
        ...SHORTCUTS.map(([what, k]) => el('div', {}, el('dt', {}, what), el('dd', {}, el('kbd', {}, k)))),
      ),
    ),
    about,
  ),
)

function card(s: Server) {
  const b = el(
    'button',
    { className: 'recent', title: `Connect to ${address(s)}` },
    iconEl(category(s.category)?.icon || '🖥️'),
    el('span', { className: 'name' }, s.name),
    el('span', { className: 'host' }, address(s)),
  )
  b.onclick = () => tabs.openTab(s)
  return b
}

/** Only the part that changes, so that a half-typed address stays. */
export function render() {
  const list = recent()
  start.hidden = !list.length && state.servers.length > 0
  if (list.length) {
    start.replaceChildren(el('h3', {}, 'Recent'), el('div', { className: 'recents' }, ...list.map(card)))
  } else if (!start.hidden) {
    const add = el('button', {}, 'Add a server')
    add.onclick = () => forms.editServer()
    const imp = el('button', {}, 'Import from PuTTY')
    imp.onclick = () => void forms.importDialog()
    start.replaceChildren(el('h3', {}, 'No servers yet'), el('div', { className: 'row' }, add, imp))
  }
}

export const focus = () => target.focus()
