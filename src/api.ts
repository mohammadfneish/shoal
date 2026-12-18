import { Channel, invoke } from '@tauri-apps/api/core'

export interface Server {
  /** Empty for one that was typed into the quick connect box and is not saved. */
  id: string
  name: string
  host: string
  port: number
  user: string
  keyPath: string
  category: string
}

export interface Category {
  id: string
  name: string
  /** An emoji, a picture as a data: URL, or empty for the plain folder. */
  icon: string
  /** Empty for a top-level category. */
  parent: string
}

export interface Snippet {
  id: string
  name: string
  command: string
}

export interface Prompt {
  title: string
  message: string
  detail: string
  fields: { label: string; secret: boolean }[]
  canRemember: boolean
  danger: boolean
  action: string
}

export type SessionEvent =
  | { type: 'notice'; text: string }
  | { type: 'connected' }
  | { type: 'prompt'; id: number; prompt: Prompt }
  | { type: 'closed'; message: string; clean: boolean }

export interface UpdateInfo {
  version: string
  /** `store`: the Microsoft Store or the App Store updates it. `dev`: a debug build. */
  channel: 'direct' | 'store' | 'dev'
  /** Windows replaces Shoal and restarts it; macOS only opens the download. */
  installsInPlace: boolean
}

export interface Update {
  version: string
  notes: string
  asset: { file: string; url: string; sha256: string; size: number }
}

export interface Answer {
  values: string[]
  remember: boolean
}

/** Output arrives as bytes, everything else as an event, in order. */
type OnMessage = (m: SessionEvent | Uint8Array) => void

function channel(onMessage: OnMessage) {
  const events = new Channel<SessionEvent | ArrayBuffer | number[]>()
  events.onmessage = (m) => {
    if (m instanceof ArrayBuffer) onMessage(new Uint8Array(m))
    else if (Array.isArray(m)) onMessage(Uint8Array.from(m))
    else onMessage(m)
  }
  return events
}

export const api = {
  library: () => invoke<{ categories: Category[]; servers: Server[]; missingKeys: number }>('library'),
  saveServer: (server: Server) => invoke<void>('save_server', { server }),
  deleteServers: (ids: string[]) => invoke<void>('delete_servers', { ids }),
  /** Places the items just before `before`, or at the end when it is null. */
  moveServers: (ids: string[], category: string, before: string | null) =>
    invoke<void>('move_servers', { ids, category, before }),
  saveCategory: (category: Category) => invoke<string>('save_category', { category }),
  deleteCategory: (id: string) => invoke<void>('delete_category', { id }),
  moveCategory: (id: string, parent: string, before: string | null) =>
    invoke<void>('move_category', { id, parent, before }),
  arrange: (ids: string[]) => invoke<void>('arrange', { ids }),
  forgetSecrets: (server: Server) => invoke<void>('forget_secrets', { server }),
  countPutty: () => invoke<number>('count_putty_sessions'),
  importPutty: (path: string | null) =>
    invoke<{ added: number; skipped: number }>('import_putty', { path }),
  relinkKeys: (folder: string) => invoke<number>('relink_keys', { folder }),

  /** Null until the list was first changed. */
  snippets: () => invoke<Snippet[] | null>('snippets'),
  saveSnippets: (all: Snippet[]) => invoke<void>('save_snippets', { all }),

  connect: (session: string, server: Server, cols: number, rows: number, onMessage: OnMessage) =>
    invoke<void>('connect', { session, server, cols, rows, events: channel(onMessage) }),
  /** Runs in the background. `closed` is clean when the exit code was 0. */
  runScript: (session: string, server: Server, script: string, onMessage: OnMessage) =>
    invoke<void>('run_script', { session, server, script, events: channel(onMessage) }),
  stopScript: (session: string) => invoke<void>('stop_script', { session }),
  send: (session: string, data: Uint8Array) =>
    invoke<void>('send_input', { session, data: Array.from(data) }),
  resize: (session: string, cols: number, rows: number) =>
    invoke<void>('resize', { session, cols, rows }),
  ack: (session: string, bytes: number) => invoke<void>('ack', { session, bytes }),
  disconnect: (session: string) => invoke<void>('disconnect', { session }),
  answer: (id: number, answer: Answer | null) => invoke<void>('answer_prompt', { id, answer }),

  updateInfo: () => invoke<UpdateInfo>('update_info'),
  /** Null when Shoal is up to date. */
  checkUpdate: () => invoke<Update | null>('check_update'),
  /** Installs what the last check found. On Windows Shoal quits when the installer starts. */
  installUpdate: (onProgress: (got: number, total: number) => void) => {
    const progress = new Channel<[number, number]>()
    progress.onmessage = ([got, total]) => onProgress(got, total)
    return invoke<void>('install_update', { progress })
  },
}
