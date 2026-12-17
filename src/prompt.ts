// The form for a question from a connection: a passphrase, a password, a new host key.

import type { Answer, Prompt } from './api'
import { el, isMac } from './ui'

/** Calls `done` once, with null for "cancel". `focus` is what should get the keyboard. */
export function promptForm(p: Prompt, done: (answer: Answer | null) => void) {
  const inputs = p.fields.map((f) =>
    el('input', {
      type: f.secret ? 'password' : 'text',
      ariaLabel: f.label,
      autocomplete: 'off',
      spellcheck: false,
    }),
  )
  const remember = el('input', { type: 'checkbox' })
  const ok = el('button', { type: 'submit', className: p.danger ? 'danger' : 'primary' }, p.action)
  const cancel = el('button', { type: 'button' }, 'Cancel')
  const form = el(
    'form',
    { className: p.danger ? 'card warn' : 'card' },
    el('h2', {}, p.title),
    el('p', {}, p.message),
    p.detail && el('pre', {}, p.detail),
    ...p.fields.map((f, i) => el('label', {}, f.label, inputs[i])),
    p.canRemember &&
      el(
        'label',
        { className: 'check', title: 'Otherwise it is kept only until you quit Shoal' },
        remember,
        isMac ? 'Save in Keychain' : 'Save in Windows Credential Manager',
      ),
    el('div', { className: 'actions' }, cancel, ok),
  )
  form.onsubmit = (e) => {
    e.preventDefault()
    done({ values: inputs.map((i) => i.value), remember: remember.checked })
  }
  cancel.onclick = () => done(null)
  form.onkeydown = (e) => {
    if (e.key === 'Escape') done(null)
  }
  // With nothing to type, the safe choice gets the focus.
  return { form, focus: inputs[0] ?? cancel }
}
