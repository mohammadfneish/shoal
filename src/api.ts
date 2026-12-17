import { Channel, invoke } from '@tauri-apps/api/core'

export interface Server {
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

export interface Answer {
  values: string[]
  remember: boolean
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

  connect(
    session: string,
    serverId: string,
    cols: number,
    rows: number,
    onMessage: (m: SessionEvent | Uint8Array) => void,
  ) {
    const events = new Channel<SessionEvent | ArrayBuffer | number[]>()
    events.onmessage = (m) => {
      if (m instanceof ArrayBuffer) onMessage(new Uint8Array(m))
      else if (Array.isArray(m)) onMessage(Uint8Array.from(m))
      else onMessage(m)
    }
    return invoke<void>('connect', { session, serverId, cols, rows, events })
  },
  send: (session: string, data: Uint8Array) =>
    invoke<void>('send_input', { session, data: Array.from(data) }),
  resize: (session: string, cols: number, rows: number) =>
    invoke<void>('resize', { session, cols, rows }),
  ack: (session: string, bytes: number) => invoke<void>('ack', { session, bytes }),
  disconnect: (session: string) => invoke<void>('disconnect', { session }),
  answer: (id: number, answer: Answer | null) => invoke<void>('answer_prompt', { id, answer }),
}
