// Quire desktop shell. A thin native wrapper: the main window loads the Pi-hosted Quire over the
// default (persistent) session, so the GitHub/NextAuth sign-in is done once in-window and survives
// relaunches. Workstream C will add the Lemida engine (embedded sign-in + headless sync) in src/engine
// and wire it to `signInToLemida()` below.
import path from 'node:path';
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from 'electron';
import { loadConfig } from './config';
import { deepLinkFromArgv, deepLinkTarget, SCHEME } from './deeplink';
import { fillStep } from './engine/credential-bar';
import * as creds from './engine/credentials';
import { LemidaEngine } from './engine/engine';
import { signInWithPasskey, sweepPasskeyLeftovers } from './engine/lemida-session';

let mainWindow: BrowserWindow | null = null;
let credentialsWindow: BrowserWindow | null = null;
let engine: LemidaEngine | null = null;

/**
 * The main window, exposed for the Lemida engine (Workstream C) to push `lemida:status` updates to the
 * renderer via `getMainWindow()?.webContents.send('lemida:status', …)`.
 */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

// --- Lemida sign-in ---------------------------------------------------------------------------------
// Opens the embedded sign-in window (a visible BrowserWindow on the `persist:lemida` partition), lets
// you sign in by hand, captures the session, and reports status. Backed by the engine in src/engine.
async function signInToLemida(): Promise<{ ok: boolean; reason?: string }> {
  if (!engine) return { ok: false, reason: 'engine-not-ready' };
  return engine.signIn();
}

// --- Lemida credentials -----------------------------------------------------------------------------
// A small dialog to store the BIU username / password / TOTP setup key (encrypted in the Keychain via the
// `credentials` module). Opened from the Lemida menu and from the sign-in helper's "Edit credentials…" link.
function openCredentialsWindow(): void {
  if (credentialsWindow && !credentialsWindow.isDestroyed()) {
    credentialsWindow.focus();
    return;
  }
  credentialsWindow = new BrowserWindow({
    width: 460,
    height: 600,
    title: 'Lemida credentials',
    resizable: false,
    minimizable: false,
    // A child of the main window, which may be fullscreen: not fullscreenable, so macOS shows the dialog in that
    // Space as an auxiliary window instead of putting it into fullscreen.
    fullscreenable: false,
    parent: mainWindow ?? undefined,
    backgroundColor: '#1C1915',
    webPreferences: {
      preload: path.join(__dirname, 'ui/credentials-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void credentialsWindow.loadFile(path.join(__dirname, 'ui/credentials.html'));
  credentialsWindow.on('closed', () => {
    credentialsWindow = null;
  });
}

/** The main window, loading `startUrl` (a page on `quireUrl`, from a deep link) or Quire's home page. */
function createWindow(quireUrl: string, startUrl: string = quireUrl): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Quire',
    backgroundColor: '#1C1915',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // No `partition` here on purpose: the main window uses the default persistent session so the
      // NextAuth cookie is stored under userData and reused across launches.
    },
  });

  const quireOrigin = safeOrigin(quireUrl);

  // Popups / target=_blank / window.open: these are "open this elsewhere" links (a Lemida course page,
  // an external resource). Send them to the system browser. We deliberately do NOT intercept in-window
  // (will-navigate) cross-origin navigations, because the GitHub OAuth sign-in is a sequence of
  // top-level redirects (quire → github.com → callback) that MUST complete in this window to land the
  // session cookie in our session. Letting them run in-window is what makes the session-cookie auth work.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  void win.loadURL(startUrl);
  // Keep the origin check available to future code (engine link handling) without re-parsing.
  void quireOrigin;
  return win;
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Lemida',
      submenu: [
        {
          label: 'Sign in to Lemida…',
          click: () => {
            void signInToLemida();
          },
        },
        {
          label: 'Credentials…',
          click: () => openCredentialsWindow(),
        },
        { type: 'separator' },
        {
          // Opt-in (off by default). Only meaningful for the packaged app: a dev run would register Electron itself.
          label: 'Open Quire at Login',
          type: 'checkbox',
          checked: app.getLoginItemSettings().openAtLogin,
          enabled: app.isPackaged,
          click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
        },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// A throwaway profile for manual testing, so the real Lemida session and cookie file are never touched.
if (process.env.QUIRE_USER_DATA_DIR) app.setPath('userData', process.env.QUIRE_USER_DATA_DIR);

// --- quire:// deep links ----------------------------------------------------------------------------
// `quire://courses/x` opens `<quireUrl>/courses/x` in the main window (mapping and checks in ./deeplink).
// One app per profile: a second launch (how Windows and Linux deliver a link, on its command line) hands its
// link to the running app and quits, so there is never a second window or a second Lemida engine.
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) app.quit();

/** Quire's base URL once the config is loaded; until then a link waits in `pendingLink`. */
let readyQuireUrl: string | null = null;
let pendingLink: string | undefined = deepLinkFromArgv(process.argv);

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openDeepLink(link: string): void {
  if (!readyQuireUrl) {
    pendingLink = link;
    return;
  }
  const target = deepLinkTarget(link, readyQuireUrl);
  if (!target) {
    console.warn('[deeplink] ignored a link that is not a Quire page');
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow(readyQuireUrl);
    showMainWindow();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow(readyQuireUrl, target);
  else void mainWindow.loadURL(target);
  showMainWindow();
}

// macOS delivers links here, including the one that launched the app (that one arrives before `ready`).
app.on('open-url', (event, link) => {
  event.preventDefault();
  openDeepLink(link);
});

app.on('second-instance', (_event, argv) => {
  const link = deepLinkFromArgv(argv);
  if (link) {
    openDeepLink(link);
    return;
  }
  // Opening the app again with its window closed (macOS keeps the app running) brings the window back.
  if (readyQuireUrl && (!mainWindow || mainWindow.isDestroyed())) mainWindow = createWindow(readyQuireUrl);
  showMainWindow();
});

app.whenReady().then(() => {
  if (!isPrimary) return;
  // Only the packaged app claims the scheme: a dev run would register the bare Electron binary instead.
  // (A dev run still takes a link on its command line: `electron . quire://courses/x`.)
  if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
  const config = loadConfig();

  ipcMain.handle('lemida:sign-in', (_event: IpcMainInvokeEvent) => signInToLemida());

  // Credential vault + autofill. These channels are only reachable from our own trusted preloads (the sign-in
  // helper and the credentials dialog); the Pi-served main window's preload does not expose them.
  ipcMain.handle('lemida-creds:status', () => creds.status());
  ipcMain.handle('lemida-creds:save', (_e: IpcMainInvokeEvent, data: creds.CredInput) => creds.save(data));
  ipcMain.handle('lemida-creds:preview-totp', (_e: IpcMainInvokeEvent, secret: string) =>
    creds.previewCode(secret),
  );
  ipcMain.handle('lemida-creds:current-totp', () => creds.currentCode());
  ipcMain.handle('lemida-creds:open-settings', () => openCredentialsWindow());
  ipcMain.handle(
    'lemida-fill',
    (_e: IpcMainInvokeEvent, { field }: { field: Parameters<typeof fillStep>[0] }) => fillStep(field),
  );
  // The helper panel's "Sign in with passkey / Touch ID": hands the sign-in to an installed browser. Does nothing
  // unless a sign-in window is open.
  ipcMain.handle('lemida-passkey:start', () => signInWithPasskey());
  // A previous run that crashed or was force-quit mid-sign-in may have left its hand-off browser open.
  void sweepPasskeyLeftovers();

  buildMenu();
  readyQuireUrl = config.quireUrl;
  const startLink = pendingLink;
  pendingLink = undefined;
  const startUrl = startLink ? deepLinkTarget(startLink, config.quireUrl) : null;
  mainWindow = createWindow(config.quireUrl, startUrl ?? config.quireUrl);

  // The Lemida engine: polls the Pi for panel-queued commands and runs the embedded sign-in / sync.
  // It pushes status to the renderer via `lemida:status` (the preload exposes onLemidaStatus()).
  engine = new LemidaEngine({
    quireUrl: config.quireUrl,
    autoSyncMs: config.autoSyncMinutes * 60_000,
    emit: (status) => getMainWindow()?.webContents.send('lemida:status', status),
    getMainWindow,
  });
  void engine.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(config.quireUrl);
    }
  });
});

// Quit cleanup: hold the first before-quit until the engine has failed any in-flight command as `app_quit`
// (bounded to ~1.5 s), then quit for real. The flag lets the second before-quit through.
let quitCleanupDone = false;
app.on('before-quit', (event) => {
  if (quitCleanupDone || !engine || !engine.hasCommandInFlight()) {
    engine?.stop();
    return;
  }
  quitCleanupDone = true;
  event.preventDefault();
  void engine.shutdown().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
