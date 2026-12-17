import { open } from '@tauri-apps/plugin-dialog'
import { api, type Category, type Server } from './api'
import { iconEl, iconPicker } from './icons'
import { category, DEFAULT, flatten, isWithin, pathOf, reload, ROOT, state } from './state'
import { reveal } from './tree'
import { dialog, el, fail, toast } from './ui'

const text = (value: string, placeholder = '') =>
  el('input', { type: 'text', value, placeholder, spellcheck: false, autocomplete: 'off' })

/** A drop-down of the category tree. */
function categorySelect(value: string, skip = '', top = false) {
  const s = el('select')
  if (top) s.append(el('option', { value: ROOT }, 'Top level'))
  for (const { c, depth } of flatten(skip)) s.append(el('option', { value: c.id }, '\u2003'.repeat(depth) + c.name))
  s.value = value
  return s
}

export function editServer(s?: Server, into = DEFAULT) {
  const v: Server = s ?? { id: '', name: '', host: '', port: 22, user: '', keyPath: '', category: into }
  const name = text(v.name, 'Same as host')
  const host = text(v.host)
  const port = el('input', { type: 'number', min: '1', max: '65535', value: String(v.port), required: true })
  const user = text(v.user, 'Ask when connecting')
  const key = text(v.keyPath, 'None: use agent or password')
  const where = categorySelect(v.category)
  host.required = true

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
    el('label', {}, 'Category', where),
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
        category: where.value,
      })
      .then(() => {
        d.close()
        reveal(where.value)
        return reload()
      })
      .catch(fail)
  }
  host.focus()
}

export function editCategory(c?: Category, into = ROOT, saved?: (id: string) => void) {
  const v: Category = c ?? { id: '', name: '', icon: '', parent: into }
  const name = text(v.name)
  name.required = true
  const parent = categorySelect(v.parent, v.id, true)
  const icon = iconPicker(v.icon)
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const form = el(
    'form',
    {},
    el('label', {}, 'Name', name),
    el('label', {}, 'Inside', parent),
    el('div', { className: 'label' }, 'Icon'),
    icon.node,
    el('div', { className: 'actions' }, cancel, el('button', { type: 'submit', className: 'primary' }, 'Save')),
  )
  const d = dialog(v.id ? 'Edit category' : 'Add category', form)
  cancel.onclick = () => d.close()
  form.onsubmit = (e) => {
    e.preventDefault()
    api
      .saveCategory({ id: v.id, name: name.value, icon: icon.value(), parent: parent.value })
      .then(async (id) => {
        d.close()
        reveal(parent.value)
        await reload()
        saved?.(id)
      })
      .catch(fail)
  }
  name.select()
}

/** A list of categories to choose one from. */
function choose(title: string, skip: string, top: boolean, picked: (id: string) => void) {
  const box = el('div', { className: 'choices' })
  const add = (id: string, label: string, depth: number, icon: HTMLElement | null) => {
    const b = el('button', { type: 'button' }, icon, label)
    b.style.paddingLeft = `${10 + depth * 18}px`
    b.onclick = () => {
      d.close()
      picked(id)
    }
    box.append(b)
  }
  if (top) add(ROOT, 'Top level', 0, null)
  for (const { c, depth } of flatten(skip)) add(c.id, c.name, depth, iconEl(c.icon))
  const create = el('button', { type: 'button' }, 'New category…')
  create.onclick = () => {
    d.close()
    editCategory(undefined, ROOT, picked)
  }
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const d = dialog(title, box, el('div', { className: 'actions' }, create, cancel))
  cancel.onclick = () => d.close()
}

export function moveServers(ids: string[]) {
  const name = ids.length > 1 ? `${ids.length} servers` : state.servers.find((s) => s.id === ids[0])!.name
  choose(`Move ${name} to`, '', false, (to) => {
    reveal(to)
    api
      .moveServers(ids, to, null)
      .then(reload)
      .then(() => toast(`Moved ${name} to ${pathOf(to)}`))
      .catch(fail)
  })
}

export function moveCategory(c: Category) {
  choose(`Move ${c.name} to`, c.id, true, (to) => {
    if (to && isWithin(to, c.id)) return
    if (to) reveal(to)
    api.moveCategory(c.id, to, null).then(reload).catch(fail)
  })
}

export async function importDialog() {
  const found = await api.countPutty().catch(() => 0)
  const run = async (path: string | null) => {
    try {
      const r = await api.importPutty(path)
      d.close()
      reveal(DEFAULT)
      await reload()
      const where = category(DEFAULT)!.name
      toast(`Imported ${r.added}${r.added ? ` into ${where}` : ''}${r.skipped ? `, skipped ${r.skipped} already here` : ''}`)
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

export async function relink() {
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
