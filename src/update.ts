// Looks for a newer Shoal 30 seconds after it starts and then every 6 hours, as Remote
// Connection does, and offers it in a card. A check in the background fails silently; one the
// user asked for says what went wrong. Store copies are updated by the store and never check.

import { listen } from '@tauri-apps/api/event'
import { api, type Update, type UpdateInfo } from './api'
import * as broadcast from './broadcast'
import { confirmDialog, el, isMac, toast } from './ui'

const FIRST_CHECK = 30_000
const EVERY = 6 * 60 * 60_000

let info: UpdateInfo | null = null
/** The version offered last: "Later" puts it off until Shoal starts again. */
let offered = ''
let checking = false

const card = el('aside', { className: 'update', ariaLabel: 'Update', hidden: true })
document.body.append(card)

export const ready: Promise<UpdateInfo> = api.updateInfo().then((i) => (info = i))

export async function check(asked: boolean) {
  if (checking) return
  checking = true
  try {
    const update = await api.checkUpdate()
    if (update && (asked || update.version !== offered)) offer(update)
    else if (!update && asked) toast(`Shoal ${info?.version ?? ''} is the latest version.`)
  } catch (e) {
    if (asked) toast(String(e))
  } finally {
    checking = false
  }
}

const mb = (n: number) => (n / 1024 / 1024).toFixed(1)

function offer(update: Update) {
  offered = update.version
  const inPlace = info?.installsInPlace ?? false
  const later = el('button', {}, 'Later')
  const go = el('button', { className: 'primary' }, inPlace ? 'Install and restart' : 'Download')
  const bar = el('progress', { max: 1, value: 0, hidden: true })
  const status = el('span', { className: 'status' })
  const how = inPlace
    ? 'Shoal closes, updates and opens again.'
    : isMac
      ? 'The disk image opens in your browser. Drag Shoal into Applications to replace this copy.'
      : 'The new package opens in your browser. Install it as you installed this one.'
  card.replaceChildren(
    el('strong', {}, `Shoal ${update.version} is available`),
    el('p', {}, `You have ${info?.version}. ${how}`),
    update.notes.trim() && el('p', { className: 'notes' }, update.notes.trim()),
    bar,
    el('div', { className: 'actions' }, status, later, go),
  )
  card.hidden = false
  later.onclick = () => {
    card.hidden = true
  }
  go.onclick = async () => {
    const ends = inPlace ? broadcast.whatEnds() : ''
    if (ends && !(await confirmDialog('Install the update?', ends, 'Install and restart'))) return
    go.disabled = later.disabled = true
    status.textContent = inPlace ? 'Downloading…' : ''
    try {
      await api.installUpdate((got, total) => {
        bar.hidden = false
        bar.max = total
        bar.value = got
        status.textContent = `${mb(got)} of ${mb(total)} MB`
      })
      // Windows: Shoal is quitting and the installer takes over.
      if (inPlace) status.textContent = 'Starting the installer…'
      else card.hidden = true
    } catch (e) {
      toast(String(e))
      go.disabled = later.disabled = false
      bar.hidden = true
      status.textContent = ''
    }
  }
}

void ready.then((i) => {
  if (i.channel !== 'direct') return
  setTimeout(() => {
    void check(false)
    setInterval(() => void check(false), EVERY)
  }, FIRST_CHECK)
})

// Shoal > Check for Updates… in the macOS menu.
void listen('check-updates', () => void check(true))
