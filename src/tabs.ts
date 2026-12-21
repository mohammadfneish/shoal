import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { api, type Prompt, type Server, type SessionEvent } from './api'
import * as forms from './forms'
import { promptForm } from './prompt'
import { noteRecent } from './recent'
import { address, DEFAULT, sameServer } from './state'
import { onTheme, theme } from './theme'
import { byId, confirmDialog, el, fail, isLinux, isMac, menu } from './ui'

type State = 'connecting' | 'connected' | 'closed'
export type View = 'terminals' | 'welcome' | 'broadcast'

/** Terminal colours for each theme. The light set darkens the ANSI colours to stay readable on white. */
const palettes = {
  dark: {
    background: '#0f1518',
    foreground: '#d3dde0',
    cursor: '#7fe3d0',
    cursorAccent: '#0f1518',
    selectionBackground: '#2c5560',
    black: '#1b2429',
    red: '#e8776f',
    green: '#8fcf8a',
    yellow: '#e3c07a',
    blue: '#74aee6',
    magenta: '#c89be0',
    cyan: '#6fcfc4',
    white: '#c9d4d7',
    brightBlack: '#6b7d84',
    brightRed: '#ff9a91',
    brightGreen: '#b0e6a8',
    brightYellow: '#f5d999',
    brightBlue: '#9bc8f5',
    brightMagenta: '#dfbaf2',
    brightCyan: '#98e8de',
    brightWhite: '#f2f7f8',
  },
  light: {
    background: '#ffffff',
    foreground: '#1b2a30',
    cursor: '#0e8576',
    cursorAccent: '#ffffff',
    selectionBackground: '#b8e2da',
    black: '#1b2a30',
    red: '#c0392b',
    green: '#2f8a3c',
    yellow: '#946200',
    blue: '#1f68b5',
    magenta: '#8a3fa8',
    cyan: '#0f827c',
    white: '#6e7c82',
    brightBlack: '#56666c',
    brightRed: '#d9503f',
    brightGreen: '#3a9c4a',
    brightYellow: '#a87600',
    brightBlue: '#2f7fcc',
    brightMagenta: '#9f55bd',
    brightCyan: '#14958e',
    brightWhite: '#8a979c',
  },
}

/** The terminal text. `family` is empty for this system's usual monospace font. */
export interface TermFont {
  family: string
  size: number
  /** CSS weight, 300 (light) to 700 (bold). Bold text is drawn 300 heavier. */
  weight: number
}

export const DEFAULT_FAMILY = isMac
  ? 'SF Mono, Menlo, monospace'
  : isLinux
    ? "'DejaVu Sans Mono', 'Ubuntu Mono', 'Liberation Mono', monospace"
    : 'Cascadia Mono, Consolas, monospace'
export const DEFAULT_FONT: TermFont = { family: '', size: isMac ? 13 : 14, weight: 400 }
export const SIZES = { min: 8, max: 32 }

let font: TermFont = {
  family: localStorage.getItem('fontFamily') ?? '',
  size: Number(localStorage.getItem('fontSize')) || DEFAULT_FONT.size,
  weight: Number(localStorage.getItem('fontWeight')) || DEFAULT_FONT.weight,
}

/** A font name is quoted; a list someone typed is used as it is. The usual font follows as a fallback. */
export function familyCss(family: string) {
  const f = family.trim()
  if (!f) return DEFAULT_FAMILY
  return `${/[,'"]/.test(f) ? f : `"${f}"`}, ${DEFAULT_FAMILY}`
}

function fontOptions(f: TermFont) {
  return {
    fontFamily: familyCss(f.family),
    fontSize: f.size,
    fontWeight: String(f.weight) as '400',
    fontWeightBold: String(Math.min(900, f.weight + 300)) as '700',
  }
}

export const termFont = (): TermFont => ({ ...font })

/**
 * The server list follows the same setting: the chosen font (the usual one keeps the list's own
 * font), a size that grows with the terminal's from 13 pixels, and the weight.
 */
function applyToList(f: TermFont) {
  const root = document.documentElement.style
  if (f.family.trim()) root.setProperty('--list-font', familyCss(f.family))
  else root.removeProperty('--list-font')
  root.setProperty('--list-size', `${Math.round((26 * f.size) / DEFAULT_FONT.size) / 2}px`)
  root.setProperty('--list-weight', String(f.weight))
}
applyToList(font)

/** Applies to every terminal. `keep` saves it for the next start; without it, it is a preview. */
export function setTermFont(f: TermFont, keep = true) {
  font = { ...f, size: Math.min(SIZES.max, Math.max(SIZES.min, Math.round(f.size))) }
  if (keep) {
    localStorage.setItem('fontFamily', font.family)
    localStorage.setItem('fontSize', String(font.size))
    localStorage.setItem('fontWeight', String(font.weight))
  }
  applyToList(font)
  const options = fontOptions(font)
  for (const t of tabs) Object.assign(t.term.options, options)
  active?.refit()
}

const tabs: Tab[] = []
// Open terminals change colour with the rest of the window. Runs once now, with no tabs yet.
onTheme((t) => {
  for (const tab of tabs) tab.term.options.theme = palettes[t]
})

/** The tab to go back to. It may be behind another view; see `visible`. */
let active: Tab | null = null
let view: View = 'terminals'
let onChange = () => {}

const utf8 = new TextEncoder()

class Tab {
  readonly title = el('span', { className: 'title' })
  readonly dot = el('span', { className: 'dot' })
  readonly button = el('div', { className: 'tab', role: 'tab', tabIndex: -1 })
  readonly pane = el('div', { className: 'pane' })
  readonly screen = el('div', { className: 'screen' })
  readonly term = new Terminal({
    theme: palettes[theme()],
    ...fontOptions(font),
    scrollback: 10000,
    cursorBlink: true,
    macOptionIsMeta: true,
    rightClickSelectsWord: false,
  })
  readonly fit = new FitAddon()
  readonly find = new SearchAddon()
  state: State = 'connecting'
  /** Changes on every reconnect, so late events from the old connection are ignored. */
  session = ''
  private undrawn = 0
  private card: HTMLElement | null = null
  private findBar: HTMLElement | null = null

  constructor(
    public server: Server,
    readonly number: number,
  ) {
    const close = el('button', { className: 'close', ariaLabel: 'Close tab', tabIndex: -1 }, '×')
    close.onclick = (e) => {
      e.stopPropagation()
      void closeTab(this)
    }
    this.button.append(this.dot, this.title, close)
    // Braces matter: an `on…` handler that returns false cancels the event.
    this.button.onpointerdown = (e) => {
      if (e.button === 0) activate(this)
    }
    // Middle-click closes. Without this the webview starts auto-scrolling instead
    // whenever the tab bar is too full to fit.
    this.button.onmousedown = (e) => {
      if (e.button === 1) e.preventDefault()
    }
    this.button.onauxclick = (e) => {
      if (e.button === 1) void closeTab(this)
    }
    this.button.oncontextmenu = (e) => {
      e.preventDefault()
      menu(e.clientX, e.clientY, [
        { label: 'Duplicate tab', run: () => openTab(this.server) },
        ...(this.server.id
          ? []
          : [{ label: 'Save server…', run: () => forms.editServer({ ...this.server, category: DEFAULT }) }]),
        { label: 'Reconnect', run: () => this.connect() },
        { label: 'Close', run: () => void closeTab(this) },
        { label: 'Close other tabs', run: () => void closeOthers(this) },
      ])
    }
    this.pane.append(this.screen)
    this.term.loadAddon(this.fit)
    this.term.loadAddon(this.find)
    this.term.attachCustomKeyEventHandler((e) => !isShortcut(e))
    this.term.onData((d) => this.input(utf8.encode(d)))
    this.term.onBinary((d) => this.input(Uint8Array.from(d, (c) => c.charCodeAt(0))))
    this.term.onResize(({ cols, rows }) => void api.resize(this.session, cols, rows))
    // As in PuTTY: selecting copies, right-click pastes.
    this.screen.addEventListener('pointerup', (e) => e.button === 0 && setTimeout(() => this.copy()))
    this.screen.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      void this.paste()
    })
  }

  mount() {
    byId('tabs').append(this.button)
    byId('panes').append(this.pane)
    this.term.open(this.screen)
    new ResizeObserver(() => this.refit()).observe(this.screen)
  }

  refit() {
    if (this.screen.clientWidth > 0) this.fit.fit()
  }

  connect() {
    if (this.session) void api.disconnect(this.session)
    const session = (this.session = crypto.randomUUID())
    this.undrawn = 0
    this.clearCard()
    this.setState('connecting')
    this.say(`Connecting to ${this.server.host}…`)
    api
      .connect(session, this.server, this.term.cols, this.term.rows, (m) => {
        if (session !== this.session) return
        if (m instanceof Uint8Array) this.draw(session, m)
        else this.handle(m)
      })
      .catch((e) => this.handle({ type: 'closed', message: String(e), clean: false }))
  }

  private draw(session: string, bytes: Uint8Array) {
    this.term.write(bytes, () => {
      if (session !== this.session) return
      this.undrawn += bytes.length
      // Reported in batches; the backend pauses well above this amount.
      if (this.undrawn >= 65536) {
        void api.ack(session, this.undrawn)
        this.undrawn = 0
      }
    })
    if (this !== visible()) this.button.classList.add('news')
  }

  private handle(e: SessionEvent) {
    switch (e.type) {
      case 'notice':
        this.say(e.text)
        break
      case 'connected':
        noteRecent(this.server)
        this.setState('connected')
        // The window may have been resized while signing in.
        void api.resize(this.session, this.term.cols, this.term.rows)
        break
      case 'prompt':
        this.ask(e.id, e.prompt)
        break
      case 'closed':
        this.clearCard()
        void api.disconnect(this.session)
        this.setState('closed')
        if (e.clean) void closeTab(this)
        else this.say(`\n${e.message}. Press Enter to reconnect.`)
    }
  }

  private input(data: Uint8Array) {
    if (this.state === 'connected') void api.send(this.session, data)
    else if (this.state === 'closed' && data.length === 1 && data[0] === 13) this.connect()
  }

  /** A line from Shoal itself. Control characters are dropped: banners come from the server. */
  private say(text: string) {
    const safe = text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '').replace(/\n/g, '\r\n')
    this.term.write(`\x1b[0m\x1b[90m${safe}\x1b[0m\r\n`)
  }

  private setState(s: State) {
    this.state = s
    this.button.dataset.state = s
    onChange()
  }

  copy() {
    const text = this.term.getSelection()
    if (text) writeText(text).catch(fail)
  }

  async paste() {
    // Rejects when the clipboard holds something other than text.
    const text = await readText().catch(() => '')
    if (text) this.term.paste(text)
    this.term.focus()
  }

  /** Types a command for the user. */
  type(text: string, enter: boolean) {
    this.term.paste(text)
    if (enter) this.input(utf8.encode('\r'))
    this.term.focus()
  }

  focus() {
    const field = this.card?.querySelector<HTMLElement>('input, button')
    if (field) field.focus()
    else this.term.focus()
  }

  get asking() {
    return this.card !== null
  }

  clearCard() {
    this.card?.remove()
    this.card = null
    this.button.classList.remove('asks')
  }

  /** Questions live inside their own tab, so several servers can ask at once. */
  private ask(id: number, p: Prompt) {
    this.clearCard()
    const { form, focus } = promptForm(p, (answer) => {
      this.clearCard()
      void api.answer(id, answer)
      if (this === visible()) this.term.focus()
    })
    this.card = el('div', { className: 'cover' }, form)
    this.pane.append(this.card)
    this.button.classList.toggle('asks', this !== visible())
    if (this === visible()) focus.focus()
  }

  toggleFind() {
    if (this.findBar) {
      this.findBar.remove()
      this.findBar = null
      this.find.clearDecorations()
      this.term.focus()
      return
    }
    const box = el('input', { type: 'search', placeholder: 'Find', ariaLabel: 'Find in terminal' })
    box.oninput = () => this.find.findPrevious(box.value, { incremental: true })
    box.onkeydown = (e) => {
      if (e.key === 'Escape') this.toggleFind()
      else if (e.key === 'Enter' && e.shiftKey) this.find.findNext(box.value)
      else if (e.key === 'Enter') this.find.findPrevious(box.value)
    }
    this.findBar = el('div', { className: 'find' }, box)
    this.pane.append(this.findBar)
    box.focus()
  }

  dispose() {
    void api.disconnect(this.session)
    this.session = ''
    this.button.remove()
    this.pane.remove()
    this.term.dispose()
  }
}

export function openTab(server: Server) {
  const used = tabs.filter((t) => sameServer(t.server, server)).map((t) => t.number)
  let n = 1
  while (used.includes(n)) n++
  const tab = new Tab(server, n)
  tab.title.textContent = n > 1 ? `${server.name} (${n})` : server.name
  tab.button.title = `${tab.title.textContent}\n${address(server)}`
  tabs.push(tab)
  tab.mount()
  activate(tab)
  tab.connect()
}

/** `show` brings the terminals to the front if another view covers them. */
function activate(tab: Tab | null, show = true) {
  active = tab
  if (show) view = 'terminals'
  const front = visible()
  for (const t of tabs) {
    const on = t === front
    t.button.classList.toggle('on', on)
    t.button.ariaSelected = String(on)
    t.pane.classList.toggle('on', on)
    t.button.classList.toggle('asks', !on && t.asking)
  }
  if (front) {
    front.button.classList.remove('news')
    front.button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    front.refit()
    // After the pointer event that caused this, which would steal the focus.
    setTimeout(() => front === visible() && front.focus())
  }
  onChange()
}

/** The tab on screen, if a tab is what is on screen. */
const visible = () => (view === 'terminals' ? active : null)

/** The tab that typed input would reach right now. */
export const ready = () => {
  const tab = visible()
  return tab?.state === 'connected' && !tab.asking ? tab : null
}

export const currentView = (): View => (view === 'terminals' && !tabs.length ? 'welcome' : view)

export function showView(v: View) {
  view = v
  activate(active, false)
}

async function closeTab(tab: Tab) {
  const i = tabs.indexOf(tab)
  if (i < 0) return
  tabs.splice(i, 1)
  tab.dispose()
  if (active === tab) activate(tabs[i] ?? tabs[i - 1] ?? null, false)
  else onChange()
}

async function closeOthers(keep: Tab) {
  const others = tabs.filter((t) => t !== keep)
  const live = others.filter((t) => t.state === 'connected').length
  if (live && !(await confirmDialog('Close other tabs?', sessionsEnd(live), 'Close tabs'))) return
  for (const t of others) void closeTab(t)
  activate(keep)
}

export const sessionsEnd = (n: number) =>
  n === 1 ? 'One open session will end.' : `${n} open sessions will end.`

export const liveCount = () => tabs.filter((t) => t.state === 'connected').length
export const tabCount = (serverId: string) => tabs.filter((t) => t.server.id === serverId).length
export const hasTabs = () => tabs.length > 0
export const setOnChange = (f: () => void) => (onChange = f)
export const focusActive = () => visible()?.focus()

/** Open tabs keep the details they reconnect with up to date. */
export function refreshServers(servers: Server[]) {
  for (const t of tabs) {
    const s = servers.find((s) => s.id === t.server.id)
    if (!s) continue
    t.server = s
    t.title.textContent = t.number > 1 ? `${s.name} (${t.number})` : s.name
    t.button.title = `${t.title.textContent}\n${address(s)}`
  }
}

const setFont = (size: number) => setTermFont({ ...font, size })

function step(by: number) {
  if (active && tabs.length) activate(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length])
}

/**
 * Cmd on macOS. Ctrl+Shift elsewhere, because plain Ctrl+letter belongs to the
 * remote shell.
 */
function shortcut(e: KeyboardEvent): (() => void) | null {
  if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') return () => step(e.shiftKey ? -1 : 1)
  const primary = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (!primary || e.altKey) return null
  if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
    const t = tabs[Number(e.code[5]) - 1]
    return () => t && activate(t)
  }
  if (e.key === '=' || e.key === '+') return () => setFont(font.size + 1)
  if (e.key === '-' && !e.shiftKey) return () => setFont(font.size - 1)
  if (e.code === 'Digit0' && !e.shiftKey) return () => setFont(DEFAULT_FONT.size)
  if (isMac === e.shiftKey) return null
  switch (e.code) {
    case 'KeyT':
      return () => active && openTab(active.server)
    case 'KeyW':
      return () => {
        const tab = visible()
        if (tab) void closeTab(tab)
        else showView('terminals')
      }
    case 'KeyF':
      return () => visible()?.toggleFind()
    case 'KeyN':
      return () => byId('new').click()
    case 'KeyE':
      return () => byId('broadcast-toggle').click()
    case 'KeyS':
      return () => byId('snippets-toggle').click()
    case 'KeyB':
      return () => byId('toggle').click()
    case 'KeyO':
      return () => {
        document.body.classList.remove('no-side')
        byId<HTMLInputElement>('search').select()
      }
    // macOS copies and pastes through its Edit menu.
    case 'KeyC':
      return isMac ? null : () => visible()?.copy()
    case 'KeyV':
      return isMac ? null : () => void visible()?.paste()
  }
  return null
}

const isShortcut = (e: KeyboardEvent) => shortcut(e) !== null

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return
  const run = shortcut(e)
  if (!run) return
  e.preventDefault()
  run()
})
