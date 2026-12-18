# Shoal privacy policy

Shoal is an SSH client. It runs on your computer and has no account, no analytics, no
advertising and no tracking. The developer does not collect anything about you.

## What stays on your computer

- **Servers, categories and snippets:** in `servers.json` and `snippets.json` in Shoal's data
  folder. Passwords are never written to these files.
- **Saved passwords and key passphrases:** only when you choose to remember them. They are kept in
  Windows Credential Manager or the macOS Keychain, and **Forget saved password and passphrase** in a server's settings removes them.
- **Server host keys:** in Shoal's own `known_hosts` file. Your `~/.ssh/known_hosts` is read
  but never changed.
- **PuTTY sessions:** read from the Windows registry or a file only when you choose
  *Import from PuTTY*.
- **Key files in the Mac App Store version:** the App Store's sandbox lets Shoal read a file you
  choose only until it quits. That version therefore keeps a copy of each key file you choose,
  in its own folder, readable by you only.

## Network connections

- **Your servers:** Shoal connects only to the servers you open, at the addresses you give.
- **Update check:** copies downloaded from the website or GitHub fetch a small file from
  `devlance.ams3.cdn.digitaloceanspaces.com` when they start and every few hours, to learn
  whether a newer version exists. The request sends Shoal's version and operating system; like
  any web request, it also shows your IP address to the CDN. Nothing else is sent. Copies from
  the Microsoft Store or the App Store do not make this request.

## Removing your data

Uninstall Shoal and delete its data folder: `%APPDATA%\dev.shoal.client` on Windows,
`~/Library/Application Support/dev.shoal.client` on macOS, or
`~/Library/Containers/dev.shoal.client` for the Mac App Store version. Saved passwords appear in Credential
Manager or Keychain under the name `Shoal`.

## Contact

Open an issue at <https://github.com/mohammadfneish/shoal/issues>.
