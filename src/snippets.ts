// Saved commands: a panel beside the terminal, and the list that Broadcast offers.

import { api, type Snippet } from './api'
import * as broadcast from './broadcast'
import * as tabs from './tabs'
import { byId, confirmDialog, dialog, el, fail, menu, toast } from './ui'

/** The ids are fixed, so that putting them back never doubles one or undoes an edit. */
const PREDEFINED: Snippet[] = [
  ['system', 'System overview', 'uname -a && uptime && head -3 /etc/os-release'],
  ['disk', 'Disk usage', 'df -h'],
  ['memory', 'Memory', 'free -h'],
  ['cpu', 'Top CPU processes', 'ps aux --sort=-%cpu | head -15'],
  ['mem-top', 'Top memory processes', 'ps aux --sort=-%mem | head -15'],
  ['ports', 'Listening ports', 'ss -tulpn'],
  ['syslog', 'Follow syslog', 'sudo journalctl -f'],
  ['errors', 'Recent errors', 'sudo journalctl -p err -n 50 --no-pager'],
  ['services', 'Failed services', 'systemctl --failed --no-pager'],
  ['folders', 'Largest folders here', 'du -xh --max-depth=1 . 2>/dev/null | sort -rh | head -15'],
  ['docker', 'Docker containers', "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'"],
  ['nginx', 'Check nginx configuration', 'sudo nginx -t'],
  ['updates', 'Updates waiting', 'apt list --upgradable 2>/dev/null | head -30'],
  ['reboot', 'Restart needed?', "cat /var/run/reboot-required 2>/dev/null || echo 'No restart needed'"],
  ['logins', 'Recent logins', 'last -n 10'],
].map(([id, name, command]) => ({ id: `shoal-${id}`, name, command }))

let all: Snippet[] = []
const panel = byId('snippets')
const toggle = byId('snippets-toggle')
const list = el('div', { className: 'snippet-list' })
const note = el('p', { className: 'snippet-note' })

export const snippets = () => all

export async function load() {
  all = (await api.snippets()) ?? PREDEFINED
  changed()
}

async function save(next: Snippet[]) {
  await api.saveSnippets(next)
  all = next
  changed()
}

function changed() {
  render()
  broadcast.renderSnippets()
}

function render() {
  const top = list.scrollTop
  list.replaceChildren(...all.map(card))
  if (!all.length) list.append(el('p', { className: 'none' }, 'No snippets. Press + to add one.'))
  list.scrollTop = top
  update()
}

/** Follows the active tab: snippets run there. */
export function update() {
  const tab = tabs.ready()
  note.textContent = tab ? `Runs in ${tab.title.textContent}` : 'Open a session to run snippets'
  for (const b of list.querySelectorAll<HTMLButtonElement>('.run')) b.disabled = !tab
}

function card(s: Snippet) {
  const run = el(
    'button',
    { className: 'icon run', title: 'Run in this session', ariaLabel: `Run ${s.name}` },
    el('span', { className: 'glyph play' }),
  )
  run.onclick = () => tabs.ready()?.type(s.command, true)
  const more = el('button', { className: 'icon more', title: 'More', ariaLabel: `More for ${s.name}` }, '⋯')
  const c = el(
    'div',
    { className: 'snippet' },
    el('div', { className: 'name' }, s.name),
    el('code', { title: s.command }, s.command),
    more,
    run,
  )
  const options = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const tab = tabs.ready()
    menu(e.clientX, e.clientY, [
      ...(tab ? [{ label: 'Type it without running', run: () => tab.type(s.command, false) }] : []),
      { label: 'Run on several servers…', run: () => broadcast.open({ script: s.command }) },
      { label: 'Edit…', run: () => edit(s) },
      { label: 'Delete…', run: () => void remove(s), danger: true },
    ])
  }
  c.oncontextmenu = options
  more.onclick = options
  return c
}

/** Adds the snippet when its id is empty. */
export function edit(s: Snippet = { id: '', name: '', command: '' }) {
  const name = el('input', { type: 'text', value: s.name, required: true, spellcheck: false, autocomplete: 'off' })
  const command = el('textarea', { value: s.command, required: true, rows: 6, spellcheck: false })
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const form = el(
    'form',
    {},
    el('label', {}, 'Name', name),
    el('label', {}, 'Command or script', command),
    el('div', { className: 'actions' }, cancel, el('button', { type: 'submit', className: 'primary' }, 'Save')),
  )
  const d = dialog(s.id ? 'Edit snippet' : 'Add snippet', form)
  cancel.onclick = () => d.close()
  form.onsubmit = (e) => {
    e.preventDefault()
    const next = { id: s.id || crypto.randomUUID(), name: name.value.trim(), command: command.value.trim() }
    if (!next.name || !next.command) return toast('A snippet needs a name and a command')
    save(s.id ? all.map((x) => (x.id === s.id ? next : x)) : [...all, next])
      .then(() => d.close())
      .catch(fail)
  }
  name.focus()
}

async function remove(s: Snippet) {
  const ok = await confirmDialog(`Delete ${s.name}?`, 'The snippet is removed from Shoal.', 'Delete')
  if (ok) await save(all.filter((x) => x.id !== s.id)).catch(fail)
}

function restore() {
  const missing = PREDEFINED.filter((p) => !all.some((s) => s.id === p.id))
  if (!missing.length) return toast('All predefined snippets are already here')
  save([...all, ...missing])
    .then(() => toast(`Put back ${missing.length} predefined ${missing.length === 1 ? 'snippet' : 'snippets'}`))
    .catch(fail)
}

function show(open: boolean) {
  panel.hidden = !open
  toggle.ariaPressed = String(open)
  localStorage.setItem('snippets', open ? 'open' : '')
}

const add = el('button', { className: 'icon', title: 'Add', ariaLabel: 'Add snippet' }, '+')
add.onclick = () => {
  const box = add.getBoundingClientRect()
  menu(box.left, box.bottom + 4, [
    { label: 'Add snippet…', run: () => edit() },
    { label: 'Put back predefined snippets', run: restore },
  ])
}
const close = el('button', { className: 'icon', title: 'Close', ariaLabel: 'Close snippets' }, '×')
close.onclick = () => show(false)
toggle.onclick = () => show(!!panel.hidden)
panel.append(el('div', { className: 'panel-head' }, el('h2', {}, 'Snippets'), add, close), note, list)
show(localStorage.getItem('snippets') === 'open')
