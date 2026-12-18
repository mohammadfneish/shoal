# Microsoft Store listing

Text for Partner Center → Shoal → the submission → **Store listings → English**. Each heading
is a field there. The limits are Partner Center's.

## Description

Shoal is a light SSH client with tabs. Open many servers at once, or the same server in several tabs, and bring your saved sessions over from PuTTY in one click.

Keep dozens of servers in order with categories inside categories. Give each category an emoji, a country flag or your own picture, and drag servers and categories wherever you want them. Search finds any server as you type.

Run the same script on many servers at once with Broadcast and see the output and exit code of each. Keep the commands you use every day as Snippets and run them with one click.

Shoal reads PuTTY .ppk keys (versions 2 and 3), OpenSSH and PEM keys, and uses keys held by Pageant. Passwords and passphrases stay in memory until you quit, unless you choose to save them in Windows Credential Manager. Copy and paste work as in PuTTY: selecting copies and right-click pastes.

Shoal has no account, no analytics and no tracking. It connects only to the servers you open.

## Short description

A light SSH client with tabs. Open many servers at once, import your PuTTY sessions, and run one script on many servers.

## What's new in this version

First release in the Microsoft Store.

## Product features

One per line in Partner Center (up to 20, 200 characters each):

- Tabs: many servers at once, or the same server in several tabs
- Import your saved sessions and keys from PuTTY in one click
- Categories inside categories, with emoji, flag or picture icons
- Drag and drop to arrange servers and categories
- Broadcast: run one script on many servers and see each result
- Snippets: saved commands you run with one click
- PuTTY .ppk (v2 and v3), OpenSSH and PEM keys, and Pageant
- Optional saved passwords in Windows Credential Manager
- Connect by typing user@host:port
- Find in terminal, keyboard shortcuts, and PuTTY-style copy and paste

## Search terms

Up to 7, one per box:

`ssh` · `ssh client` · `putty` · `terminal` · `server` · `devops` · `linux`

Leave out "sftp": Shoal does not transfer files.

## Other fields

| Field | Value |
| --- | --- |
| Privacy policy URL | `https://github.com/mohammadfneish/shoal/blob/develop/PRIVACY.md` |
| Website | `https://github.com/mohammadfneish/shoal` |
| Support contact info | `https://github.com/mohammadfneish/shoal/issues` |
| Copyright and trademark info | `© 2026 Mohammad Fneish` |
| Category (Properties) | Developer tools |
| Pricing (Pricing and availability) | Free |
| Minimum hardware | none needed |

## Screenshots

In [screenshots/](screenshots/), 1920×1080, in this order: `store-1-tabs.png`, `store-2-broadcast.png`,
`store-3-snippets.png` and `store-4-categories.png`. They show made-up servers on `example.com`.

## Store logos

In [logos/](logos/):

| Partner Center box | File |
| --- | --- |
| 9:16 Poster art | `poster-art-1440x2160.png` |
| 1:1 Box art | `box-art-2160x2160.png` |
| 1:1 App tile icon 300×300 | `tile-icon-300x300.png` |
| 1:1 150×150 | `tile-icon-150x150.png` |
| 1:1 71×71 | `tile-icon-71x71.png` |

## Restricted capabilities: why runFullTrust

At most 500 characters:

```
Shoal is a Win32 SSH client (Tauri, Rust + WebView2) packaged as MSIX, so it needs runFullTrust to run. It uses it only for SSH work the user starts: connecting to servers the user adds, reading key files the user picks, Pageant/agent keys, ~/.ssh/known_hosts (read only), importing PuTTY sessions from HKCU on request, and saving passwords in Credential Manager if asked. No services, drivers or admin rights; no data collection. The Store version never updates itself.
```
