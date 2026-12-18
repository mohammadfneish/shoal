# Mac App Store listing

Text for App Store Connect → Shoal SSH Connection → **macOS App → the version**, and the app's
other pages. Each heading is a field there. The limits are Apple's.

## Name (30)

Shoal SSH Connection

## Subtitle (30)

SSH client with tabs

## Promotional text (170)

Open many servers at once, keep them in categories with flag and emoji icons, and run one script on many servers with Broadcast.

## Description (4000)

Shoal is a light SSH client with tabs. Open many servers at once, or the same server in several tabs, and switch between them with ⌘1 to ⌘9.

Keep dozens of servers in order with categories inside categories. Give each category an emoji, a country flag or your own picture, and drag servers and categories wherever you want them. Search finds any server as you type.

Run the same script on many servers at once with Broadcast and see the output and exit code of each. Keep the commands you use every day as Snippets and run them with one click.

Shoal reads PuTTY .ppk keys (versions 2 and 3), OpenSSH and PEM keys, and can import the sessions you exported from PuTTY on Windows. Passwords and passphrases stay in memory until you quit, unless you choose to save them in your Keychain.

Shoal has no account, no analytics and no tracking. It connects only to the servers you open.

## Keywords (100, separated by commas)

ssh,terminal,putty,server,devops,linux,sysadmin,shell,remote,client,broadcast,snippets,keys

## URLs

| Field | Value |
| --- | --- |
| Support URL | `https://github.com/mohammadfneish/shoal/issues` |
| Marketing URL | `https://github.com/mohammadfneish/shoal` |
| Privacy Policy URL (App Information) | `https://github.com/mohammadfneish/shoal/blob/develop/PRIVACY.md` |

## App Information

| Field | Value |
| --- | --- |
| Category | Developer Tools; secondary: Utilities |
| Content rights | Does not contain, show or access third-party content |
| Age rating | Answer *None* or *No* to every question. The result is 4+. |
| Copyright (version page) | 2026 Mohammad Fneish |
| Price (Pricing and Availability) | Free |

## App Privacy

**Data Not Collected.** Shoal sends nothing to the developer. The App Store version also never
asks for updates.

## Encryption (export compliance)

App Store Connect asks about encryption the first time a build is used. Shoal implements the
SSH protocol with standard, published algorithms only, such as AES, ChaCha20-Poly1305,
Curve25519, ML-KEM, Ed25519 and RSA. It has no proprietary ones. Apple explains which answers need documents in
[Complying with encryption export regulations](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations).
Check that page before you answer, because the rules depend on the countries you sell in.

## App Review Information

Shoal needs a server to connect to, so give the reviewer one. Use a throwaway account on a test
server with no access to anything important, and delete it after the review.

- Sign-in required: **No**. The app has no accounts.
- Notes:

```
Shoal is an SSH client. To try it, click + in the tab bar, type the address below and press Enter, then enter the password when asked.

Address: reviewer@YOUR-TEST-SERVER:22
Password: YOUR-TEST-PASSWORD

Things to try: open the same server twice (⌘T), Snippets (⌘S) to run saved commands, and Broadcast (⌘E) to run one script on several servers. Key files chosen in a server's settings are copied into the app's sandbox so they keep working after a restart.
```

## Screenshots

In [screenshots/](screenshots/), 2880×1800 (16:10), in this order:

1. `mac-1-tabs.png`: tabs, the same server open twice, and the category tree.
2. `mac-2-broadcast.png`: one script on four servers.
3. `mac-3-snippets.png`: Snippets next to a terminal.
4. `mac-4-categories.png`: category icons and flags.
5. `mac-5-welcome.png`: the welcome screen with the Mac shortcuts.

They show made-up servers on `example.com`. They were captured from Shoal's own window with
the Mac shortcuts shown. The fonts are the Windows ones; captures made on a Mac can replace
them later.

## App icon

App Store Connect takes the icon from the build (`src-tauri/icons/icon.icns`, which includes
the 1024×1024 size). Nothing needs to be uploaded.
