# Shoal on a Mac

Needs macOS 12.3 or newer, on Apple Silicon or Intel.

There are two ways to get the app. Build it on the Mac (A), or let GitHub build it and
download the result (B).

## A. Build it on the Mac

Open **Terminal** and run these once to install the tools:

```sh
# Apple's compiler. Opens a window: click Install and wait for it to finish.
xcode-select --install

# Rust. Press Enter to accept the default.
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Install **Node.js 22 or newer** from <https://nodejs.org> (the macOS installer), then close
Terminal and open it again so that it finds the new tools.

Get the code and build:

```sh
git clone -b develop https://github.com/mohammadfneish/shoal.git
cd shoal
npm ci
npm run tauri build
```

The first build compiles everything, so it takes a while. Then install and open the app:

```sh
cp -R src-tauri/target/release/bundle/macos/Shoal.app /Applications/
open /Applications/Shoal.app
```

To try changes without installing, use `npm run tauri dev`.

## B. Let GitHub build it

1. Open the repository's **Actions** tab, choose **Build installers**, and press
   **Run workflow**. It never starts by itself.
2. When it finishes, open the run and download **shoal-macOS**.
3. Unzip it, open the `.dmg`, and drag **Shoal** to **Applications**.

The app is not signed with a paid Apple certificate, so macOS blocks a downloaded copy the
first time:

1. Open Shoal once and close the warning.
2. Go to **System Settings → Privacy & Security**, scroll down, and press **Open Anyway**.

If macOS says the app is damaged, remove the download mark and open it again:

```sh
xattr -dr com.apple.quarantine /Applications/Shoal.app
```

## Bring your servers from Windows

**With your categories and icons** (you already use Shoal on Windows):

1. Quit Shoal on both computers.
2. On Windows, copy `%APPDATA%\dev.shoal.client\servers.json` to the Mac's Downloads folder.
3. On the Mac, run this. It replaces any servers already saved in Shoal there:

   ```sh
   mkdir -p ~/Library/"Application Support"/dev.shoal.client
   cp ~/Downloads/servers.json ~/Library/"Application Support"/dev.shoal.client/
   ```

**Straight from PuTTY:**

1. On Windows, run `reg export HKCU\Software\SimonTatham\PuTTY\Sessions putty.reg`.
2. Copy `putty.reg` to the Mac.
3. In Shoal choose **Import from PuTTY**, then **Choose a .reg file…**

**Then the keys**, in both cases:

1. Copy your `.ppk` files into one folder on the Mac, for example `~/.ssh/ppk`. Subfolders are
   not searched.
2. Keep them private: `chmod 700 ~/.ssh/ppk && chmod 600 ~/.ssh/ppk/*`
3. In Shoal, click **Choose the folder with your keys** at the bottom of the server list. Keys
   are matched by file name. In the folder window, ⇧⌘. shows hidden folders such as `.ssh`.

Saved passwords and passphrases do not travel with the file. Enter them once on the Mac and
tick **Save in Keychain** to keep them.

## If something goes wrong

| What you see | What to do |
|---|---|
| `xcrun: error: invalid active developer path` | Run `xcode-select --install` again |
| `cargo` or `npm: command not found` | Close Terminal and open it again |
| The build stops while making the `.dmg` | Run `npm run tauri build -- --bundles app`, which makes only the app |
| macOS asks whether Shoal may use the Keychain | Choose **Always Allow**. It asks again after you install a new build |
