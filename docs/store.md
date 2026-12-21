# Publishing Shoal

There are two ways to get Shoal: the installers on the CDN and GitHub, which update themselves,
and the Microsoft Store, which updates the app for you.

## Updates from the CDN

`scripts/publish.mjs` uploads the installers to the DigitalOcean Space, in the same layout as
Remote Connection:

```
https://devlance.ams3.cdn.digitaloceanspaces.com/installation/shoal/
  windows/latest.json   Shoal_<version>_x64-setup.exe
  mac/latest.json       Shoal_<version>_universal.dmg
  linux/latest.json     Shoal_<version>_amd64.AppImage, Shoal_<version>_amd64.deb, Shoal-<version>-1.x86_64.rpm
```

Shoal checks `latest.json` 30 seconds after it starts and then every 6 hours. You can also check
by hand: click **Check for updates** at the bottom of the welcome screen, or on a Mac choose
**Shoal → Check for Updates…**. A failed check in the background stays silent; a check you
started tells you what went wrong. When a newer version exists, a card offers it:

| Platform | What the button does |
| --- | --- |
| Windows | **Install and restart** downloads the installer and checks its size and SHA-256. It then runs the installer, which closes Shoal, updates it and opens it again. If sessions are open, Shoal asks first. |
| macOS | **Download** opens the `.dmg` in the browser. Drag Shoal into Applications to replace the old copy. |
| Linux, AppImage | **Install and restart** downloads the new AppImage, checks it, puts it in place of the old one and starts it. |
| Linux, .deb or .rpm | **Download** opens the new package in the browser, to install like the first. |

Copies from the Microsoft Store or the App Store never check, and debug builds never install.

### Releasing a new version

1. Set the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`,
   for example `0.4.0`.
2. Build:
   - Windows: `npm run tauri build`.
   - macOS and Linux: run the **Build installers** workflow and download the `shoal-macOS` and
     `shoal-Linux` artifacts.
3. Publish. Each command uploads the installer first and `latest.json` last. Try `--dry-run`
   first:

   ```sh
   npm run publish:windows -- --notes "What changed" --dry-run
   npm run publish:windows -- --notes "What changed"
   npm run publish:mac -- path/to/Shoal_0.4.0_universal.dmg --notes "What changed"
   npm run publish:linux -- path/to/Shoal_0.4.0_amd64.AppImage path/to/Shoal_0.4.0_amd64.deb \
     path/to/Shoal-0.4.0-1.x86_64.rpm --notes "What changed"
   ```

   The Mac and Linux files are in the `shoal-macOS` and `shoal-Linux` artifacts of the
   **Build installers** workflow. For Linux, put the AppImage first.

The keys are in `.env.publish` in the repo root. This file is git-ignored, so never commit it.
It holds the same `AWS_*` values as Remote Connection, plus `SHOAL_PUBLISH_PREFIX`. Publishing a
version that is already there again needs `--force`.

## Microsoft Store

The Store signs the package itself, so Windows shows no SmartScreen warning and no certificate
is needed. A developer account for an individual is free.

### Building the package

```sh
npm run dist:store
```

This builds `shoal.exe` and packs `src-tauri/target/store/Shoal_<version>_x64.msix` with its
manifest and tile images. It needs the Windows SDK (`makeappx`) and ImageMagick (`magick`).
The Store version is the app version with `.0` added (`0.4.0` → `0.4.0.0`). Every submission
needs a higher version than the last.

The identity comes from the git-ignored file `.env.store`. The publisher lines are already
filled in from Remote Connection, because they belong to your Partner Center account and are
the same for every app:

```ini
SHOAL_APPX_IDENTITY_NAME=        # Package/Identity/Name, for example 12345YourName.Shoal
SHOAL_APPX_PUBLISHER=CN=…        # Package/Identity/Publisher
SHOAL_APPX_PUBLISHER_DISPLAY_NAME=…
SHOAL_APPX_DISPLAY_NAME=         # only if the reserved name is not exactly "Shoal"
```

To try the package on this computer first, turn on developer mode and run:

```powershell
npm run dist:store -- --test
Add-AppxPackage -Register src-tauri\target\store\layout\AppxManifest.xml
# afterwards
Get-AppxPackage ShoalLocalTest | Remove-AppxPackage
```

### Steps in Partner Center

1. Open [partner.microsoft.com](https://partner.microsoft.com) → **Apps and games** with the
   account you used for Remote Connection.
2. Choose **New product → MSIX or PWA app** and **reserve the name** "Shoal". If it is taken,
   reserve another name and put it in `SHOAL_APPX_DISPLAY_NAME`.
3. Open the app → **Product management → Product identity**. Copy **Package/Identity/Name**
   into `SHOAL_APPX_IDENTITY_NAME`. Check that **Publisher** and **Publisher display name**
   match the values already in `.env.store`.
4. Run `npm run dist:store`.
5. Start a submission:
   - **Packages:** upload the `.msix`.
   - **Pricing and availability:** Free.
   - **Properties:** category *Developer tools*. For the restricted capability `runFullTrust`,
     paste the text from [store/microsoft/listing.md](../store/microsoft/listing.md).
   - **Age ratings:** fill in the questionnaire. There is no user-generated content, but
     the app has unrestricted network access.
   - **Store listing:** the text, screenshots and logos are in
     [store/microsoft/](../store/microsoft/listing.md). The privacy policy URL is
     `https://github.com/mohammadfneish/shoal/blob/develop/PRIVACY.md`.
6. **Submit for certification.** Review usually takes from one to a few days.

For each new version, raise the version, run `npm run dist:store` and upload the new `.msix`
in a new submission.

### Notes

- WebView2 ships with Windows 11 and current Windows 10, so the package does not include it.
- The Store copy reads the same data folder as the installed copy, `%APPDATA%\dev.shoal.client`,
  so it finds the servers you added with the installer. Windows may keep what the Store copy
  writes in the package's own storage, and deletes that storage when the app is uninstalled.
- Saved passwords are in Windows Credential Manager and are shared by both copies.
