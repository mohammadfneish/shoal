// First, so that the page never shows the other theme while it loads.
import { onTheme, toggleTheme } from './theme'
import { getCurrentWindow } from '@tauri-apps/api/window'
import * as broadcast from './broadcast'
import * as forms from './forms'
import * as snippets from './snippets'
import { onReload, reload, state } from './state'
import * as tabs from './tabs'
import * as textSettings from './textsettings'
import './sidebar'
import * as tree from './tree'
import './update'
import { byId, confirmDialog, el, fail, menu } from './ui'
import * as welcome from './welcome'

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

function renderView() {
  const view = tabs.currentView()
  byId('welcome').hidden = view !== 'welcome'
  byId('broadcast').hidden = view !== 'broadcast'
  byId('broadcast-toggle').ariaPressed = String(view === 'broadcast')
  byId('new').ariaPressed = String(view === 'welcome' && tabs.hasTabs())
  if (view === 'welcome') welcome.render()
  snippets.update()
}

onReload(() => {
  tabs.refreshServers(state.servers)
  tree.render()
  broadcast.refresh()
  renderMissing()
  renderView()
})
tabs.setOnChange(() => {
  tree.updateCounts()
  renderView()
})

byId('add').onclick = () => {
  const box = byId('add').getBoundingClientRect()
  menu(box.left, box.bottom + 4, [
    { label: 'Add server…', run: () => forms.editServer() },
    { label: 'Add category…', run: () => forms.editCategory() },
  ])
}
byId('new').onclick = () => {
  tabs.showView('welcome')
  welcome.focus()
}
byId('import').onclick = () => void forms.importDialog()
const themeButton = byId('theme-toggle')
onTheme((t) => {
  themeButton.title = themeButton.ariaLabel = t === 'light' ? 'Switch to the dark theme' : 'Switch to the light theme'
})
themeButton.onclick = toggleTheme
byId('text-toggle').onclick = () => textSettings.open()
byId('toggle').onclick = () => document.body.classList.toggle('no-side')
addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault()
})

let asking = false
void getCurrentWindow().onCloseRequested(async (e) => {
  const ends = broadcast.whatEnds()
  if (!ends) return
  e.preventDefault()
  if (asking) return
  asking = true
  const ok = await confirmDialog('Quit Shoal?', ends, 'Quit')
  asking = false
  if (ok) await getCurrentWindow().destroy()
})

reload().catch(fail)
snippets.load().catch(fail)
