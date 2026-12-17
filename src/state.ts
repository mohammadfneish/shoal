import { api, type Category, type Server } from './api'

/** Must match DEFAULT in store.rs. */
export const DEFAULT = 'default'
export const ROOT = ''

export const state = { categories: [] as Category[], servers: [] as Server[], missingKeys: 0 }

const listeners: (() => void)[] = []
export const onReload = (f: () => void) => listeners.push(f)

export async function reload() {
  Object.assign(state, await api.library())
  for (const f of listeners) f()
}

export const category = (id: string) => state.categories.find((c) => c.id === id)
export const childrenOf = (parent: string) => state.categories.filter((c) => c.parent === parent)
export const serversIn = (id: string) => state.servers.filter((s) => s.category === id)

/** Whether `id` is `ancestor` or sits somewhere below it. */
export function isWithin(id: string, ancestor: string): boolean {
  for (let at = category(id); at; at = category(at.parent)) if (at.id === ancestor) return true
  return false
}

/** Every category in display order with its depth, leaving out `skip` and all below it. */
export function flatten(skip = '', parent = ROOT, depth = 0): { c: Category; depth: number }[] {
  return childrenOf(parent)
    .filter((c) => c.id !== skip)
    .flatMap((c) => [{ c, depth }, ...flatten(skip, c.id, depth + 1)])
}

export const pathOf = (id: string): string => {
  const c = category(id)
  if (!c) return ''
  return c.parent ? `${pathOf(c.parent)} / ${c.name}` : c.name
}

/** `user@host:port`, leaving out the usual port. */
export const address = (s: Server) =>
  `${s.user ? `${s.user}@` : ''}${s.host.includes(':') ? `[${s.host}]` : s.host}${s.port === 22 ? '' : `:${s.port}`}`

export const sameServer = (a: Server, b: Server) => a.id === b.id && (a.id !== '' || address(a) === address(b))

/** Servers with every word in their name, address or category path. Null when there are no words. */
export function findServers(text: string): Set<string> | null {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return null
  const hit = (s: Server) => {
    const hay = `${s.name} ${s.user}@${s.host} ${pathOf(s.category)}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  }
  return new Set(state.servers.filter(hit).map((s) => s.id))
}

export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true })
