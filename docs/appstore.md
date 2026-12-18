# Mac App Store

There are two ways to build the App Store version:

- **On GitHub:** the **Mac App Store build** workflow
  ([.github/workflows/appstore.yml](../.github/workflows/appstore.yml)). No Mac is needed: you
  make the certificates on Windows and store them as GitHub secrets. The workflow runs only
  when you start it. This is covered in steps 1 to 8.
- **On your Mac:** [scripts/build-appstore.sh](../scripts/build-appstore.sh), with the
  certificates in your keychain. See [Building on your Mac](#building-on-your-mac).

## How the App Store version differs

Apple requires App Store apps to run in a sandbox. Shoal works the same inside it, except:

- **Key files:** a sandboxed app can read a file you choose only until it quits. When you choose
  a key, or relink keys from a folder, Shoal therefore keeps a copy in its own folder. The copy
  is readable by you only.
- **SSH agent keys** (`ssh-add`) are out of the sandbox's reach. Choose the key file instead.
- **`~/.ssh/known_hosts`** cannot be read. Shoal asks once for each new server and remembers it
  in its own `known_hosts`.
- **Data folder:** `~/Library/Containers/dev.shoal.client/Data/Library/Application Support/dev.shoal.client`.
  To bring servers over from the `.dmg` version, start the App Store version once and quit it.
  Then copy `servers.json` into that folder, start it again, and click **Choose the folder with
  your keys** so it can copy your keys.
- **Updates** come from the App Store. The app never looks for updates itself.

## What you need

- A membership in the [Apple Developer Program](https://developer.apple.com/programs/), which costs
  99 USD a year. An individual membership is enough.
- Git Bash on Windows, which includes OpenSSL. The GitHub CLI (`gh`) makes setting the secrets
  easier.

## 1. The app's identity

1. On [developer.apple.com](https://developer.apple.com/account) open **Certificates, IDs &
   Profiles → Identifiers → +**. Choose **App IDs → App**, then:
   - Description: `Shoal SSH Connection`
   - Bundle ID: **Explicit**, `dev.shoal.client`
   - Capabilities: leave them all off.
2. Note your **Team ID**: the 10 characters at the top right of the page, or under
   **Membership details**.

## 2. Certificates, made on Windows

Two certificates are needed: **Apple Distribution** signs the app, and **Mac Installer
Distribution** signs the package. Both can share one key. Keep these files **outside the
repository**; the key is what proves that a build is yours.

In Git Bash:

```sh
mkdir -p ~/apple-signing && cd ~/apple-signing
# Git Bash would turn "/CN=..." into a file path; this stops it.
export MSYS_NO_PATHCONV=1
openssl req -new -newkey rsa:2048 -nodes -keyout shoal-apple.key -out shoal-apple.csr \
  -subj "/CN=Your Name/C=LB"
```

On developer.apple.com go to **Certificates → +**:

1. Choose **Apple Distribution**, upload `shoal-apple.csr`, and download the certificate.
   Save it in `~/apple-signing` as `distribution.cer`.
2. Again **+**, choose **Mac Installer Distribution**, upload the same `shoal-apple.csr`, and
   download it as `installer.cer`.

Turn each one into a `.p12` file. Use these older algorithms, because macOS's `security` tool
does not import the newer ones. Choose a password and use it for both files:

```sh
for c in distribution installer; do
  openssl x509 -inform DER -in $c.cer -out $c.pem
  openssl pkcs12 -export -inkey shoal-apple.key -in $c.pem -out $c.p12 \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout pass:YOUR_PASSWORD
done
```

## 3. The provisioning profile

**Profiles → +** → under *Distribution*, **Mac App Store Connect** → App ID `dev.shoal.client`
→ the Apple Distribution certificate → name it `Shoal App Store` → download it to
`~/apple-signing/shoal.provisionprofile`.

## 4. The app in App Store Connect

On [appstoreconnect.apple.com](https://appstoreconnect.apple.com): **Apps → + → New App**:

- Platform: **macOS**
- Name: `Shoal SSH Connection`
- Primary language: English (U.S.)
- Bundle ID: `dev.shoal.client`
- SKU: `shoal`
- User access: Full access

## 5. An upload key for the workflow

**Users and Access → Integrations → App Store Connect API → Team Keys → +**. Name it
`Shoal GitHub`, choose the access **App Manager**, and download the `AuthKey_XXXXXXXXXX.p8`
file. Apple lets you download it only once. Note the **Key ID** and the **Issuer ID** shown on
that page.

## 6. GitHub secrets

Set them under the repository's **Settings → Secrets and variables → Actions**, or with `gh`
in `~/apple-signing`:

```sh
R=mohammadfneish/shoal
gh secret set -R $R APPLE_TEAM_ID --body "XXXXXXXXXX"
base64 -w0 distribution.p12 | gh secret set -R $R APPLE_DISTRIBUTION_P12
base64 -w0 installer.p12 | gh secret set -R $R APPLE_INSTALLER_P12
gh secret set -R $R APPLE_P12_PASSWORD --body "YOUR_PASSWORD"
base64 -w0 shoal.provisionprofile | gh secret set -R $R APPLE_PROVISIONING_PROFILE
gh secret set -R $R APP_STORE_CONNECT_KEY_ID --body "XXXXXXXXXX"
gh secret set -R $R APP_STORE_CONNECT_ISSUER_ID --body "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
gh secret set -R $R APP_STORE_CONNECT_KEY < AuthKey_XXXXXXXXXX.p8
```

## 7. Build and upload

**Actions → Mac App Store build → Run workflow**, with **Upload the build to App Store
Connect** ticked. The workflow:

1. checks the secrets;
2. builds a universal app in the sandbox;
3. signs the app and the package;
4. uploads the package.

The signed `.pkg` is also kept as the run's `shoal-appstore` artifact.

App Store Connect needs 15 to 30 minutes to process a build. After that, it shows under the
app's **TestFlight** tab and can be added to a version. The run number is the build number. It
grows with each run, as Apple requires for Mac apps, so you can upload the same version again
after a rejection.

To check the sandbox without any of the secrets, run the workflow with **Test only** ticked.
It builds the sandboxed app unsigned, starts it on the Mac runner and checks that it runs inside
the sandbox. A test build cannot be uploaded.

## 8. The listing and the review

In App Store Connect, open the app's version (**macOS App → 0.4.0**) and fill it in from
[store/apple/listing.md](../store/apple/listing.md): text, screenshots, the review notes, and
the answers about privacy, age rating and encryption. Then choose the build and click
**Add for Review**. A review usually takes one to three days.

For each new version:

1. Raise the version.
2. Run the workflow with **Upload** ticked.
3. In App Store Connect, add a new version with the **+** next to *macOS App*.
4. Choose the new build and submit.

## Building on your Mac

The script does the same as the workflow, with the certificates in your login keychain. You
still need steps 1, 3 and 4. Step 5 (the upload key) and step 6 (the GitHub secrets) are not
needed, because you upload with Apple's Transporter app.

### Once: the tools

1. **Xcode command line tools:** `xcode-select --install`.
2. **Node 22:** from [nodejs.org](https://nodejs.org), or with Homebrew: `brew install node@22`.
3. **Rust:**
   ```sh
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```
   The script adds the Intel and Apple silicon targets itself.
4. **Transporter** from the Mac App Store, signed in with your Apple ID.
5. The code: `git clone https://github.com/mohammadfneish/shoal.git && cd shoal && npm ci`

### Once: the certificates

Choose one of these:

- **On the Mac:** open Xcode → **Settings → Accounts**, add your Apple ID, choose the team and
  click **Manage Certificates**. With **+** add **Apple Distribution**, then **Mac Installer
  Distribution**.
- **Made on Windows (step 2):** copy `distribution.p12` and `installer.p12` to the Mac and
  double-click each. Enter their password, and Keychain Access adds them to the login keychain.

Check that both are there, each with its key:

```sh
security find-identity -v -p basic | grep -E 'Apple Distribution|3rd Party Mac Developer'
```

You should see one `Apple Distribution: …` line and one `3rd Party Mac Developer Installer: …`
line. If the Installer line is missing, the certificate has no key: make it again from the
same keychain or the same CSR.

Download the provisioning profile from step 3, for example to
`~/Downloads/Shoal_App_Store.provisionprofile`.

### Each release

```sh
git pull
npm ci
scripts/build-appstore.sh --team ABCDE12345 \
  --profile ~/Downloads/Shoal_App_Store.provisionprofile --build 1
```

- `--team` is your team ID from step 1.
- `--build` is the build number. For a Mac app, Apple wants it higher than every build
  uploaded before, of any version, so start at 1 and count up with each upload.
- If you also upload from GitHub, stay above the run numbers there, because the workflow uses
  the run number as the build number.

The script:

1. checks that the profile belongs to your team and `dev.shoal.client`;
2. finds both certificates in your keychain;
3. builds a universal app with the sandbox settings and signs it;
4. packs and signs `src-tauri/target/appstore/Shoal_<version>_appstore.pkg`.

The repository's entitlements file keeps `TEAM_ID`; your team ID is only written to a
temporary copy.

To upload, open **Transporter**, drag the `.pkg` in and click **Deliver**. After 15 to 30
minutes, the build appears in App Store Connect. From there, continue with step 8.

### Trying the sandbox first

```sh
scripts/build-appstore.sh --test
```

This needs no Apple account and no certificates. It builds the sandboxed app with an ad-hoc
signature, starts it, and checks that it runs inside the sandbox. Quit any open Shoal first.
Then try it yourself: open a server, choose a key file, quit, start it again and check that the
key still works. The test app is at
`src-tauri/target/universal-apple-darwin/release/bundle/macos/Shoal.app`. It cannot be uploaded.

The App Store version and the `.dmg` version share the name `dev.shoal.client`, but they keep
separate data (see [How the App Store version differs](#how-the-app-store-version-differs)).
Testing one does not change the other.
