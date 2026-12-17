// The servers connected to last, for the welcome screen.

import type { Server } from './api'
import { sameServer, state } from './state'

const MOST = 6

const load = (): Server[] => JSON.parse(localStorage.getItem('recent') ?? '[]')

export function noteRecent(s: Server) {
  const rest = load().filter((r) => !sameServer(r, s))
  localStorage.setItem('recent', JSON.stringify([s, ...rest].slice(0, MOST)))
}

/** Saved servers with their current details, leaving out those deleted since. */
export const recent = (): Server[] =>
  load().flatMap((r) => (r.id ? (state.servers.find((s) => s.id === r.id) ?? []) : r))
