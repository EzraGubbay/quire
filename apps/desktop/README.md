# desktop

The Quire desktop shell: an Electron app whose main window loads the Pi-hosted Quire
(`https://quire.ezragubbay.com`) over a **persistent** session, so you sign in to GitHub once and it
sticks across launches. It's a thin wrapper — nothing about the web app or the Pi changes.

Its reason to exist is the one thing a web page can't do: host an **embedded Lemida sign-in** whose
session cookies the app can read and reuse for headless course-file sync. That engine lands in
`src/engine` (Workstream C); this package is currently just the shell plus the wiring points for it
(`signInToLemida()` IPC, the **Lemida → Sign in to Lemida…** menu item, and a `lemida:status` channel).

## Develop

```bash
pnpm --filter desktop dev     # compiles TS to dist/ and launches Electron
```

The first launch may download the Electron binary (allowed via `onlyBuiltDependencies` in
`pnpm-workspace.yaml`).

## Configure which Quire it loads

Resolution order: `QUIRE_URL` env → `<userData>/config.json` → the Pi default. On first run the resolved
value is written to `config.json` so there's a file to edit. On macOS that's:

```
~/Library/Application Support/desktop/config.json
```

That folder (`app.getPath('userData')`) is shared by the installed app and `pnpm --filter desktop dev`. It holds:

- `config.json`: `quireUrl`, and `autoSyncMinutes` (minutes between automatic Lemida syncs while signed in,
  default 120, `0` disables; env `LEMIDA_AUTO_SYNC_MINUTES` overrides)
- `lemida-cookies.enc`: the Moodle session cookie, encrypted with the Keychain, mode 0600
- `lemida-credentials.enc`: the Lemida credential vault (Keychain-encrypted)
- `lemida-seen.json`: which Lemida files were already pulled
- `passkey-browser/`: the browser profile used only by **Sign in with passkey / Touch ID** (see below), mode 0700; dev builds use `passkey-browser-dev/` instead so each build's start-up sweep only touches its own browser

To test against a throwaway profile (so your real Lemida session and cookie file are never touched), set
`QUIRE_USER_DATA_DIR` to an empty folder:

```bash
QUIRE_USER_DATA_DIR=$(mktemp -d) pnpm --filter desktop dev
```

```bash
QUIRE_URL=http://localhost:3000 pnpm --filter desktop dev   # point at a local stack instead
```

## Open links in the app (`quire://`)

The installed app handles `quire://` links: a link opens that page of Quire in the app's main window instead of
in a browser. The link is a Quire web address with `https://<your Quire host>` swapped for `quire://`:

| Web address | Desktop link |
|---|---|
| `https://<host>/courses/algebra/sessions/3?tab=notes` | `quire://courses/algebra/sessions/3?tab=notes` |
| `https://<host>/research/my-project` | `quire://research/my-project` |
| `https://<host>/` | `quire://` |

The page is always opened on the Quire the app is configured to load (`quireUrl` above), whatever wrote the link.
A link can come from any app or web page, so it may only name a page: links into `/api`, `/mcp`, `/research/mcp`
or `/_next` (also percent-encoded), links with `.` or `..` path segments, backslashes, tabs or newlines, and links
longer than 2048 characters are ignored. Encode spaces and other special characters as a web address would.

- **macOS:** the scheme is declared in the app bundle and claimed again at launch, so it works once the built app
  is installed and has been opened once. A link that starts the app opens its page as the first window.
- **One app at a time:** opening the app (or a link) while it runs focuses the running app instead of starting a
  second copy with a second Lemida engine.
- **Develop:** `pnpm --filter desktop dev` does not claim the scheme (it would register the bare Electron binary).
  To try a link in a dev run, pass it on the command line: `pnpm run build && npx electron . quire://courses`.
  The dev run shares `userData` with the installed app, so while the installed app is open a dev run hands over
  to it and quits; set `QUIRE_USER_DATA_DIR` (above) to run both.

## Sign in to Lemida with a passkey

The sign-in window's helper panel has a **Sign in with passkey / Touch ID** button, next to the password and
TOTP autofill (which still works as before). Microsoft's own "Use your face, fingerprint, PIN, or security key
instead" link cannot work inside the app: an unsigned Electron app has no Touch ID or iCloud Keychain passkey
access, and Electron has no screen for the phone (QR code) flow. So the button borrows an installed browser:

1. It opens Google Chrome (or Brave, if Chrome is missing) at the Lemida login page, on a profile that belongs
   to this app (`passkey-browser/` above). Your own browser profile is never opened or read.
2. You sign in there with whatever the browser offers: iCloud Keychain / Touch ID, a phone (QR code, needs
   Bluetooth on both devices), or a security key.
3. Once Lemida shows you as signed in, the app copies the Moodle session cookie (only that cookie) into its own
   Lemida session, closes the browser, and finishes the sign-in as usual.

If you click Microsoft's own fingerprint / security key option inside the sign-in window, the panel tells you it
cannot work there and points at the button.

The profile is kept between sign-ins, so the browser remembers a linked phone and any passkey you add to it.
A passkey saved only in your everyday browser profile is not visible there: use your phone or iCloud Keychain,
or add one more passkey to your account from this window. Delete the folder to reset it.

While the browser is open the app talks to it over the DevTools protocol on a port bound to 127.0.0.1 (picked by
the OS, closed with the browser, not reachable from the network or from a web page). The site can see that a
debugger is attached (`navigator.webdriver` is true): the app does not hide it, and does not type or click
anything for you. The browser is started through LaunchServices (`open -n`), so it is an ordinary Chrome with its
own Bluetooth and passkey permissions. `LEMIDA_PASSKEY_BROWSER` (a path to a Chromium executable) overrides which
browser is used.

The browser never outlives the sign-in: it is closed when the sign-in ends or the sign-in window is closed; if the
app itself crashes or is force-quit, a small watchdog closes it within a few seconds; and the app closes any
leftover when it next starts.

```bash
pnpm --filter desktop smoke:passkey   # local stand-in only; opens a browser window briefly
```

## Package (unsigned)

```bash
pnpm --filter desktop dist    # → release/*.dmg and *.zip, UNSIGNED
```

Unsigned builds: open the `.app` the first time via right-click → **Open** to get past Gatekeeper.
Signing, notarization, and auto-update are intentionally out of scope for this pass.

## Build layout

- `src/main.ts` — app entry: window, menu, external-link handling, Lemida IPC stub.
- `src/preload.ts` — the `window.quireDesktop` bridge (contextIsolation on, nodeIntegration off).
- `src/config.ts` — `QUIRE_URL` / `config.json` resolution.
- TypeScript compiles to **CommonJS** in `dist/` (`main` → `dist/main.js`).
