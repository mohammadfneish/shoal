import { getCurrentWindow } from '@tauri-apps/api/window'
import * as forms from './forms'
import { onReload, reload, state } from './state'
import * as tabs from './tabs'
import * as tree from './tree'
import { byId, confirmDialog, el, fail, isMac, menu } from './ui'

function renderMissing() {
  const note = byId('missing')
  const n = state.missingKeys
  note.hidden = n === 0
  if (!n) return
  const find = el('button', { className: 'link' }, 'Choose the folder with your keys')
  find.onclick = () => void forms.relink()
  const what = n === 1 ? 'server has a key file' : 'servers have key files'
  note.replaceChildren(`${n} ${what} not found on this computer. `, find)
}

function renderEmpty() {
  const box = byId('empty')
  box.hidden = tabs.hasTabs()
  if (box.hidden) return
  if (!state.servers.length) {
    const add = el('button', { className: 'primary' }, 'Add a server')
    add.onclick = () => forms.editServer()
    const imp = el('button', {}, 'Import from PuTTY')
    imp.onclick = () => void forms.importDialog()
    box.replaceChildren(el('p', {}, 'No servers yet.'), el('div', { className: 'actions' }, imp, add))
    return
  }
  const key = (k: string) => (isMac ? `⌘${k}` : `Ctrl+Shift+${k}`)
  const hints: [string, string][] = [
    ['Find a server', key('O')],
    ['Same server in another tab', key('T')],
    ['Switch tabs', 'Ctrl+Tab'],
    ['Close tab', `${key('W')} or middle-click`],
    ['Find in terminal', key('F')],
    ['Select several servers', `${isMac ? '⌘' : 'Ctrl'} or Shift+click`],
  ]
  box.replaceChildren(
    el('p', {}, 'Double-click a server to connect. Drag servers and categories to arrange them.'),
    el('dl', {}, ...hints.flatMap(([what, k]) => [el('dt', {}, what), el('dd', {}, el('kbd', {}, k))])),
  )
}

onReload(() => {
  tabs.refreshServers(state.servers)
  tree.render()
  renderMissing()
  renderEmpty()
})
tabs.setOnChange(() => {
  tree.updateCounts()
  renderEmpty()
})

byId('add').onclick = () => {
  const box = byId('add').getBoundingClientRect()
  menu(box.left, box.bottom + 4, [
    { label: 'Add server…', run: () => forms.editServer() },
    { label: 'Add category…', run: () => forms.editCategory() },
  ])
}
byId('import').onclick = () => void forms.importDialog()
byId('toggle').onclick = () => document.body.classList.toggle('no-side')
addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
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
