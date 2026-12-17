# Shoal

A light SSH client with tabs, for Windows and macOS. Open many servers at once, or the
same server in several tabs, and bring your saved sessions over from PuTTY.

## Using it

- **Connect:** double-click a server. Each double-click opens another tab.
- **Copy and paste** work as in PuTTY: selecting copies, right-click pastes.
- **Keys:** `.ppk` (versions 2 and 3), OpenSSH and PEM files work directly. Keys held by
  Pageant or an SSH agent are used too.
- **Passphrases and passwords** are kept in memory until you quit. Tick the box in the
  prompt to save one in Windows Credential Manager or the macOS Keychain.

| | Windows | macOS |
|---|---|---|
| Find a server | Ctrl+Shift+O | ⌘O |
| Same server in another tab | Ctrl+Shift+T | ⌘T |
| Close tab | Ctrl+Shift+W | ⌘W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab | same |
| Go to tab 1–9 | Ctrl+1–9 | ⌘1–9 |
| Find in terminal | Ctrl+Shift+F | ⌘F |
| Copy / paste | Ctrl+Shift+C / V | ⌘C / ⌘V |
| Show or hide servers | Ctrl+Shift+B | ⌘B |
| Text size | Ctrl+plus / minus / 0 | ⌘ plus / minus / 0 |

## Moving PuTTY sessions to a Mac

1. On Windows, run `reg export HKCU\Software\SimonTatham\PuTTY\Sessions putty.reg`.
2. Copy `putty.reg` and your `.ppk` files to the Mac.
3. In Shoal choose **Import from PuTTY**, then **Choose a .reg file…**
4. Click **Choose the folder with your keys**. Keys are matched by file name.

## Building

Needs Node 22+ and Rust. On Windows also the Visual Studio C++ build tools; on macOS the
Xcode command line tools (`xcode-select --install`).

```sh
npm install
npm run tauri dev      # run while developing
npm run tauri build    # installer, in src-tauri/target/release/bundle
```

A Mac app can only be built on a Mac. Without one, push this folder to GitHub and run the
**Build installers** workflow by hand from the Actions tab; it produces a universal `.dmg`.

The builds are not signed with a paid certificate. macOS blocks the first launch: allow it
under System Settings → Privacy & Security → **Open Anyway**. Windows SmartScreen may show
**More info → Run anyway**.

## Tests

`cargo test --lib` in `src-tauri` runs the unit tests. `tests/sshd.rs` runs the connection
code against real OpenSSH servers in Docker; the commands are at the top of that file.

## Where things are kept

`%APPDATA%\dev.shoal.client` on Windows, `~/Library/Application Support/dev.shoal.client` on
macOS: `servers.json` (no passwords) and `known_hosts`. `~/.ssh/known_hosts` is read but never
changed.
