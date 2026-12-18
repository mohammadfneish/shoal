#!/usr/bin/env bash
# Builds the Mac App Store package of Shoal on a Mac, as .github/workflows/appstore.yml does on
# GitHub, with the certificates in your login keychain:
#
#   scripts/build-appstore.sh --team TEAM_ID --profile FILE.provisionprofile --build N
#   scripts/build-appstore.sh --test
#
#   --team      your Apple team ID (10 characters, developer.apple.com > Membership details)
#   --profile   the Mac App Store provisioning profile for dev.shoal.client
#   --build     the build number: higher than every build uploaded before, of any version
#   --test      no Apple account needed: builds the sandboxed app unsigned and starts it, to
#               check that it runs in the sandbox. Cannot be uploaded.
#
# Writes src-tauri/target/appstore/Shoal_<version>_appstore.pkg. Upload it with Apple's
# Transporter app. See docs/appstore.md.
set -euo pipefail

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//' >&2
  [ -n "${1:-}" ] && echo "error: $1" >&2
  exit 2
}

team='' profile='' build='' test=false
while [ $# -gt 0 ]; do
  case "$1" in
    --team) team=${2:-}; shift 2 ;;
    --profile) profile=${2:-}; shift 2 ;;
    --build) build=${2:-}; shift 2 ;;
    --test) test=true; shift ;;
    -h | --help) usage ;;
    *) usage "unknown option $1" ;;
  esac
done

[ "$(uname)" = Darwin ] || usage 'this builds on a Mac only'
if [ "$test" = true ] && pgrep -x shoal > /dev/null; then
  usage 'quit Shoal first, so that the test can tell its own copy apart'
fi
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
for tool in npm cargo rustup xcrun productbuild codesign; do
  command -v "$tool" > /dev/null || usage "$tool is missing (see docs/appstore.md, Building on your Mac)"
done
rustup target add aarch64-apple-darwin x86_64-apple-darwin > /dev/null
[ -d node_modules ] || npm ci

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
out=src-tauri/target/appstore
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Entitlements with the team filled in; the file in the repository keeps TEAM_ID.
cp src-tauri/macos/appstore.entitlements "$work/appstore.entitlements"

if [ "$test" = true ]; then
  # Without a team there is no application identifier or provisioning profile; the sandbox
  # needs neither, so ad-hoc signing is enough to try it.
  /usr/libexec/PlistBuddy -c 'Delete :com.apple.application-identifier' \
    -c 'Delete :com.apple.developer.team-identifier' "$work/appstore.entitlements"
  printf '{"bundle":{"macOS":{"entitlements":"%s","signingIdentity":"-","files":{"embedded.provisionprofile":null}}}}' \
    "$work/appstore.entitlements" > "$work/local.json"
else
  [ -n "$team" ] || usage '--team is needed'
  [ -n "$build" ] || usage '--build is needed'
  [[ "$build" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || usage '--build must be a number such as 3'
  [ -f "$profile" ] || usage "--profile: no such file: $profile"
  profile=$(cd "$(dirname "$profile")" && pwd)/$(basename "$profile")

  security cms -D -i "$profile" > "$work/profile.plist"
  app_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$work/profile.plist")
  [ "$app_id" = "$team.dev.shoal.client" ] || usage "the profile is for $app_id, not $team.dev.shoal.client"

  identities=$(security find-identity -v -p basic)
  app_identity=$(echo "$identities" | grep -oE '"(Apple Distribution|3rd Party Mac Developer Application): [^"]+"' | head -1 | tr -d '"' || true)
  installer_identity=$(echo "$identities" | grep -oE '"3rd Party Mac Developer Installer: [^"]+"' | head -1 | tr -d '"' || true)
  [ -n "$app_identity" ] || usage 'no Apple Distribution certificate with its key in your keychain'
  [ -n "$installer_identity" ] || usage 'no Mac Installer Distribution certificate with its key in your keychain'
  echo "Signing the app as:     $app_identity"
  echo "Signing the package as: $installer_identity"

  sed -i '' "s/TEAM_ID/$team/g" "$work/appstore.entitlements"
  printf '{"bundle":{"macOS":{"entitlements":"%s","signingIdentity":"%s","bundleVersion":"%s","files":{"embedded.provisionprofile":"%s"}}}}' \
    "$work/appstore.entitlements" "$app_identity" "$build" "$profile" > "$work/local.json"
fi

# Compiled in: this copy never updates itself (see src-tauri/src/update.rs).
SHOAL_APP_STORE=1 npm run tauri build -- --target universal-apple-darwin \
  --config src-tauri/tauri.appstore.conf.json --config "$work/local.json"

app=src-tauri/target/universal-apple-darwin/release/bundle/macos/Shoal.app
codesign -d --entitlements - "$app"
echo "Architectures: $(lipo -archs "$app/Contents/MacOS/shoal")"

if [ "$test" = true ]; then
  touch "$work/started"
  open "$app"
  sleep 10
  pgrep -x shoal > /dev/null || { echo 'error: Shoal did not stay running in the sandbox' >&2; exit 1; }
  # A sandboxed app writes inside its container; anything new there comes from this run.
  [ -n "$(find ~/Library/Containers/dev.shoal.client -newer "$work/started" 2> /dev/null | head -1)" ] ||
    { echo 'error: Shoal is not running in the sandbox' >&2; exit 1; }
  echo
  echo "Shoal is running in the sandbox: $app"
  echo 'Try it, then quit it. This test build cannot be uploaded.'
  exit 0
fi

codesign --verify --deep --strict --verbose=2 "$app"
test -f "$app/Contents/embedded.provisionprofile"
pkg="$out/Shoal_${version}_appstore.pkg"
productbuild --sign "$installer_identity" --component "$app" /Applications "$pkg"
pkgutil --check-signature "$pkg"
echo
echo "$pkg  (version $version, build $build)"
echo 'Upload it with the Transporter app: drag it in and click Deliver.'
