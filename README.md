# Rexio

A Roblox account manager for Linux and Windows. Add accounts once, then launch
straight into Roblox as whichever one you click — no re-entering passwords.

> Personal-use tool. Not affiliated with Roblox Corporation or the Sober /
> Vinegar project.

## Features

- **Accounts** — one-click launch, rejoin the last game, avatars, online / in-game
  presence and (optionally) Robux. Expired sessions show a banner and a **Log in again** button
  that signs that exact account back in, keeping its group, favourite and note. Organise with **groups**, **favourites**
  (shown first in the tray), search, sorting and drag-to-reorder. Multi-select to
  launch, favourite, group or remove in bulk.
- **Saved games** — paste a roblox.com link or place id, then launch any account
  straight into it from the Games page or an account's launch menu.
- **Bulk add** — paste many `.ROBLOSECURITY` cookies (or pick a text file). Each one is verified
  with Roblox before it is saved; the results list shows only line numbers and usernames, never cookies.
- **Friends** — which of your own accounts are friends with each other, plus everyone
  else your accounts know in one de-duplicated list: who is online or in a game, which
  of your accounts they are friends with, a **Join server** button (uses an account that is
  friends with them) and a button to launch an account into their game. Read live from Roblox, kept in memory only and cached for 5 minutes.
- **Stats** — launches per day, most-launched accounts and games, and a daily Robux history
  per account. Kept in `stats.json`, independent of the 200-entry activity log.
- **Activity** — a log of recent launches (account, game, success/failure).
- **Command palette** (`Ctrl+K`) — jump to any page, launch an account, switch theme.
- **FastFlag editor** — Sober's `config.json` on Linux, `ClientAppSettings.json` on
  Windows, with quick presets, JSON import/export, switches for boolean flags,
  validation and atomic saves.
- **Look & feel** — dark / light / system themes, six accent colours, compact density,
  window size remembered. Shortcuts: `Ctrl+1…7` pages, `Ctrl+N` add, `Ctrl+R` refresh, `/` search.
- **Tray** quick-launch menu (favourites on top, one submenu per group, expired sessions shown
  disabled), minimize-to-tray, start on login.
- **Session alerts** — a desktop notification when an account's session expires (only while Rexio
  isn't in front; toggle in Settings). Clicking it opens the Accounts page.
- **Rate-limit friendly** — requests are paced, repeated 429s back off 5s → 60s, a live
  "retrying in 38s" banner shows what's happening, and background refreshes, the Friends page
  and bulk import retry by themselves once the limit lifts.
- **Backups** — encrypted portable exports plus automatic local backups.

Macros were removed in 3.0.0 (the recorder, player, hotkeys and the native input
modules). Old `macros.json` files in your data folder are ignored and can be deleted.

## Requirements

| | Linux | Windows |
|---|---|---|
| Client | [Sober](https://sober.vinegarhq.org) via Flatpak (`org.vinegarhq.Sober`) | Official Roblox client |
| Secure storage | A running keyring (gnome-keyring / KWallet) | Built in (DPAPI) |

Building from source needs Node.js 20+. There are no native modules any more.

## How it works

You log in once through an embedded Roblox page (locked to roblox.com). Rexio
keeps the resulting `.ROBLOSECURITY` cookie — never your password — encrypted
with Electron's `safeStorage` and stored locally. To launch, it exchanges the
cookie for a short-lived auth ticket and builds a `roblox-player:` URI:

- **Linux**: runs `flatpak run org.vinegarhq.Sober <uri>` so crashes are
  reported; if Flatpak isn't on `PATH` it falls back to the system's
  `roblox-player:` handler.
- **Windows**: hands the URI to the OS.

## Backups

There are two different things, and the UI labels them separately:

1. **Encrypted export / import** (portable). Protected by a passphrase you
   choose (scrypt + AES-256-GCM). Works on any machine. Import decrypts,
   parses and validates *every* record first and then applies everything in one
   atomic write — a bad file changes nothing. Existing accounts are merged by
   user id.
2. **Automatic local backups** (this computer only). Copies of the accounts
   file, still encrypted with your system keyring, so they can only be restored
   on the same machine/profile. A backup is written at startup, at most hourly
   when something changed, and on quit; the newest 10 are kept. Damaged or empty
   data never replaces a good backup. **Restore latest…** validates the backup
   (including that every cookie decrypts) before replacing your accounts and
   keeps a `pre-restore-*.json` copy.

If `accounts.json` is found corrupted on startup, it is moved aside as
`accounts.json.corrupt-<time>` and Rexio restores from the newest valid backup
(telling you it did so). The same "set aside, never silently empty" handling
applies to saved games, launch history and app settings.

## Security model

- The window runs with `contextIsolation`, `sandbox`, no Node integration, no
  `<webview>`, dev tools only in unpackaged builds, all permission requests
  denied, and navigation/new windows blocked. A strict CSP (`default-src 'none'`,
  scripts from `self` only) is set in the page.
- The renderer is treated as untrusted: every IPC handler checks the sender and
  validates its arguments in the main process.
- `openExternal` accepts only `https` URLs to an allowlist (github.com,
  roblox.com, sober.vinegarhq.org and subdomains) with no embedded credentials.
- The renderer never uses `innerHTML`; user-controlled strings (usernames,
  notes, group names, game names, flag names, error text) are always set through
  `textContent`/DOM APIs. `npm run check` fails if an unsafe sink is added.
- Avatar URLs must be `https` on `*.rbxcdn.com` to be shown.
- Cookies exist only encrypted on disk and in memory while in use. Log output
  and error messages are scrubbed of cookies, tickets and long tokens.
- The login window uses a throw-away in-memory session that is wiped afterwards,
  can only navigate to Roblox (plus its captcha providers), and times out after
  10 minutes.
- On Linux without a keyring, Electron may fall back to weak "basic text"
  storage; Rexio warns you when that backend is in use and refuses to store
  cookies if secure storage is unavailable.

## Troubleshooting

| Symptom | What to do |
|---|---|
| "Session expired" on an account | Click **Log in again** (re-adding keeps the note and other settings). |
| "Secure storage isn't available" (Linux) | Install/unlock a keyring (gnome-keyring or KWallet), then restart Rexio. |
| "Sober's config doesn't exist yet" | Launch Sober once so it creates `config.json`. |
| Sober won't start after editing flags | Restore `config.json.rexio-bak` (next to `config.json`), or delete `config.json` and let Sober regenerate it. On Windows delete `ClientAppSettings.json` from the newest `%LOCALAPPDATA%\Roblox\Versions\*\ClientSettings`. |
| Launch fails on Linux | Check `flatpak info org.vinegarhq.Sober`; Rexio's message says whether Flatpak, Sober or the handler is missing. |
| Anything else | **Help → Open Log File** (secrets are redacted). |

Data lives in Electron's per-user data directory (typically `~/.config/Rexio` on
Linux and `%APPDATA%\Rexio` on Windows): `accounts.json`, `games.json`, `history.json`, `stats.json`,
`app-settings.json`, `window-state.json`, `backups/`, `rexio.log`.

## FastFlag limitations

- **Linux**: edits Sober's `config.json`. Unknown fields Sober adds are
  preserved, including any comment header; a `.rexio-bak` copy is made on each save.
- **Windows**: `ClientAppSettings.json` lives in the newest Roblox version
  folder, which Roblox **replaces on every update** (your flags are lost), and
  Roblox only honors an allowlist of flags. Sober's general settings don't exist
  on Windows, so the tab is named *Roblox Settings* and shows only FastFlags.
- Flag names may contain letters, digits and underscores; values are
  `true`/`false`, numbers, or text.

## Development

```bash
npm install          # also rebuilds native modules for Electron
npm start
npm run check        # syntax, IPC/preload parity, HTML ids, unsafe-sink scan
npm test             # node:test, no extra dependencies
npm run verify       # both
```

Tests cover account/game/history/backup storage and corruption recovery, backup crypto, the Roblox
request layer (timeouts, rate limits, malformed responses), URI generation,
FastFlag validation and both platform config writers. They run without Electron.

## Building installers

```bash
npm run dist       # Linux .deb  → dist/Rexio-<version>-linux-amd64.deb
npm run dist:win   # Windows NSIS → dist/Rexio-<version>-win-x64.exe
```

The Windows icon is `build/icon.ico` (multi-resolution, generated from
`renderer/icon.png`). Installers are unsigned.

## Releasing

1. Bump the version: `npm version patch` (or `minor` / `major`). This commits and tags `vX.Y.Z`.
2. `git push --follow-tags`

`.github/workflows/release.yml` then: verifies the tag equals the `package.json`
version and runs `npm run verify`; builds the `.deb` (Ubuntu) and `.exe`
(Windows) with `npm ci`; and finally a single job creates the GitHub release with
both installers plus the `latest*.yml` / `.blockmap` files the updater needs.
`ci.yml` runs `npm run verify` on Ubuntu and Windows for every push and PR.

## Auto-updates

Installed (packaged) builds check GitHub Releases for `itsnexoria/rexio` at
startup, and you can check manually from the menu or App Settings. Updates
download in the background and install on quit. Development builds never
update. On Linux, `.deb` updates may prompt for administrator rights.

## Known limitations

- Linux launching assumes Sober; Grapejuice/raw Wine setups aren't supported.
- Fonts are loaded from Google Fonts; offline, the UI falls back to system fonts.
- Installers aren't code-signed, so Windows SmartScreen may warn.

## License

No license file is included yet — add one before publishing.
