import { el, fail } from './ui'

const EMOJI = '📁 🏠 👤 🏢 🏬 🌍 ☁️ 🖥️ 🗄️ 🧪 🛠️ 🚧 🚀 🔒 🔑 ⭐ ❤️ 🔥 ⚡ 📦 🛒 💳 📊 📱 🌐 📧 🤖 🎮 🎬 🦷 🟢 🔴'.split(' ')

const COUNTRIES =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET EU FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' ',
  )

/** "LB" becomes the two regional-indicator letters that draw as Lebanon's flag. */
const flag = (code: string) => String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))

export function iconEl(icon: string): HTMLElement {
  if (icon.startsWith('data:image/')) return el('img', { className: 'cat-icon', src: icon, alt: '' })
  const span = el('span', { className: icon ? 'cat-icon' : 'cat-icon folder' }, icon)
  span.ariaHidden = 'true'
  return span
}

/** Shrinks any picture to a small PNG, so it can live inside the settings file. */
async function shrink(file: File): Promise<string> {
  const img = new Image()
  img.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  await img.decode()
  const size = 64
  const canvas = el('canvas', { width: size, height: size })
  // An SVG without a size reports 0.
  const [w, h] = [img.naturalWidth || size, img.naturalHeight || size]
  const scale = Math.min(size / w, size / h)
  const g = canvas.getContext('2d')!
  g.imageSmoothingQuality = 'high'
  g.drawImage(img, (size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale)
  return canvas.toDataURL('image/png')
}

/** Emoji, country flag or picture. `value()` is what to store. */
export function iconPicker(initial: string) {
  let value = initial
  const preview = el('span', { className: 'icon-preview' })
  const grid = el('div', { className: 'icon-grid' })
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  const flags = el('select', { ariaLabel: 'Country flag' }, el('option', { value: '' }, 'Country flag…'))
  for (const [name, f] of COUNTRIES.map((c) => [names.of(c) ?? c, flag(c)]).sort((a, b) => a[0].localeCompare(b[0])))
    flags.append(el('option', { value: f }, name))

  const set = (v: string) => {
    value = v
    preview.replaceChildren(iconEl(v))
    for (const b of grid.querySelectorAll('button')) b.ariaPressed = String(b.dataset.icon === v)
    flags.value = [...flags.options].some((o) => o.value === v) ? v : ''
  }
  for (const e of ['', ...EMOJI]) {
    const b = el('button', { type: 'button', ariaLabel: e || 'Plain folder', title: e ? '' : 'Plain folder' }, iconEl(e))
    b.dataset.icon = e
    b.onclick = () => set(e)
    grid.append(b)
  }
  flags.onchange = () => set(flags.value)
  const picture = el('button', { type: 'button' }, 'Picture…')
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true })
  picture.onclick = () => file.click()
  file.onchange = async () => {
    const chosen = file.files?.[0]
    file.value = ''
    if (!chosen) return
    try {
      set(await shrink(chosen))
    } catch {
      fail('That file could not be read as a picture')
    }
  }
  set(initial)
  const node = el(
    'div',
    { className: 'icon-picker' },
    grid,
    el('div', { className: 'pair' }, preview, flags, picture, file),
  )
  return { node, value: () => value }
}
