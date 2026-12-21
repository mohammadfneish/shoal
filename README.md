# Shoal

A light SSH client with tabs, for Windows, macOS and Linux. Open many servers at once, or the
same server in several tabs, and bring your saved sessions over from PuTTY.

## Using it

- **Connect:** double-click a server. Each double-click opens another tab.
- **Connect by address:** press **+** in the tab bar, type `user@host:port` and press Enter. The
  same screen lists the servers you used last. To keep an address, right-click its tab and choose
  **Save server…**
- **Snippets:** saved commands in a panel beside the terminal. Press ▶ to run one in the tab you
  are looking at. Right-click one to edit it, to type it without running it, or to run it on
  several servers. Shoal comes with a set for everyday checks on Linux servers; change or delete
  them as you like.
- **Broadcast:** runs one script on many servers and shows the output and exit code of each. Tick
  the servers there, or right-click a selection or a category and choose **Run a script**. It runs
  in the background, separately from your tabs, on up to 8 servers at a time. Nothing can be typed
  into it, so `sudo` works only where it needs no password.
- **Categories:** press **+** to add one, or right-click a category to add one inside it, as deep
  as you like. Each can have an emoji, a country flag or your own picture as its icon. New and
  imported servers start in **Default**.
- **Arranging:** drag servers and categories anywhere in the tree. Drop near the edge of a row to
  place something before or after it, or on a category to put it inside. **Sort contents A to Z**
  is in the category's menu.
- **Many at once:** Ctrl+click (⌘ on a Mac) or Shift+click to select several servers, then drag
  them, or right-click to open, move or delete them all. To sort a long list quickly, search,
  click a result, press Ctrl+A, then right-click and choose **Move to…**
- **Copy and paste** work as in PuTTY: selecting copies, right-click pastes.
- **Text:** the **Aa** button in the tab bar sets the font, its size and its weight, for the
  terminals and the server list. Ctrl+plus and Ctrl+minus (⌘ on a Mac) change the size too.
- **Light or dark:** the sun and moon button at the right of the tab bar switches the theme.
- **Wider or narrower server list:** drag its right edge. Double-click the edge to go back to the
  usual width. Long names are shown in full when you point at them.
- **Keys:** `.ppk` (versions 2 and 3), OpenSSH and PEM files work directly. Keys held by
  Pageant or an SSH agent are used too.
- **Passphrases and passwords** are kept in memory until you quit. Tick the box in the
  prompt to save one in Windows Credential Manager or the macOS Keychain.

| | Windows | macOS |
|---|---|---|
| Find a server | Ctrl+Shift+O | ⌘O |
| New connection | Ctrl+Shift+N | ⌘N |
| Broadcast a script | Ctrl+Shift+E | ⌘E |
| Snippets | Ctrl+Shift+S | ⌘S |
| Same server in another tab | Ctrl+Shift+T | ⌘T |
| Close tab | Middle-click or Ctrl+Shift+W | Middle-click or ⌘W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab | same |
| Go to tab 1–9 | Ctrl+1–9 | ⌘1–9 |
| Find in terminal | Ctrl+Shift+F | ⌘F |
| Copy / paste | Ctrl+Shift+C / V | ⌘C / ⌘V |
| Show or hide servers | Ctrl+Shift+B | ⌘B |
| Text size | Ctrl+plus / minus / 0 | ⌘ plus / minus / 0 |

## Running it on Linux

Download from the release:
- `Shoal_<version>_amd64.AppImage`: runs on most distributions. Make it executable
  (`chmod +x Shoal_*.AppImage`) and start it. It updates itself in place.
- `Shoal_<version>_amd64.deb` (Debian, Ubuntu) or `Shoal-<version>-1.x86_64.rpm` (Fedora, openSUSE):
  install with `sudo apt install ./Shoal_*.deb` or `sudo dnf install ./Shoal-*.rpm`. New versions
  open in the browser to install the same way.

It needs WebKitGTK 4.1, which Ubuntu 22.04, Debian 12, Fedora 36 and later have. Saved
passwords go to the desktop's keyring (GNOME Keyring or KWallet) through the Secret Service.
PuTTY sessions are read from `~/.putty/sessions`.

## Running it on a Mac

See [docs/mac.md](docs/mac.md): building or downloading the app, the first launch, and bringing
your servers, categories and keys over from Windows.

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

## Updates and the Microsoft Store

Copies installed from GitHub or the CDN look for a newer version 30 seconds after they start and
then every 6 hours. On Windows they install it and restart; on a Mac they open the new `.dmg`.
Publishing to the CDN and building the Microsoft Store package are described in
[docs/store.md](docs/store.md), the Mac App Store in [docs/appstore.md](docs/appstore.md). The
listing text, screenshots and logos for both stores are in [store/](store/). The privacy policy
is [PRIVACY.md](PRIVACY.md).

## Tests

`cargo test --lib` in `src-tauri` runs the unit tests. `tests/sshd.rs` runs the connection
code against real OpenSSH servers in Docker; the commands are at the top of that file.

## Where things are kept

`%APPDATA%\dev.shoal.client` on Windows, `~/Library/Application Support/dev.shoal.client` on
macOS, `~/.config/dev.shoal.client` on Linux: `servers.json` (servers and categories, no passwords), `snippets.json` (once you change a
snippet) and `known_hosts`. `~/.ssh/known_hosts` is read but never
changed.

## Credits

Country flags are from [Twemoji](https://github.com/twitter/twemoji), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), in the font packaged by
[country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill).
