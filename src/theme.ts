// Dark or light, switched with the button in the tab bar and remembered. Imported first by
// main.ts, so that the page never shows the other theme while it loads.

import { getCurrentWindow } from '@tauri-apps/api/window'

export type Theme = 'dark' | 'light'

let current: Theme = localStorage.getItem('theme') === 'light' ? 'light' : 'dark'
const listeners: ((t: Theme) => void)[] = []

export const theme = () => current

/** Called now and whenever the theme changes. */
export function onTheme(f: (t: Theme) => void) {
  listeners.push(f)
  f(current)
}

function apply() {
  document.documentElement.classList.toggle('light', current === 'light')
  // The title bar follows too. A refusal is harmless: only its colour stays.
  void getCurrentWindow().setTheme(current).catch(() => {})
  for (const f of listeners) f(current)
}

export function toggleTheme() {
  current = current === 'light' ? 'dark' : 'light'
  localStorage.setItem('theme', current)
  apply()
}

apply()
