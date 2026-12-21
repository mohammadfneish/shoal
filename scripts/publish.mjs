#!/usr/bin/env node
// Publishes the Shoal installer of one OS to the DigitalOcean Space that the app's update check
// reads, the same way Remote Connection is published:
//
//   node scripts/publish.mjs <windows|mac|linux> [options] [FILE...]
//
// Without FILEs it takes this version's installer from src-tauri/target. The FIRST file is the
// manifest's main download; all files are listed under `assets`. Writes and uploads
// <prefix>/<os>/latest.json. Options:
//   --notes TEXT   release notes for latest.json
//   --env FILE     KEY=VALUE file with AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
//                  AWS_DEFAULT_REGION, AWS_BUCKET, AWS_ENDPOINT
//                  (default: $SHOAL_PUBLISH_ENV, else .env.publish in the repo root)
//   --force        replace a version that is already published
//   --dry-run      print what would be uploaded, upload nothing
//
// Optional in the env file: SHOAL_PUBLISH_PREFIX (default installation/shoal) and
// SHOAL_PUBLISH_CDN (default https://<bucket>.<region>.cdn.digitaloceanspaces.com). The app
// reads the same place: change src-tauri/src/update.rs too if you move it.
// Needs the AWS CLI v2. Secrets only go to the aws process environment and are never printed.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TARGET = path.join(ROOT, 'src-tauri', 'target')
const OUT = path.join(TARGET, 'publish')
const OS_LIST = ['windows', 'mac', 'linux']

function usage(message) {
  if (message) console.error(`error: ${message}\n`)
  const text = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1)
  const header = text.slice(0, text.findIndex((l) => !l.startsWith('//')))
  console.error(header.map((l) => l.replace(/^\/\/ ?/, '')).join('\n'))
  process.exit(2)
}

// ---- arguments
const argv = process.argv.slice(2)
const os = argv.shift()
if (!OS_LIST.includes(os)) usage('first argument must be windows, mac or linux')

const opts = { notes: '', env: process.env.SHOAL_PUBLISH_ENV || path.join(ROOT, '.env.publish'), force: false, dryRun: false }
const files = []
while (argv.length) {
  const a = argv.shift()
  if (a === '--notes') opts.notes = argv.shift() ?? usage('--notes needs a value')
  else if (a === '--env') opts.env = argv.shift() ?? usage('--env needs a value')
  else if (a === '--force') opts.force = true
  else if (a === '--dry-run') opts.dryRun = true
  else if (a === '--help' || a === '-h') usage()
  else if (a.startsWith('--')) usage(`unknown option ${a}`)
  else files.push(path.resolve(a))
}

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')).version
if (/dev|^0\.0\.0/.test(version)) usage(`refusing to publish a dev version (${version})`)

// ---- installers
if (!files.length) {
  const expected = {
    windows: [path.join(TARGET, 'release', 'bundle', 'nsis', `Shoal_${version}_x64-setup.exe`)],
    mac: [path.join(TARGET, 'universal-apple-darwin', 'release', 'bundle', 'dmg', `Shoal_${version}_universal.dmg`)],
    // The AppImage first: it is the main download, and the one Shoal can update in place.
    linux: [
      path.join(TARGET, 'release', 'bundle', 'appimage', `Shoal_${version}_amd64.AppImage`),
      path.join(TARGET, 'release', 'bundle', 'deb', `Shoal_${version}_amd64.deb`),
      path.join(TARGET, 'release', 'bundle', 'rpm', `Shoal-${version}-1.x86_64.rpm`),
    ],
  }[os]
  files.push(...expected.filter((f) => fs.existsSync(f)))
  if (!files.length) {
    const hint = {
      windows: ' Run npm run tauri build first.',
      mac: ' Download the shoal-macOS artifact of the build workflow and pass the .dmg as FILE.',
      linux: ' Download the shoal-Linux artifact of the build workflow and pass its files, the AppImage first.',
    }[os]
    usage(`no ${os} installer for ${version} (expected ${expected.map((f) => path.relative(ROOT, f)).join(', ')}).${hint}`)
  }
}
for (const f of files) if (!fs.existsSync(f)) usage(`missing file: ${f}`)
for (const f of files) {
  const name = path.basename(f)
  if (!name.includes(`_${version}_`) && !name.includes(`-${version}-`)) usage(`${name} is not version ${version} (from tauri.conf.json)`)
}

// ---- credentials (never printed)
function readEnvFile(file) {
  if (!fs.existsSync(file)) usage(`env file not found: ${file} (pass --env or create .env.publish)`)
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) values[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return values
}
const env = readEnvFile(opts.env)
for (const key of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_DEFAULT_REGION', 'AWS_BUCKET', 'AWS_ENDPOINT']) {
  if (!env[key]) usage(`${opts.env} lacks ${key}`)
}
const bucket = env.AWS_BUCKET
const prefix = `${(env.SHOAL_PUBLISH_PREFIX || 'installation/shoal').replace(/^\/+|\/+$/g, '')}/${os}`
const cdn = (env.SHOAL_PUBLISH_CDN || `https://${bucket}.${env.AWS_DEFAULT_REGION}.cdn.digitaloceanspaces.com`).replace(/\/+$/, '')

const awsEnv = {
  ...process.env,
  AWS_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY,
  AWS_DEFAULT_REGION: env.AWS_DEFAULT_REGION,
  // AWS CLI 2.23+ sends aws-chunked uploads that S3-compatible stores like Spaces reject.
  AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
  AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
}

function aws(args, { quiet = false } = {}) {
  const res = spawnSync('aws', [...args, '--endpoint-url', env.AWS_ENDPOINT], { env: awsEnv, stdio: quiet ? 'ignore' : 'inherit', shell: false })
  if (res.error) usage(`could not run the AWS CLI: ${res.error.message}`)
  return res.status === 0
}

// ---- manifest
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const assets = files.map((file) => {
  const name = path.basename(file)
  return { file: name, url: `${cdn}/${prefix}/${encodeURIComponent(name)}`, sha256: sha256(file), size: fs.statSync(file).size }
})
const manifest = {
  version,
  os,
  ...assets[0],
  published_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  notes: opts.notes,
  min_version: null,
  assets,
}
const manifestFile = path.join(OUT, `latest-${os}.json`)
fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)

console.log(`Publishing Shoal ${version} for ${os} to s3://${bucket}/${prefix}/`)
for (const a of assets) console.log(`  ${a.file}  ${(a.size / 1024 / 1024).toFixed(1)} MB  sha256 ${a.sha256.slice(0, 12)}…`)

if (opts.dryRun) {
  console.log(`\nDry run: nothing uploaded. Manifest written to ${path.relative(ROOT, manifestFile)}:\n`)
  console.log(JSON.stringify(manifest, null, 2))
  process.exit(0)
}

if (!opts.force && aws(['s3api', 'head-object', '--bucket', bucket, '--key', `${prefix}/${assets[0].file}`], { quiet: true })) {
  usage(`${assets[0].file} is already published; pass --force to replace it`)
}

for (const [i, a] of assets.entries()) {
  console.log(`uploading ${a.file}`)
  const ok = aws([
    's3', 'cp', files[i], `s3://${bucket}/${prefix}/${a.file}`,
    '--acl', 'public-read',
    '--content-type', 'application/octet-stream',
    '--cache-control', 'public, max-age=31536000, immutable',
    '--only-show-errors',
  ])
  if (!ok) usage(`upload of ${a.file} failed`)
}

// The manifest goes last so clients never see a version whose files aren't uploaded yet.
console.log('uploading latest.json')
const ok = aws([
  's3', 'cp', manifestFile, `s3://${bucket}/${prefix}/latest.json`,
  '--acl', 'public-read',
  '--content-type', 'application/json',
  '--cache-control', 'no-cache, max-age=60',
  '--only-show-errors',
])
if (!ok) usage('upload of latest.json failed')

console.log(`\nDone. ${cdn}/${prefix}/latest.json`)
console.log('Shoal checks 30 seconds after it starts and then every 6 hours.')
