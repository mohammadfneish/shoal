// The Text dialog: font, size and weight of the terminals and the server list. Changes show
// while it is open; Save keeps them, Cancel or Esc puts back what was there.

import * as tabs from './tabs'
import { DEFAULT_FONT, familyCss, SIZES, type TermFont } from './tabs'
import { dialog, el } from './ui'

/** Monospace fonts worth offering. Only those installed here are listed. */
const CANDIDATES = [
  'Cascadia Mono', 'Cascadia Code', 'Consolas', 'Lucida Console', 'Courier New',
  'SF Mono', 'Menlo', 'Monaco', 'Andale Mono',
  'DejaVu Sans Mono', 'Ubuntu Mono', 'Liberation Mono', 'Noto Sans Mono', 'Droid Sans Mono',
  'JetBrains Mono', 'Fira Code', 'Fira Mono', 'Source Code Pro', 'Hack', 'IBM Plex Mono',
  'Roboto Mono', 'Inconsolata', 'Iosevka', 'Victor Mono', 'Anonymous Pro', 'Hasklig',
  'MesloLGS NF', 'Meslo LG S', 'CaskaydiaCove Nerd Font', 'FiraCode Nerd Font', 'JetBrainsMono Nerd Font',
]

const WEIGHTS: [number, string][] = [
  [300, 'Light'],
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'Semibold'],
  [700, 'Bold'],
]

/** A font is installed if text drawn in it differs from the fallback fonts. */
function installed(name: string) {
  const ctx = document.createElement('canvas').getContext('2d')!
  const sample = 'mmmmmmmmmmlli10OO@#WWw'
  return ['monospace', 'serif', 'sans-serif'].some((fallback) => {
    ctx.font = `40px ${fallback}`
    const plain = ctx.measureText(sample).width
    ctx.font = `40px "${name}", ${fallback}`
    return ctx.measureText(sample).width !== plain
  })
}

let available: string[] | null = null
const fonts = () => (available ??= CANDIDATES.filter(installed))

const OTHER = '\u0000other'

export function open() {
  const before = tabs.termFont()
  let f: TermFont = { ...before }

  const family = el('select')
  family.append(el('option', { value: '' }, 'Usual for this system'))
  for (const name of fonts()) family.append(el('option', { value: name }, name))
  family.append(el('option', { value: OTHER }, 'Other…'))
  const other = el('input', { type: 'text', placeholder: 'Font name, as installed', spellcheck: false, autocomplete: 'off' })
  const known = f.family === '' || fonts().includes(f.family)
  family.value = known ? f.family : OTHER
  other.value = known ? '' : f.family
  other.hidden = known

  const size = el('input', { type: 'number', min: String(SIZES.min), max: String(SIZES.max), step: '1', value: String(f.size) })
  const smaller = el('button', { type: 'button', className: 'icon', title: 'Smaller', ariaLabel: 'Smaller' }, '−')
  const larger = el('button', { type: 'button', className: 'icon', title: 'Larger', ariaLabel: 'Larger' }, '+')

  const weight = el('select')
  for (const [w, name] of WEIGHTS) weight.append(el('option', { value: String(w) }, name))
  weight.value = String(f.weight)

  const preview = el('pre', { className: 'font-preview' })
  preview.append(
    el('b', { className: 'prompt' }, 'deploy@web-01'), ':', el('b', { className: 'path' }, '~'), '$ ls -l\n',
    'drwxr-xr-x 3 www-data 4096 ', el('b', { className: 'path' }, 'html'), '\n',
    '-rw-r--r-- 1 deploy    612 notes.txt\n',
    el('b', {}, 'Bold text'), '  0O 1lI {}[] => !=',
  )

  const reset = el('button', { type: 'button' }, 'Reset')
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const form = el(
    'form',
    { className: 'text-settings' },
    el('label', {}, 'Font', family, other),
    el('div', { className: 'pair' },
      el('label', {}, 'Size', el('div', { className: 'pair stepper' }, smaller, size, larger)),
      el('label', {}, 'Weight', weight),
    ),
    preview,
    el('div', { className: 'actions' }, reset, el('span', { className: 'grow' }), cancel, el('button', { type: 'submit', className: 'primary' }, 'Save')),
  )
  const d = dialog('Text', form)
  // No dimming: the terminals and the server list behind show the change too.
  d.classList.add('see-through')

  // Show the choice in the preview and in every open terminal.
  const show = () => {
    preview.style.fontFamily = familyCss(f.family)
    preview.style.fontSize = `${f.size}px`
    preview.style.fontWeight = String(f.weight)
    preview.style.setProperty('--bold', String(Math.min(900, f.weight + 300)))
    tabs.setTermFont(f, false)
  }
  const read = () => {
    const n = Number(size.value)
    f = {
      family: family.value === OTHER ? other.value.trim() : family.value,
      size: Number.isFinite(n) && n > 0 ? Math.min(SIZES.max, Math.max(SIZES.min, Math.round(n))) : f.size,
      weight: Number(weight.value),
    }
    show()
  }
  family.onchange = () => {
    other.hidden = family.value !== OTHER
    if (!other.hidden) other.focus()
    read()
  }
  other.oninput = read
  weight.onchange = read
  size.oninput = read
  size.onblur = () => {
    size.value = String(f.size)
  }
  const step = (by: number) => {
    size.value = String(Math.min(SIZES.max, Math.max(SIZES.min, f.size + by)))
    read()
  }
  smaller.onclick = () => step(-1)
  larger.onclick = () => step(1)
  reset.onclick = () => {
    family.value = DEFAULT_FONT.family
    other.hidden = true
    other.value = ''
    size.value = String(DEFAULT_FONT.size)
    weight.value = String(DEFAULT_FONT.weight)
    read()
  }

  let saved = false
  form.onsubmit = (e) => {
    e.preventDefault()
    read()
    tabs.setTermFont(f, true)
    saved = true
    d.close()
  }
  cancel.onclick = () => d.close()
  d.addEventListener('close', () => {
    if (!saved) tabs.setTermFont(before, false)
  })
  show()
  family.focus()
}
