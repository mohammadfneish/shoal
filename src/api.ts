import { Channel, invoke } from '@tauri-apps/api/core'

export interface Server {
  id: string
  name: string
  host: string
  port: number
  user: string
  keyPath: string
  group: string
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
  listServers: () => invoke<{ servers: Server[]; missingKeys: number }>('list_servers'),
  saveServer: (server: Server) => invoke<void>('save_server', { server }),
  deleteServer: (id: string) => invoke<void>('delete_server', { id }),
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
