// Runs one script on many servers at once. Each gets a connection of its own without a
// terminal, so it can report its output and exit code separately.

import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { api, type Server, type SessionEvent } from './api'
import { iconEl } from './icons'
import { promptForm } from './prompt'
import * as snippets from './snippets'
import { address, findServers, flatten, isWithin, pathOf, serversIn, state } from './state'
import * as tabs from './tabs'
import { byId, confirmDialog, el, fail, isMac, toast } from './ui'

/** Connections at the same time. The rest wait their turn. */
const AT_ONCE = 8
/** Characters of output kept per server. */
const KEEP = 200_000

const chosen = new Set<string>()
let jobs: Job[] = []

const count = (n: number, what = 'server') => `${n} ${what}${n === 1 ? '' : 's'}`

// ---- One server's run

type Outcome = 'waiting' | 'running' | 'done' | 'failed' | 'stopped'

class Job {
  state: Outcome = 'waiting'
  asking = false
  readonly node = el('details', { className: 'result' })
  private readonly session = crypto.randomUUID()
  private readonly decoder = new TextDecoder()
  private readonly message = el('span', { className: 'message' }, 'Waiting')
  private readonly stopButton = el('button', { className: 'quiet' }, 'Stop')
  private readonly card = el('div')
  private readonly output = el('pre')
  private question: number | null = null
  /** What Shoal and the login banner said. Shown only when the script never started. */
  private notices = ''
  /** When the script started, or 0. */
  private started = 0

  constructor(
    readonly server: Server,
    private readonly script: string,
  ) {
    this.stopButton.onclick = (e) => {
      // Inside the summary a click would also fold the result.
      e.preventDefault()
      this.stop()
    }
    this.node.append(
      el(
        'summary',
        {},
        el('span', { className: 'dot' }),
        el('span', { className: 'name' }, server.name),
        el('span', { className: 'path' }, pathOf(server.category)),
        this.message,
        this.stopButton,
      ),
      this.card,
      this.output,
    )
    this.node.dataset.state = this.state
  }

  get over() {
    return this.state !== 'waiting' && this.state !== 'running'
  }

  start() {
    this.set('running', 'Connecting…')
    api
      .runScript(this.session, this.server, this.script, (m) => {
        if (this.over) return
        if (m instanceof Uint8Array) {
          this.print(this.decoder.decode(m, { stream: true }))
          void api.ack(this.session, m.length)
        } else this.handle(m)
      })
      .catch((e) => this.end('failed', String(e)))
  }

  private handle(e: SessionEvent) {
    if (e.type === 'notice') this.notices += `${e.text}\n`
    else if (e.type === 'connected') {
      this.started = Date.now()
      this.set('running', 'Running…')
    } else if (e.type === 'prompt') {
      this.question = e.id
      this.asking = true
      const { form, focus } = promptForm(e.prompt, (answer) => {
        this.clearQuestion()
        void api.answer(e.id, answer)
        // On to the next server that asks.
        jobs.find((j) => j.asking)?.card.querySelector<HTMLElement>('input, button')?.focus()
        update()
      })
      this.card.replaceChildren(form)
      this.node.open = true
      if (!jobs.some((j) => j !== this && j.asking)) {
        form.scrollIntoView({ block: 'nearest' })
        if (tabs.currentView() === 'broadcast') focus.focus()
      }
      update()
    } else if (e.message === 'Stopped') this.end('stopped', 'Stopped')
    else this.end(e.clean ? 'done' : 'failed', e.message)
  }

  private clearQuestion() {
    this.question = null
    this.asking = false
    this.card.replaceChildren()
  }

  /** There is no terminal here, so colours and cursor movement are left out. */
  private print(text: string) {
    const plain = text
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    this.output.append(plain)
    const all = this.output.textContent!
    if (all.length > KEEP * 1.5) this.output.textContent = `(Earlier output left out)\n${all.slice(-KEEP)}`
  }

  stop() {
    if (this.over) return
    if (this.question !== null) void api.answer(this.question, null)
    if (this.state === 'waiting') this.end('stopped', 'Not started')
    else {
      this.message.textContent = 'Stopping…'
      void api.stopScript(this.session)
    }
  }

  private end(state: Outcome, message: string) {
    if (this.over) return
    this.clearQuestion()
    void api.disconnect(this.session)
    const took = this.started ? ` · ${((Date.now() - this.started) / 1000).toFixed(1)} s` : ''
    this.stopButton.remove()
    if (state === 'failed') {
      this.node.open = true
      if (!this.started) {
        this.print(`${this.notices}${message}`)
        message = 'Could not start'
      }
    }
    if (!this.output.textContent) this.output.append('(No output)')
    this.set(state, message + took)
    pump()
  }

  private set(state: Outcome, message: string) {
    this.state = this.node.dataset.state = state
    this.message.textContent = message
    update()
  }

  text() {
    return `=== ${this.server.name} (${address(this.server)}): ${this.message.textContent}\n${this.output.textContent!.trimEnd()}\n`
  }
}

/** Servers whose script has not ended yet. */
export const running = () => jobs.filter((j) => !j.over).length

/** What quitting would end, or '' when nothing is open. */
export function whatEnds() {
  const live = tabs.liveCount()
  const scripts = running()
  return [
    live && tabs.sessionsEnd(live),
    scripts && `A broadcast script has not finished on ${scripts} ${scripts === 1 ? 'server' : 'servers'}.`,
  ]
    .filter(Boolean)
    .join(' ')
}

function pump() {
  const busy = jobs.filter((j) => j.state === 'running').length
  for (const j of jobs.filter((j) => j.state === 'waiting').slice(0, Math.max(0, AT_ONCE - busy))) j.start()
}

// ---- The screen

const filter = el('input', { type: 'search', placeholder: 'Filter servers', ariaLabel: 'Filter servers', spellcheck: false })
const picks = el('div', { className: 'picks' })
const total = el('span')
const clear = el('button', { className: 'link' }, 'Clear')
const library = el('select', { ariaLabel: 'Use a snippet' })
const keep = el('button', { className: 'link' }, 'Save as snippet')
const script = el('textarea', {
  rows: 7,
  spellcheck: false,
  placeholder: 'df -h',
  ariaLabel: 'Script',
})
const run = el('button', { className: 'primary', title: `${isMac ? '⌘' : 'Ctrl'}+Enter` })
const stopAll = el('button', {}, 'Stop all')
const summary = el('span', { className: 'summary' })
const unfold = el('button', { className: 'link' })
const copy = el('button', { className: 'link' }, 'Copy all output')
const resultHead = el('div', { className: 'row result-head', hidden: true }, summary, unfold, copy)
const results = el('div', { className: 'results' })

byId('broadcast').append(
  el(
    'div',
    { className: 'targets' },
    el('h2', {}, 'Servers'),
    filter,
    picks,
    el('div', { className: 'row' }, total, clear),
  ),
  el(
    'div',
    { className: 'work' },
    el('h2', {}, 'Broadcast a script'),
    el(
      'p',
      { className: 'hint' },
      'Runs in the background on every server you tick, separately from your open tabs. Commands cannot ask questions there, so sudo works only where it needs no password.',
    ),
    el('div', { className: 'row' }, library, keep),
    script,
    el('div', { className: 'row' }, run, stopAll),
    resultHead,
    results,
  ),
)

const tick = (label: HTMLElement[], depth: number, changed: (on: boolean) => void) => {
  const box = el('input', { type: 'checkbox' })
  box.onchange = () => {
    changed(box.checked)
    update()
  }
  const row = el('label', { className: 'pick' }, box, ...label)
  row.style.paddingLeft = `${6 + depth * 16}px`
  return { box, row }
}

/** Brings the tick boxes in line with `chosen`; the rows stay, and so does the focus. */
let paint: (() => void)[] = []

function renderPicks() {
  const match = findServers(filter.value)
  const shown = state.servers.filter((s) => !match || match.has(s.id))
  const top = picks.scrollTop
  const out: HTMLElement[] = []
  paint = []
  for (const { c, depth } of flatten()) {
    const inside = shown.filter((s) => isWithin(s.category, c.id)).map((s) => s.id)
    if (!inside.length) continue
    const head = tick([iconEl(c.icon), el('b', {}, c.name)], depth, (on) => {
      for (const id of inside) on ? chosen.add(id) : chosen.delete(id)
    })
    paint.push(() => {
      const n = inside.filter((id) => chosen.has(id)).length
      head.box.checked = n === inside.length
      head.box.indeterminate = n > 0 && n < inside.length
    })
    out.push(head.row)
    // Categories come before servers here too, so a server follows the last category inside.
    for (const s of serversIn(c.id).filter((s) => shown.includes(s))) {
      const { box, row } = tick([el('span', {}, s.name)], depth + 1, (on) =>
        on ? chosen.add(s.id) : chosen.delete(s.id),
      )
      row.title = address(s)
      paint.push(() => (box.checked = chosen.has(s.id)))
      out.push(row)
    }
  }
  if (!out.length) out.push(el('p', { className: 'none' }, filter.value ? 'No server matches.' : 'No servers yet.'))
  picks.replaceChildren(...out)
  picks.scrollTop = top
}

/** The saved servers changed. */
export function refresh() {
  for (const id of chosen) if (!state.servers.some((s) => s.id === id)) chosen.delete(id)
  renderPicks()
  update()
}

export function renderSnippets() {
  library.replaceChildren(
    el('option', { value: '' }, 'Use a snippet…'),
    ...snippets.snippets().map((s) => el('option', { value: s.id }, s.name)),
  )
}

function update() {
  for (const f of paint) f()
  const left = running()
  total.textContent = `${chosen.size} selected`
  clear.hidden = !chosen.size
  keep.hidden = !script.value.trim()
  run.textContent = chosen.size ? `Run on ${count(chosen.size)}…` : 'Run…'
  run.disabled = !chosen.size || !script.value.trim() || left > 0
  stopAll.hidden = !left

  const n = (s: Outcome) => jobs.filter((j) => j.state === s).length
  const parts: [number, string][] = [
    [n('done'), 'done'],
    [n('failed'), 'failed'],
    [n('stopped'), 'stopped'],
    [n('running'), 'running'],
    [n('waiting'), 'waiting'],
    [jobs.filter((j) => j.asking).length, 'need an answer'],
  ]
  resultHead.hidden = !jobs.length
  summary.textContent = parts.filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(', ')
  unfold.textContent = jobs.some((j) => !j.node.open) ? 'Show all output' : 'Hide all output'

  const badge = byId('broadcast-left')
  badge.hidden = !left
  badge.textContent = String(left)
}

async function start() {
  if (run.disabled) return
  const text = script.value.trim()
  // In the order of the list, whatever order they were ticked in.
  const servers = flatten().flatMap(({ c }) => serversIn(c.id).filter((s) => chosen.has(s.id)))
  const names = el('ul', { className: 'names' }, ...servers.map((s) => el('li', {}, s.name, el('span', {}, pathOf(s.category)))))
  const ok = await confirmDialog(
    `Run on ${count(servers.length)}?`,
    'This script starts on all of them as soon as you confirm:',
    'Run',
    el('pre', { className: 'script' }, text),
    names,
  )
  if (!ok || running()) return
  jobs = servers.map((s) => new Job(s, text))
  for (const j of jobs) {
    j.node.open = jobs.length <= AT_ONCE
    j.node.ontoggle = update
  }
  results.replaceChildren(...jobs.map((j) => j.node))
  pump()
  update()
}

/** Shows the screen, with these servers ticked or this script filled in. */
export function open(with_: { servers?: string[]; script?: string } = {}) {
  if (with_.servers) {
    chosen.clear()
    for (const id of with_.servers) chosen.add(id)
    filter.value = ''
    renderPicks()
  }
  if (with_.script !== undefined) script.value = with_.script
  update()
  tabs.showView('broadcast')
  const first = picks.querySelector('input:checked')
  if (with_.servers) first?.scrollIntoView({ block: 'center' })
  script.focus()
}

filter.oninput = () => {
  renderPicks()
  update()
}
clear.onclick = () => {
  chosen.clear()
  update()
}
script.oninput = update
script.onkeydown = (e) => {
  if (e.key !== 'Enter' || !(isMac ? e.metaKey : e.ctrlKey)) return
  e.preventDefault()
  void start()
}
library.onchange = () => {
  const s = snippets.snippets().find((s) => s.id === library.value)
  library.value = ''
  if (s) script.value = s.command
  update()
  script.focus()
}
keep.onclick = () => snippets.edit({ id: '', name: '', command: script.value.trim() })
run.onclick = () => void start()
stopAll.onclick = () => {
  // Those still waiting first, so that none of them takes a freed place.
  for (const j of jobs.filter((j) => j.state === 'waiting')) j.stop()
  for (const j of jobs) j.stop()
}
unfold.onclick = () => {
  const show = jobs.some((j) => !j.node.open)
  for (const j of jobs) j.node.open = show
}
copy.onclick = () =>
  writeText(jobs.map((j) => j.text()).join('\n')).then(() => toast(`Copied the output of ${count(jobs.length)}`), fail)
byId('broadcast-toggle').onclick = () => (tabs.currentView() === 'broadcast' ? tabs.showView('terminals') : open())
