import { getCurrentWindow } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { api, type Server } from './api'
import * as tabs from './tabs'
import { byId, confirmDialog, dialog, el, fail, isMac, menu, toast } from './ui'

let servers: Server[] = []
let selected = ''
const folded = new Set<string>(JSON.parse(localStorage.getItem('folded') ?? '[]'))

const list = byId('servers')
const search = byId<HTMLInputElement>('search')

async function reload() {
  const r = await api.listServers()
  servers = r.servers.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  tabs.refreshServers(servers)
  const note = byId('missing')
  note.hidden = r.missingKeys === 0
  if (r.missingKeys) {
    const find = el('button', { className: 'link' }, 'Choose the folder with your keys')
    find.onclick = () => void relink()
    const n = r.missingKeys
    note.replaceChildren(`${n} ${n === 1 ? 'server has a key file' : 'servers have key files'} not found on this computer. `, find)
  }
  render()
}

function visible(): Server[] {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  return servers.filter((s) => {
    const hay = `${s.name} ${s.user}@${s.host} ${s.group}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

function render() {
  const shown = visible()
  const groups = new Map<string, Server[]>()
  for (const s of shown) groups.set(s.group, [...(groups.get(s.group) ?? []), s])
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b))

  const top = list.scrollTop
  list.replaceChildren()
  for (const name of names) {
    const shut = name !== '' && folded.has(name) && !search.value
    if (name) {
      const head = el('button', { className: shut ? 'group shut' : 'group', tabIndex: -1 }, name)
      head.onclick = () => {
        if (!folded.delete(name)) folded.add(name)
        localStorage.setItem('folded', JSON.stringify([...folded]))
        render()
      }
      list.append(head)
    }
    if (!shut) list.append(...groups.get(name)!.map(row))
  }
  if (!shown.length && servers.length) list.append(el('p', { className: 'none' }, 'No server matches.'))
  list.scrollTop = top
  renderEmpty()
}

function row(s: Server) {
  const count = tabs.tabCount(s.id)
  const edit = el('button', { className: 'edit', title: 'Edit', ariaLabel: `Edit ${s.name}`, tabIndex: -1 }, '⋯')
  const r = el(
    'div',
    { className: 'server', role: 'option', title: `${s.user ? s.user + '@' : ''}${s.host}:${s.port}\nDouble-click to connect` },
    el('span', { className: 'name' }, s.name),
    el('span', { className: 'host' }, s.host),
    count > 0 && el('span', { className: 'count', title: `${count} open` }, String(count)),
    edit,
  )
  r.dataset.id = s.id
  r.ariaSelected = String(s.id === selected)
  // Not a re-render: that would replace the row between the two clicks of a double-click.
  r.onclick = () => select(s.id)
  r.ondblclick = () => tabs.openTab(s)
  const options = (x: number, y: number) => {
    select(s.id)
    menu(x, y, [
      { label: 'Open in new tab', run: () => tabs.openTab(s) },
      { label: 'Edit…', run: () => editServer(s) },
      { label: 'Duplicate…', run: () => editServer({ ...s, id: '', name: `${s.name} copy` }) },
      { label: 'Delete…', run: () => void remove(s), danger: true },
    ])
  }
  r.oncontextmenu = (e) => {
    e.preventDefault()
    options(e.clientX, e.clientY)
  }
  edit.onclick = (e) => {
    e.stopPropagation()
    options(e.clientX, e.clientY)
  }
  edit.ondblclick = (e) => e.stopPropagation()
  return r
}

const rows = () => [...list.querySelectorAll<HTMLElement>('.server')]

function select(id: string) {
  selected = id
  for (const r of rows()) {
    const on = r.dataset.id === id
    r.ariaSelected = String(on)
    if (on) r.scrollIntoView({ block: 'nearest' })
  }
}

function listKeys(e: KeyboardEvent) {
  const all = rows()
  const at = all.findIndex((r) => r.dataset.id === selected)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = all[Math.min(all.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) select(next.dataset.id!)
  } else if (e.key === 'Enter') {
    const s = servers.find((s) => s.id === (all[at] ?? all[0])?.dataset.id)
    if (s) tabs.openTab(s)
  } else if (e.key === 'Escape') {
    search.value = ''
    render()
    tabs.focusActive()
  } else return
  e.preventDefault()
}

function renderEmpty() {
  const box = byId('empty')
  box.hidden = tabs.hasTabs()
  if (box.hidden) return
  const key = (k: string) => (isMac ? `⌘${k}` : `Ctrl+Shift+${k}`)
  if (servers.length) {
    const hints: [string, string][] = [
      ['Find a server', key('O')],
      ['Same server in another tab', key('T')],
      ['Switch tabs', 'Ctrl+Tab'],
      ['Close tab', key('W')],
      ['Find in terminal', key('F')],
    ]
    box.replaceChildren(
      el('p', {}, 'Double-click a server to connect. Each double-click opens another tab.'),
      el('dl', {}, ...hints.flatMap(([what, k]) => [el('dt', {}, what), el('dd', {}, el('kbd', {}, k))])),
    )
  } else {
    const add = el('button', { className: 'primary' }, 'Add a server')
    add.onclick = () => editServer()
    const imp = el('button', {}, 'Import from PuTTY')
    imp.onclick = () => void importDialog()
    box.replaceChildren(el('p', {}, 'No servers yet.'), el('div', { className: 'actions' }, imp, add))
  }
}

function editServer(s?: Server) {
  const v: Server = s ?? { id: '', name: '', host: '', port: 22, user: '', keyPath: '', group: '' }
  const text = (value: string, placeholder = '') =>
    el('input', { type: 'text', value, placeholder, spellcheck: false, autocomplete: 'off' })
  const name = text(v.name, 'Same as host')
  const host = text(v.host)
  const port = el('input', { type: 'number', min: '1', max: '65535', value: String(v.port), required: true })
  const user = text(v.user, 'Ask when connecting')
  const key = text(v.keyPath, 'None: use agent or password')
  const group = text(v.group, 'Optional')
  host.required = true

  const groups = el('datalist', { id: 'groups' })
  for (const g of new Set(servers.map((s) => s.group).filter(Boolean))) groups.append(el('option', { value: g }))
  group.setAttribute('list', 'groups')

  const browse = el('button', { type: 'button' }, 'Browse…')
  browse.onclick = async () => {
    const path = await open({ title: 'Choose a private key' })
    if (path) key.value = path
  }
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const forget = el('button', { type: 'button', className: 'link' }, 'Forget saved password and passphrase')
  forget.onclick = () => api.forgetSecrets(v).then(() => toast('Forgotten'), fail)

  const form = el(
    'form',
    {},
    el('label', {}, 'Name', name),
    el('div', { className: 'pair' }, el('label', {}, 'Host', host), el('label', { className: 'port' }, 'Port', port)),
    el('label', {}, 'User name', user),
    el('label', {}, 'Private key (.ppk, OpenSSH or PEM)', el('div', { className: 'pair' }, key, browse)),
    el('label', {}, 'Group', group),
    groups,
    v.id !== '' && forget,
    el('div', { className: 'actions' }, cancel, el('button', { type: 'submit', className: 'primary' }, 'Save')),
  )
  const d = dialog(v.id ? 'Edit server' : 'Add server', form)
  cancel.onclick = () => d.close()
  form.onsubmit = (e) => {
    e.preventDefault()
    const h = host.value.trim()
    api
      .saveServer({
        id: v.id,
        name: name.value.trim() || h,
        host: h,
        port: port.valueAsNumber,
        user: user.value.trim(),
        keyPath: key.value.trim(),
        group: group.value.trim(),
      })
      .then(() => {
        d.close()
        return reload()
      })
      .catch(fail)
  }
  host.focus()
}

async function remove(s: Server) {
  const ok = await confirmDialog(`Delete ${s.name}?`, 'It is removed from Shoal only. PuTTY and the server are not touched.', 'Delete')
  if (!ok) return
  await api.deleteServer(s.id).then(reload).catch(fail)
}

async function importDialog() {
  const found = await api.countPutty().catch(() => 0)
  const run = async (path: string | null) => {
    try {
      const r = await api.importPutty(path)
      d.close()
      await reload()
      toast(`Imported ${r.added}${r.skipped ? `, skipped ${r.skipped} already here` : ''}`)
    } catch (e) {
      fail(e)
    }
  }
  const local = el('button', { className: 'primary' }, `Import ${found} from this computer`)
  local.onclick = () => void run(null)
  const file = el('button', { className: found ? '' : 'primary' }, 'Choose a .reg file…')
  file.onclick = async () => {
    const path = await open({ title: 'Choose an exported .reg file', filters: [{ name: 'Registry export', extensions: ['reg'] }] })
    if (path) await run(path)
  }
  const d = dialog(
    'Import from PuTTY',
    el(
      'p',
      {},
      found
        ? `PuTTY has ${found} SSH ${found === 1 ? 'session' : 'sessions'} saved here. Servers you already have are skipped.`
        : 'No PuTTY sessions are saved on this computer.',
    ),
    el('p', {}, 'To bring sessions from another Windows computer, run this there and choose the file it creates:'),
    el('pre', {}, 'reg export HKCU\\Software\\SimonTatham\\PuTTY\\Sessions putty.reg'),
    el('div', { className: 'actions' }, file, found > 0 && local),
  )
}

async function relink() {
  const folder = await open({ directory: true, title: 'Choose the folder with your keys' })
  if (!folder) return
  try {
    const n = await api.relinkKeys(folder)
    await reload()
    toast(n ? `Found keys for ${n} ${n === 1 ? 'server' : 'servers'}` : 'No matching key files in that folder')
  } catch (e) {
    fail(e)
  }
}

search.oninput = () => {
  render()
  if (!rows().some((r) => r.dataset.id === selected)) select(rows()[0]?.dataset.id ?? '')
}
search.onkeydown = listKeys
list.onkeydown = listKeys
byId('add').onclick = () => editServer()
byId('import').onclick = () => void importDialog()
byId('toggle').onclick = () => document.body.classList.toggle('no-side')
addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
})

// Tab changes alter only the counts, so existing rows stay in place: replacing
// them mid-click would break double-clicks.
tabs.setOnChange(() => {
  for (const r of rows()) {
    const n = tabs.tabCount(r.dataset.id!)
    r.querySelector('.count')?.remove()
    if (n) r.querySelector('.edit')!.before(el('span', { className: 'count', title: `${n} open` }, String(n)))
  }
  renderEmpty()
})

let asking = false
void getCurrentWindow().onCloseRequested(async (e) => {
  const live = tabs.liveCount()
  if (!live) return
  e.preventDefault()
  if (asking) return
  asking = true
  const ok = await confirmDialog('Quit Shoal?', tabs.sessionsEnd(live), 'Quit')
  asking = false
  if (ok) await getCurrentWindow().destroy()
})

reload().catch(fail)
