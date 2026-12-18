#!/usr/bin/env node
// Builds the Microsoft Store package (MSIX) of Shoal, for upload in Partner Center:
//
//   node scripts/dist-store.mjs [--no-build] [--test]
//
// It builds the release shoal.exe (unless --no-build), lays it out with an AppxManifest.xml and
// the tile images, and packs src-tauri/target/store/Shoal_<version>_x64.msix with makeappx.
// Partner Center signs the package; it is not signed here.
//
// The package identity comes from .env.store in the repo root (git-ignored), copied from
// Partner Center > the app > Product management > Product identity:
//   SHOAL_APPX_IDENTITY_NAME            Package/Identity/Name, e.g. 12345YourName.Shoal
//   SHOAL_APPX_PUBLISHER                Package/Identity/Publisher, CN=<GUID>
//   SHOAL_APPX_PUBLISHER_DISPLAY_NAME   Package/Properties/PublisherDisplayName
//   SHOAL_APPX_DISPLAY_NAME             optional: the reserved app name (default Shoal)
//
// --test   uses a made-up identity, for a local try-out with developer mode on:
//          Add-AppxPackage -Register src-tauri\target\store\layout\AppxManifest.xml
// Needs the Windows 10/11 SDK (makeappx.exe) and ImageMagick (magick) for the tile images.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'src-tauri', 'target', 'store')
const LAYOUT = path.join(OUT, 'layout')
const ICON = path.join(ROOT, 'src-tauri', 'icons', 'icon.svg')

function fail(message) {
  console.error(`error: ${message}`)
  process.exit(1)
}

const args = process.argv.slice(2)
for (const a of args) if (!['--no-build', '--test'].includes(a)) fail(`unknown option ${a}`)
const test = args.includes('--test')
if (process.platform !== 'win32') fail('the Store package is built on Windows')

// ---- version: the Store wants four numbers and the last one 0
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')).version
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`the Store needs a plain x.y.z version, not ${version}`)
const appxVersion = `${version}.0`

// ---- identity
function readEnvFile(file) {
  const values = {}
  if (!fs.existsSync(file)) return values
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) values[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return values
}
const env = test
  ? {
      SHOAL_APPX_IDENTITY_NAME: 'ShoalLocalTest',
      SHOAL_APPX_PUBLISHER: 'CN=Shoal Local Test',
      SHOAL_APPX_PUBLISHER_DISPLAY_NAME: 'Shoal Local Test',
      SHOAL_APPX_DISPLAY_NAME: 'Shoal (local test)',
    }
  : readEnvFile(path.join(ROOT, '.env.store'))
for (const key of ['SHOAL_APPX_IDENTITY_NAME', 'SHOAL_APPX_PUBLISHER', 'SHOAL_APPX_PUBLISHER_DISPLAY_NAME']) {
  if (!env[key]) {
    fail(`.env.store lacks ${key}. Copy it from Partner Center > Shoal > Product management > Product identity (see docs/store.md).`)
  }
}
if (!/^CN=/.test(env.SHOAL_APPX_PUBLISHER)) fail('SHOAL_APPX_PUBLISHER must start with CN=')
const displayName = env.SHOAL_APPX_DISPLAY_NAME || 'Shoal'

// ---- tools
function sdkTool(name) {
  const kits = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin')
  const versions = fs.existsSync(kits) ? fs.readdirSync(kits).filter((d) => /^10\./.test(d)) : []
  versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse()
  for (const v of versions) {
    const file = path.join(kits, v, 'x64', name)
    if (fs.existsSync(file)) return file
  }
  fail(`${name} not found. Install the Windows SDK (winget install Microsoft.WindowsSDK.10.0.26100).`)
}
const makeappx = sdkTool('makeappx.exe')
if (spawnSync('magick', ['-version'], { stdio: 'ignore' }).status !== 0) {
  fail('ImageMagick (magick) is needed for the tile images: winget install ImageMagick.ImageMagick')
}

// ---- the app
if (!args.includes('--no-build')) {
  console.log('Building shoal.exe (release)…')
  const res = spawnSync('npx', ['tauri', 'build', '--no-bundle'], { cwd: ROOT, stdio: 'inherit', shell: true })
  if (res.status !== 0) fail('the build failed')
}
const exe = path.join(ROOT, 'src-tauri', 'target', 'release', 'shoal.exe')
if (!fs.existsSync(exe)) fail(`${exe} not found; run without --no-build`)

fs.rmSync(LAYOUT, { recursive: true, force: true })
fs.mkdirSync(path.join(LAYOUT, 'Assets'), { recursive: true })
fs.copyFileSync(exe, path.join(LAYOUT, 'shoal.exe'))

// ---- tile images: the plain icon on a transparent background, and scaled variants so
// Windows does not blur them. Square44x44's targetsize images are the taskbar and Start icons.
console.log('Drawing the tile images…')
function draw(file, w, h, iconSize = Math.round(Math.min(w, h) * 0.66)) {
  execFileSync('magick', [
    '-background', 'none', '-density', '600', ICON, '-resize', `${iconSize}x${iconSize}`,
    '-gravity', 'center', '-extent', `${w}x${h}`, path.join(LAYOUT, 'Assets', file),
  ])
}
const scales = [100, 125, 150, 200, 400]
const tiles = { Square150x150Logo: [150, 150], Square71x71Logo: [71, 71], Square310x310Logo: [310, 310], Wide310x150Logo: [310, 150], StoreLogo: [50, 50] }
for (const [name, [w, h]] of Object.entries(tiles)) {
  for (const s of scales) draw(`${name}.scale-${s}.png`, Math.round((w * s) / 100), Math.round((h * s) / 100))
}
for (const s of scales) draw(`Square44x44Logo.scale-${s}.png`, Math.round(0.44 * s), Math.round(0.44 * s), Math.round(0.44 * s * 0.84))
for (const size of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]) {
  draw(`Square44x44Logo.targetsize-${size}.png`, size, size, size)
  fs.copyFileSync(
    path.join(LAYOUT, 'Assets', `Square44x44Logo.targetsize-${size}.png`),
    path.join(LAYOUT, 'Assets', `Square44x44Logo.targetsize-${size}_altform-unplated.png`),
  )
  fs.copyFileSync(
    path.join(LAYOUT, 'Assets', `Square44x44Logo.targetsize-${size}.png`),
    path.join(LAYOUT, 'Assets', `Square44x44Logo.targetsize-${size}_altform-lightunplated.png`),
  )
}

// ---- manifest
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const description = 'A light SSH client with tabs, snippets and broadcast.'
const manifest = `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="${xml(env.SHOAL_APPX_IDENTITY_NAME)}" Publisher="${xml(env.SHOAL_APPX_PUBLISHER)}" Version="${appxVersion}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${xml(displayName)}</DisplayName>
    <PublisherDisplayName>${xml(env.SHOAL_APPX_PUBLISHER_DISPLAY_NAME)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
    <Description>${xml(description)}</Description>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="Shoal" Executable="shoal.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${xml(displayName)}" Description="${xml(description)}" BackgroundColor="transparent"
        Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\\Wide310x150Logo.png" Square71x71Logo="Assets\\Square71x71Logo.png" Square310x310Logo="Assets\\Square310x310Logo.png" ShortName="Shoal">
          <uap:ShowNameOnTiles>
            <uap:ShowOn Tile="square150x150Logo" />
            <uap:ShowOn Tile="wide310x150Logo" />
            <uap:ShowOn Tile="square310x310Logo" />
          </uap:ShowNameOnTiles>
        </uap:DefaultTile>
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
`
fs.writeFileSync(path.join(LAYOUT, 'AppxManifest.xml'), manifest)

// ---- resources index (picks the right image scale) and the package
const makepri = sdkTool('makepri.exe')
const priConfig = path.join(OUT, 'priconfig.xml')
execFileSync(makepri, ['createconfig', '/cf', priConfig, '/dq', 'en-US', '/pv', '10.0.0', '/o'], { stdio: 'ignore' })
execFileSync(makepri, ['new', '/pr', LAYOUT, '/cf', priConfig, '/mn', path.join(LAYOUT, 'AppxManifest.xml'), '/of', path.join(LAYOUT, 'resources.pri'), '/o'], { stdio: 'ignore' })

const msix = path.join(OUT, `Shoal_${version}_x64${test ? '_test' : ''}.msix`)
console.log('Packing…')
const res = spawnSync(makeappx, ['pack', '/d', LAYOUT, '/p', msix, '/o'], { encoding: 'utf8' })
if (res.status !== 0) fail(`makeappx failed:\n${res.stdout}${res.stderr}`)

console.log(`\n${path.relative(ROOT, msix)}  ${(fs.statSync(msix).size / 1024 / 1024).toFixed(1)} MB  version ${appxVersion}`)
if (test) {
  console.log('Try it (developer mode): Add-AppxPackage -Register src-tauri\\target\\store\\layout\\AppxManifest.xml')
  console.log('Remove it:               Get-AppxPackage ShoalLocalTest | Remove-AppxPackage')
} else {
  console.log('Upload it in Partner Center > Shoal > the submission > Packages. Microsoft signs it.')
}
