const { app, BrowserWindow, ipcMain, session, shell, Tray, Menu, Notification, nativeImage, nativeTheme, clipboard, dialog } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const store = require('./accountStore');
const roblox = require('./roblox');
const backup = require('./backup');
const autoBackup = require('./autoBackup');
const appSettings = require('./appSettings');
const logger = require('./logger');
const notices = require('./notices');
const args = require('./ipcArgs');
const { writeFileAtomic } = require('./atomicFile');
const { isSafeExternalUrl } = require('./urlPolicy');
const gameStore = require('./gameStore');
const historyStore = require('./historyStore');
const flagsLib = require('./flags');
const { buildOverview, sortFriends } = require('./friends');
const { parsePlaceInput } = require('./places');
const statsStore = require('./statsStore');
const { parseCookieText } = require('./cookieImport');
const { buildTrayModel } = require('./trayMenu');
const { createWindowState } = require('./windowState');

const IS_WINDOWS = process.platform === 'win32';
const platformConfig = IS_WINDOWS ? require('./windowsConfig') : require('./soberConfig');

const APP_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const APP_URL_PREFIX = require('url').pathToFileURL(path.join(__dirname, '..', 'renderer')).href;
const iconPath = path.join(__dirname, '..', 'renderer', 'icon.png');

const PRESENCE_POLL_MS = 3 * 60 * 1000;
const PRESENCE_MIN_GAP_MS = 20 * 1000;
const STATUS_TTL_MS = 10 * 60 * 1000;
const AVATAR_TTL_MS = 60 * 60 * 1000;
const ICON_TTL_MS = 6 * 60 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const BACKUP_CHECK_MS = 60 * 60 * 1000;
const LOGIN_NAV_HOSTS = ['roblox.com', 'arkoselabs.com', 'recaptcha.net', 'google.com', 'gstatic.com', 'apple.com'];

let mainWindow = null;
let loginWindow = null;
let tray = null;
let isQuitting = false;
let isLoggingIn = false;
let presenceTimer = null;
let backupTimer = null;
let lastBackupResult = null;
const launching = new Set();

const userDir = () => app.getPath('userData');
const backupsDir = () => path.join(userDir(), 'backups');
const windowState = createWindowState({ getDir: userDir });

// Roblox/Sober/Electron error text can echo URLs or tokens — scrub before showing or logging.
const safeMsg = (e) => logger.redact(e && e.message ? e.message : String(e)).slice(0, 400);

function notify(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body: logger.redact(body) });
    if (onClick) n.on('click', () => { try { onClick(); } catch { /* best effort */ } });
    n.show();
  } catch { /* notifications are best effort */ }
}

const safeWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined);

function sendToRenderer(channel, payload) {
  const w = safeWindow();
  if (w && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

function isNewer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

async function checkForUpdates() {
  if (!app.isPackaged) return { ok: false, error: 'Updates only run in installed (packaged) builds.' };
  try {
    const { autoUpdater } = require('electron-updater');
    const result = await autoUpdater.checkForUpdates();
    const version = result?.updateInfo?.version || null;
    return { ok: true, version: version && isNewer(version, app.getVersion()) ? version : null };
  } catch (e) {
    logger.error('update check: ' + e.message);
    return { ok: false, error: `Couldn't check for updates: ${safeMsg(e)}` };
  }
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.on('error', (e) => logger.error('auto-updater: ' + e.message));
  autoUpdater.on('update-downloaded', (info) => notify('Rexio update ready', `Version ${info.version} will be installed when you quit Rexio.`));
  autoUpdater.checkForUpdatesAndNotify().catch((e) => logger.error('startup update check: ' + e.message));
}

// ---------------------------------------------------------------------------
// Menu / windows / tray
// ---------------------------------------------------------------------------

function buildAppMenu() {
  const devItems = app.isPackaged ? [] : [{ role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' }, { role: 'toggleDevTools' }, { type: 'separator' }];
  const go = (view) => () => { showMainWindow(); sendToRenderer('menu:goto', view); };
  const template = [
    {
      label: 'Rexio',
      submenu: [
        {
          label: 'About Rexio',
          click: () => {
            showMainWindow();
            dialog.showMessageBox(safeWindow(), { type: 'info', title: 'About Rexio', message: 'Rexio', detail: `Version ${app.getVersion()}\n\nA Roblox account manager for Linux and Windows.` });
          },
        },
        {
          label: 'Check for Updates…',
          click: async () => {
            showMainWindow();
            const r = await checkForUpdates();
            dialog.showMessageBox(safeWindow(), {
              type: r.ok ? 'info' : 'error',
              message: !r.ok ? r.error : r.version ? `Update available: v${r.version} (downloading in the background)` : "You're up to date.",
            });
          },
        },
        { type: 'separator' },
        { label: 'Command Palette…', accelerator: 'CmdOrCtrl+K', click: () => { showMainWindow(); sendToRenderer('menu:palette'); } },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: go('settings') },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    {
      label: 'Accounts',
      submenu: [
        { label: 'Add Account…', accelerator: 'CmdOrCtrl+N', click: () => sendToRenderer('menu:add-account') },
        { label: 'Refresh', accelerator: 'CmdOrCtrl+R', click: () => sendToRenderer('menu:refresh') },
        { type: 'separator' },
        { label: 'List View', click: () => sendToRenderer('menu:view-mode', 'list') },
        { label: 'Grid View', click: () => sendToRenderer('menu:view-mode', 'grid') },
      ],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'Accounts', accelerator: 'CmdOrCtrl+1', click: go('accounts') },
        { label: 'Games', accelerator: 'CmdOrCtrl+2', click: go('games') },
        { label: 'Friends', accelerator: 'CmdOrCtrl+3', click: go('friends') },
        { label: 'Activity', accelerator: 'CmdOrCtrl+4', click: go('activity') },
        { label: 'Stats', accelerator: 'CmdOrCtrl+5', click: go('stats') },
        { label: 'Client Settings', accelerator: 'CmdOrCtrl+6', click: go('platform') },
        { label: 'App Settings', accelerator: 'CmdOrCtrl+7', click: go('app') },
      ],
    },
    { label: 'View', submenu: [...devItems, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    {
      label: 'Help',
      submenu: [
        { label: 'Open Log File', click: () => shell.openPath(logger.path()) },
        { label: 'GitHub Repository', click: () => shell.openExternal('https://github.com/itsnexoria/rexio') },
        { label: 'Report an Issue', click: () => shell.openExternal('https://github.com/itsnexoria/rexio/issues') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function denyPermissions(ses) {
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
}

const BG = { dark: '#0e0e12', light: '#f4f4f7' };
const effectiveTheme = () => {
  const t = appSettings.get('theme');
  return t === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : t;
};

function createMainWindow({ show = true } = {}) {
  const ws = windowState.load();
  mainWindow = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(ws.x !== undefined ? { x: ws.x, y: ws.y } : {}),
    minWidth: 760,
    minHeight: 520,
    show,
    title: 'Rexio',
    icon: iconPath,
    backgroundColor: BG[effectiveTheme()],
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  if (ws.maximized) mainWindow.maximize();
  const wc = mainWindow.webContents;
  wc.loadFile(APP_HTML);
  mainWindow.setMenuBarVisibility(false);

  // The UI is a single local page: it can never navigate anywhere or open new windows.
  wc.on('will-navigate', (e, url) => { if (!url.startsWith(APP_URL_PREFIX)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.on('render-process-gone', (_e, details) => {
    logger.error(`renderer process gone: ${details.reason}`);
    if (details.reason !== 'clean-exit' && safeWindow()) safeWindow().reload();
  });

  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('close', (e) => {
    try {
      const b = mainWindow.getNormalBounds();
      windowState.save({ ...b, maximized: mainWindow.isMaximized() });
    } catch { /* cosmetic */ }
    if (isLoggingIn && !isQuitting) {
      e.preventDefault();
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'warning', buttons: ['Cancel', 'Close anyway'], defaultId: 0, cancelId: 0,
        message: 'A login is in progress', detail: 'Closing now will interrupt adding this account.',
      });
      if (choice !== 1) return;
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.destroy();
      isLoggingIn = false;
    }
    if (!isQuitting && appSettings.get('minimizeToTray') && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function showMainWindow() {
  if (!safeWindow()) createMainWindow();
  else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }));
    tray.setToolTip('Rexio');
    tray.on('click', () => showMainWindow());
    tray.on('destroyed', () => { tray = null; });
    refreshTray();
  } catch (e) {
    logger.error('createTray: ' + e.message);
    tray = null;
  }
}

function destroyTray() {
  if (!tray) return;
  try { tray.destroy(); } catch (e) { logger.error('destroyTray: ' + e.message); }
  tray = null;
}

let trayRebuilds = 0;

// The native tray icon can become invalid outside our control (desktop panel
// restarts on some Linux setups) — self-heal instead of throwing.
function refreshTray() {
  if (!tray) return;
  try {
    const expired = new Set(store.listAccounts().filter((a) => enrich.status.get(a.userId)?.cookieValid === false).map((a) => a.userId));
    const toTemplate = (m) => {
      if (m.kind === 'separator') return { type: 'separator' };
      if (m.kind === 'note') return { label: m.label, enabled: false };
      if (m.kind === 'submenu') return { label: m.label, submenu: m.items.map(toTemplate) };
      return { label: m.label, enabled: m.enabled, click: () => launchAccount(m.userId).catch((e) => notify('Rexio', `Launch failed: ${safeMsg(e)}`)) };
    };
    const accountItems = buildTrayModel(store.listAccounts(), enrich.presence, { expired }).map(toTemplate);

    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Rexio', click: () => showMainWindow() },
      { type: 'separator' },
      ...accountItems,
      { type: 'separator' },
      { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
    ]));
    trayRebuilds = 0;
  } catch (e) {
    logger.error('refreshTray: ' + e.message);
    tray = null;
    if (appSettings.get('showTrayIcon') && trayRebuilds++ < 3) createTray();
  }
}

// ---------------------------------------------------------------------------
// Login window
// ---------------------------------------------------------------------------

const loginHostOk = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && LOGIN_NAV_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch { return false; }
};

// Resolves { cookie, info } once a valid Roblox session exists; rejects with
// code LOGIN_CANCELED if the window is closed. The promise can settle only once
// and every listener/timer is torn down when it does. The cookie is never logged.
function openLoginWindow({ title = 'Log in to Roblox' } = {}) {
  return new Promise((resolve, reject) => {
    if (loginWindow && !loginWindow.isDestroyed()) { loginWindow.focus(); reject(Object.assign(new Error('A login window is already open.'), { code: 'LOGIN_BUSY' })); return; }

    const loginSession = session.fromPartition(`login-${crypto.randomUUID()}`, { cache: false });
    denyPermissions(loginSession);
    const win = new BrowserWindow({
      width: 500, height: 700, parent: safeWindow(), title,
      webPreferences: { session: loginSession, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false },
    });
    loginWindow = win;
    const wc = win.webContents;

    let settled = false;
    let checking = false;
    let poll = null;
    let timeout = null;

    const cleanup = () => {
      clearInterval(poll);
      clearTimeout(timeout);
      loginSession.clearStorageData().catch(() => {});
      loginSession.clearCache().catch(() => {});
      if (loginWindow === win) loginWindow = null;
      if (!win.isDestroyed()) win.destroy();
    };
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };

    const check = async () => {
      if (settled || checking || win.isDestroyed()) return;
      checking = true;
      try {
        const cookies = await loginSession.cookies.get({ name: '.ROBLOSECURITY' });
        const c = cookies.find((k) => /(^|\.)roblox\.com$/.test(k.domain.replace(/^\./, '')) && k.value);
        if (c) {
          try {
            const info = await roblox.getUserInfo(c.value);
            settle(resolve, { cookie: c.value, info });
          } catch (e) {
            // A cookie can appear before the session is fully valid (e.g. pending 2-step verification): keep waiting.
            if (e.kind !== 'auth') logger.error(`login verification: ${safeMsg(e)}`);
          }
        }
      } catch (e) {
        logger.error(`login cookie read: ${safeMsg(e)}`);
      } finally {
        checking = false;
      }
    };

    wc.setWindowOpenHandler(({ url }) => {
      if (loginHostOk(url)) wc.loadURL(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => { if (!loginHostOk(url)) e.preventDefault(); });
    wc.on('will-redirect', (e, url) => { if (!loginHostOk(url)) e.preventDefault(); });
    wc.on('did-navigate', check);
    wc.on('did-navigate-in-page', check);
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) logger.error(`login page failed to load: ${desc} (${code})`);
    });
    win.on('closed', () => settle(reject, Object.assign(new Error('Login was cancelled.'), { code: 'LOGIN_CANCELED' })));

    poll = setInterval(check, 1500); // the cookie can be set without a navigation event
    timeout = setTimeout(() => settle(reject, Object.assign(new Error('Login timed out after 10 minutes.'), { code: 'LOGIN_TIMEOUT' })), LOGIN_TIMEOUT_MS);
    wc.loadURL('https://www.roblox.com/login').catch((e) => {
      settle(reject, Object.assign(new Error(`Couldn't load the Roblox login page (${safeMsg(e)}). Check your internet connection.`), { code: 'LOGIN_LOAD' }));
    });
  });
}

// ---------------------------------------------------------------------------
// Launching
// ---------------------------------------------------------------------------

// Linux: spawn Sober directly so a crash can be reported instead of failing silently.
// Windows: the Roblox installer registers roblox-player:, so hand the URI to the OS.
function launchRobloxClient(uri) {
  if (IS_WINDOWS) {
    return shell.openExternal(uri).then(() => ({ method: 'protocol' }), (e) => {
      throw new Error(`Windows couldn't open the Roblox launcher — is Roblox installed? (${safeMsg(e)})`);
    });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const useHandler = (why) => {
      if (settled) return;
      settled = true;
      logger.info(`flatpak launch unavailable (${why}); trying the roblox-player: handler`);
      shell.openExternal(uri).then(() => resolve({ method: 'protocol' }), (e) => {
        reject(new Error(`Couldn't start Sober: flatpak wasn't found on PATH and no roblox-player: handler is registered (${safeMsg(e)}). Install Sober via Flatpak.`));
      });
    };

    let child;
    try {
      child = spawn('flatpak', ['run', 'org.vinegarhq.Sober', uri], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      useHandler(e.message);
      return;
    }
    let stderr = '';
    child.stderr.on('data', (d) => { if (stderr.length < 8192) stderr += d.toString(); });
    child.once('error', (e) => useHandler(e.code || e.message)); // e.g. flatpak not on PATH
    child.once('spawn', () => { if (!settled) { settled = true; resolve({ method: 'flatpak' }); } });
    child.on('exit', (code) => {
      if (code === 0 || code === null) return;
      const clean = logger.redact(stderr.trim());
      if (/already running/i.test(clean)) { notify('Sober', 'Sober is already running.'); return; }
      if (/not installed|no such ref|not found/i.test(clean)) { notify('Sober not installed', "Sober (org.vinegarhq.Sober) isn't installed via Flatpak."); return; }
      logger.error(`Sober exited ${code}: ${clean}`);
      notify('Sober crashed', clean.split('\n').filter(Boolean).slice(-1)[0] || `Exited with code ${code}`);
    });
  });
}

function placeLabel(placeId) {
  if (!placeId) return null;
  const saved = gameStore.list().find((g) => g.placeId === placeId);
  return saved?.name || enrich.placeNames.get(placeId) || null;
}

function recordLaunch(account, placeId, error, label = null) {
  try {
    historyStore.add({
      userId: account.userId, username: account.username, displayName: account.displayName,
      placeId: placeId || null, placeName: label || placeLabel(placeId), ok: !error, error: error ? safeMsg(error) : null,
    });
    sendToRenderer('history:update');
  } catch (e) { logger.error('history: ' + e.message); }
  try {
    statsStore.recordLaunch({ userId: account.userId, placeId: placeId || null, placeName: placeLabel(placeId), ok: !error });
  } catch (e) { logger.error('stats: ' + e.message); }
}

async function launchAccount(userId, { joinLastGame = false, placeId: wantedPlace = null, followUserId = null, followName = '' } = {}) {
  userId = args.userId(userId);
  if (!store.hasAccount(userId)) throw new Error('That account no longer exists.');
  if (launching.has(userId)) throw new Error('This account is already launching.');
  launching.add(userId);
  const account = store.listAccounts().find((a) => a.userId === userId);
  const placeId = wantedPlace ? args.placeId(wantedPlace) : (joinLastGame && account?.lastPlace?.placeId) || null;
  try {
    const cookie = store.getCookie(userId);
    let ticket;
    try {
      ticket = await roblox.getAuthTicket(cookie);
    } catch (err) {
      if (err.kind === 'auth') {
        enrich.status.set(userId, { cookieValid: false, cookieError: err.message, robux: null, at: Date.now() });
        sendToRenderer('accounts:update', { accounts: snapshotAccounts(), refreshing: false, error: null });
      } else {
        logger.error(`launchAccount(${userId}): ${err.message}`);
      }
      throw err;
    }

    await launchRobloxClient(
      followUserId ? roblox.buildFollowUserUri(ticket, followUserId)
        : placeId ? roblox.buildJoinPlaceUri(ticket, placeId) : roblox.buildLaunchUri(ticket),
    );

    store.setLastLaunched(userId, Date.now());
    if (placeId && gameStore.has(placeId)) { gameStore.markPlayed(placeId); sendToRenderer('games:update', { games: snapshotGames() }); }
    recordLaunch(account, placeId, null, followUserId ? `${followName || 'a friend'}'s server` : null);
    refreshTray();
  } catch (e) {
    if (account) recordLaunch(account, placeId, e, followUserId ? `${followName || 'a friend'}'s server` : null);
    throw e;
  } finally {
    launching.delete(userId);
  }
}

// ---------------------------------------------------------------------------
// Account enrichment (avatars / presence / cookie status). Cached, deduplicated,
// and pushed to the renderer so listing accounts never waits on the network.
// ---------------------------------------------------------------------------

const enrich = {
  avatars: new Map(), avatarAt: new Map(), presence: {}, presenceAt: 0,
  placeNames: new Map(), status: new Map(), inFlight: null, again: false, lastError: null,
  gameIcons: new Map(), gameIconAt: new Map(),
};

function snapshotAccounts() {
  const showRobux = appSettings.get('showRobux');
  return store.listAccounts().map((a) => {
    const st = enrich.status.get(a.userId);
    return {
      ...a,
      avatarUrl: enrich.avatars.get(a.userId) || null,
      presence: enrich.presence[a.userId] || null,
      lastPlaceName: a.lastPlace ? enrich.placeNames.get(a.lastPlace.placeId) || null : null,
      cookieValid: st ? st.cookieValid : null,
      cookieError: st ? st.cookieError : null,
      robux: showRobux && st && typeof st.robux === 'number' ? st.robux : null,
    };
  });
}

// Any saved account whose session isn't known to be dead; used for lookups that need a login.
function anyCookie() {
  for (const a of store.listAccounts()) {
    if (enrich.status.get(a.userId)?.cookieValid === false) continue;
    try { return store.getCookie(a.userId); } catch { /* try the next one */ }
  }
  return null;
}

function snapshotGames() {
  return gameStore.list().map((g) => ({ ...g, iconUrl: enrich.gameIcons.get(g.placeId) || null }));
}

let iconsInFlight = null;
function refreshGameIcons() {
  if (iconsInFlight) return iconsInFlight;
  const now = Date.now();
  const need = gameStore.list().map((g) => g.placeId).filter((id) => !enrich.gameIcons.has(id) || now - (enrich.gameIconAt.get(id) || 0) > ICON_TTL_MS);
  if (!need.length) return Promise.resolve();
  iconsInFlight = roblox.getGameIcons(need)
    .then((m) => { Object.entries(m).forEach(([id, url]) => { enrich.gameIcons.set(Number(id), url); enrich.gameIconAt.set(Number(id), Date.now()); }); })
    .catch((e) => logger.error('game icons: ' + safeMsg(e)))
    .finally(() => { iconsInFlight = null; sendToRenderer('games:update', { games: snapshotGames() }); });
  return iconsInFlight;
}

function summarizeErrors(errors) {
  if (!errors.length) return null;
  return (errors.find((e) => e.kind === 'ratelimit') || errors.find((e) => e.kind === 'network') || errors[0]).message;
}

async function doRefresh(force) {
  const accounts = store.listAccounts();
  const errors = [];
  const note = (e) => { if (e) errors.push(e); logger.error('refresh: ' + safeMsg(e)); };
  const now = Date.now();

  if (!accounts.length) {
    enrich.presence = {};
  } else {
    const ids = accounts.map((a) => a.userId);

    const needAvatars = ids.filter((id) => force || !enrich.avatars.has(id) || now - (enrich.avatarAt.get(id) || 0) > AVATAR_TTL_MS);
    if (needAvatars.length) {
      try {
        const m = await roblox.getAvatarHeadshots(needAvatars);
        needAvatars.forEach((id) => { if (m[id]) { enrich.avatars.set(id, m[id]); enrich.avatarAt.set(id, Date.now()); } });
      } catch (e) { note(e); }
    }

    if (force || now - enrich.presenceAt > PRESENCE_MIN_GAP_MS) {
      for (const a of accounts.slice(0, 3)) { // if the first cookie is expired, try the next
        let cookie;
        try { cookie = store.getCookie(a.userId); } catch { continue; }
        try {
          enrich.presence = await roblox.getPresence(cookie, ids, { background: true });
          enrich.presenceAt = Date.now();
          break;
        } catch (e) {
          note(e);
          if (e.kind === 'ratelimit' || e.kind === 'network') break;
        }
      }
    }

    const showRobux = appSettings.get('showRobux');
    const stale = accounts.filter((a) => {
      const st = enrich.status.get(a.userId);
      return force || !st || now - st.at > STATUS_TTL_MS || (showRobux && st.cookieValid && st.robux == null);
    });
    for (let i = 0; i < stale.length; i += 4) {
      await Promise.all(stale.slice(i, i + 4).map(async (a) => {
        let cookie;
        try { cookie = store.getCookie(a.userId); } catch (e) {
          enrich.status.set(a.userId, { cookieValid: false, cookieError: e.message, robux: null, at: Date.now() });
          return;
        }
        let valid = true;
        try { await roblox.getUserInfo(cookie, { background: true }); } catch (e) {
          if (e.kind === 'auth') valid = false;
          else { note(e); return; } // unknown state: keep whatever we knew before
        }
        let robux = null;
        if (valid && showRobux) { try { robux = await roblox.getRobuxBalance(cookie, { background: true }); } catch (e) { note(e); } }
        if (typeof robux === 'number') { try { statsStore.recordRobux(a.userId, robux); } catch (e) { logger.error('stats: ' + e.message); } }
        enrich.status.set(a.userId, { cookieValid: valid, cookieError: valid ? null : 'Session expired — please log in again.', robux, at: Date.now() });
      }));
    }

    // Remember where each account currently is so "Join last game" has a target.
    const placeIds = new Set();
    accounts.forEach((a) => {
      const p = enrich.presence[a.userId];
      const placeId = p && p.userPresenceType === 2 ? p.placeId || p.rootPlaceId : null;
      if (placeId) {
        placeIds.add(placeId);
        if (a.lastPlace?.placeId !== placeId) store.setLastPlace(a.userId, { placeId, at: Date.now() });
      }
      if (a.lastPlace?.placeId) placeIds.add(a.lastPlace.placeId);
    });
    const missing = [...placeIds].filter((id) => !enrich.placeNames.has(id));
    if (missing.length) {
      try {
        const names = await roblox.getPlaceNames(missing, anyCookie());
        Object.entries(names).forEach(([id, n]) => enrich.placeNames.set(Number(id), n));
      } catch (e) { note(e); }
    }
  }
  enrich.lastError = summarizeErrors(errors);
}

// ---- session expiry alerts ----
// One notification per newly-expired account (batched), only while the window isn't in front of you.
const expiryNotified = new Set();
function checkExpiryAlerts() {
  try {
    const expired = store.listAccounts().filter((a) => enrich.status.get(a.userId)?.cookieValid === false);
    const ids = new Set(expired.map((a) => a.userId));
    [...expiryNotified].forEach((id) => { if (!ids.has(id)) expiryNotified.delete(id); }); // logged back in -> may alert again later
    const fresh = expired.filter((a) => !expiryNotified.has(a.userId));
    fresh.forEach((a) => expiryNotified.add(a.userId));
    if (!fresh.length || !appSettings.get('notifyExpiry')) return;
    const w = safeWindow();
    if (w && w.isVisible() && !w.isMinimized() && w.isFocused()) return; // you're looking at the banner already
    const names = fresh.slice(0, 3).map((a) => a.displayName || a.username).join(', ') + (fresh.length > 3 ? `, +${fresh.length - 3} more` : '');
    notify(
      fresh.length === 1 ? 'Roblox session expired' : `${fresh.length} Roblox sessions expired`,
      fresh.length === 1 ? `${names} needs to log in again. Open Rexio and choose “Log in again”.` : `${names} need to log in again. Open Rexio to fix them.`,
      () => { showMainWindow(); sendToRenderer('menu:goto', 'accounts'); },
    );
  } catch (e) { logger.error('expiry alert: ' + safeMsg(e)); }
}

// ---- rate limits: tell the UI, and retry automatically once the limit lifts ----
let rateTimer = null;
function watchRateLimit() {
  roblox.onRateLimit((until) => {
    sendToRenderer('ratelimit:update', { until });
    clearTimeout(rateTimer);
    rateTimer = setTimeout(() => {
      sendToRenderer('ratelimit:update', { until: null });
      if (!isQuitting && store.listAccounts().length) refreshAccounts();
    }, Math.max(0, until - Date.now()) + 500);
  });
}

// For user-initiated, multi-step work (friends, bulk import): wait out a 429 (within a total
// budget) and try again instead of failing. Background refreshes don't use this; they reschedule.
async function retryOnRateLimit(fn, budget) {
  for (;;) {
    try { return await fn(); } catch (e) {
      if (e.kind !== 'ratelimit') throw e;
      const wait = Math.min(e.retryAfterMs || 5000, 60000) + 300;
      if (wait > budget.ms) throw e;
      budget.ms -= wait;
      await sleepMs(wait);
    }
  }
}

function refreshAccounts({ force = false } = {}) {
  if (enrich.inFlight) {
    if (force) enrich.again = true;
    return enrich.inFlight;
  }
  enrich.inFlight = doRefresh(force)
    .catch((e) => logger.error('account refresh: ' + safeMsg(e)))
    .finally(() => {
      enrich.inFlight = null;
      sendToRenderer('accounts:update', { accounts: snapshotAccounts(), refreshing: false, error: enrich.lastError });
      checkExpiryAlerts();
      refreshTray();
      if (enrich.again) { enrich.again = false; refreshAccounts({ force: true }); }
    });
  return enrich.inFlight;
}

// Self-rescheduling (never setInterval) so a slow refresh can't overlap the next one.
function startPresencePolling() {
  const tick = async () => {
    try { if (store.listAccounts().length) await refreshAccounts(); } catch (e) { logger.error('presence poll: ' + safeMsg(e)); }
    if (!isQuitting) presenceTimer = setTimeout(tick, PRESENCE_POLL_MS);
  };
  presenceTimer = setTimeout(tick, 5000);
}

// ---------------------------------------------------------------------------
// Friends overview. Kept in memory only (never written to disk), cached for a few
// minutes and deduplicated so tab switching can't hammer Roblox.
// ---------------------------------------------------------------------------

const FRIENDS_TTL_MS = 5 * 60 * 1000;
const friendsCache = { at: 0, data: null, inFlight: null };
const invalidateFriends = () => { friendsCache.data = null; friendsCache.at = 0; };

async function buildFriendsOverview() {
  const accounts = store.listAccounts();
  const lists = new Map();
  const errors = [];
  const skipped = [];
  const budget = { ms: 90000 };   // total time we're willing to spend waiting out rate limits
  let presenceCookie = null;
  let first = true;

  for (const a of accounts) {
    if (enrich.status.get(a.userId)?.cookieValid === false) { skipped.push(a.userId); continue; }
    let cookie;
    try { cookie = store.getCookie(a.userId); } catch (e) { errors.push({ userId: a.userId, error: safeMsg(e), kind: 'client' }); continue; }
    if (!first) await sleepMs(500);                 // space accounts out; 7 in a burst trips Roblox's limiter
    first = false;
    try {
      lists.set(a.userId, await retryOnRateLimit(() => roblox.getFriends(cookie, a.userId), budget));
      presenceCookie = presenceCookie || cookie;
    } catch (e) {
      errors.push({ userId: a.userId, error: safeMsg(e), kind: e.kind });
      if (e.kind === 'auth') enrich.status.set(a.userId, { cookieValid: false, cookieError: e.message, robux: null, at: Date.now() });
      if (e.kind === 'ratelimit') break;
    }
  }

  const overview = buildOverview(accounts, lists);
  const ids = overview.friends.map((f) => f.userId);
  let presence = {};
  let avatars = {};
  if (presenceCookie && ids.length) {
    try { presence = await retryOnRateLimit(() => roblox.getPresence(presenceCookie, ids), budget); } catch (e) { errors.push({ userId: null, error: `Friend status: ${safeMsg(e)}`, kind: e.kind }); }
    try { avatars = await retryOnRateLimit(() => roblox.getAvatarHeadshots(ids), budget); } catch (e) { logger.error('friend avatars: ' + safeMsg(e)); }
  }
  const friends = sortFriends(overview.friends.map((f) => {
    const p = presence[f.userId];
    return {
      ...f,
      avatarUrl: avatars[f.userId] || null,
      presence: p ? { userPresenceType: p.userPresenceType, lastLocation: p.lastLocation, placeId: p.placeId || p.rootPlaceId || null } : null,
    };
  }));
  checkExpiryAlerts();
  return { ...overview, friends, skipped, errors, at: Date.now() };
}

function loadFriends(force) {
  if (!force && friendsCache.data && Date.now() - friendsCache.at < FRIENDS_TTL_MS) return Promise.resolve(friendsCache.data);
  if (friendsCache.inFlight) return friendsCache.inFlight;
  friendsCache.inFlight = buildFriendsOverview()
    .then((data) => { friendsCache.data = data; friendsCache.at = Date.now(); return data; })
    .finally(() => { friendsCache.inFlight = null; });
  return friendsCache.inFlight;
}

// ---------------------------------------------------------------------------
// Automatic local backups
// ---------------------------------------------------------------------------

function runAutoBackup() {
  try {
    lastBackupResult = autoBackup.runBackup(store.rawFilePath(), backupsDir());
    if (lastBackupResult.status === 'written') logger.info(`auto-backup written: ${lastBackupResult.file}`);
  } catch (e) {
    lastBackupResult = { status: 'error', reason: safeMsg(e) };
    logger.error('auto-backup: ' + e.message);
  }
}

function scheduleBackups() {
  runAutoBackup();
  const tick = () => { runAutoBackup(); if (!isQuitting) backupTimer = setTimeout(tick, BACKUP_CHECK_MS); };
  backupTimer = setTimeout(tick, BACKUP_CHECK_MS);
}

// ---------------------------------------------------------------------------
// Linux autostart (Electron's login-item API is Windows/macOS only)
// ---------------------------------------------------------------------------

const autostartFile = () => path.join(os.homedir(), '.config', 'autostart', 'rexio.desktop');

function getAutoLaunch() {
  return IS_WINDOWS ? app.getLoginItemSettings().openAtLogin : fs.existsSync(autostartFile());
}

function setAutoLaunch(enabled) {
  if (IS_WINDOWS) {
    app.setLoginItemSettings({ openAtLogin: enabled, args: enabled ? ['--hidden'] : [] });
    return { ok: true };
  }
  if (!app.isPackaged) return { ok: false, error: 'Start-on-login only works in an installed build.' };
  try {
    if (enabled) {
      const exe = process.execPath.replace(/"/g, '\\"');
      writeFileAtomic(autostartFile(), `[Desktop Entry]\nType=Application\nName=Rexio\nExec="${exe}" --hidden\nIcon=rexio\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`);
    } else {
      fs.rmSync(autostartFile(), { force: true });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Couldn't update the autostart entry: ${safeMsg(e)}` };
  }
}

// ---------------------------------------------------------------------------
// IPC — every handler checks the sender and validates its arguments
// ---------------------------------------------------------------------------

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...a) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Untrusted IPC sender.');
    try {
      return await fn(...a);
    } catch (e) {
      if (!(e instanceof args.ArgError)) logger.error(`ipc ${channel}: ${e.stack || e.message}`);
      throw new Error(safeMsg(e));
    }
  });
}

// Wraps a handler so failures come back as { ok:false, error } instead of a rejected invoke.
function handleResult(channel, fn) {
  handle(channel, async (...a) => {
    try {
      return await fn(...a);
    } catch (e) {
      if (!(e instanceof args.ArgError) && !e.kind && !e.code) logger.error(`ipc ${channel}: ${e.stack || e.message}`);
      return { ok: false, error: safeMsg(e), code: e.code || null, kind: e.kind || null };
    }
  });
}

// ---- accounts ----
handle('accounts:list', () => {
  const accounts = snapshotAccounts();
  refreshAccounts();
  return { accounts, refreshing: Boolean(enrich.inFlight) };
});

handle('accounts:refresh', () => { refreshAccounts({ force: true }); return true; });

handleResult('accounts:add', async () => {
  if (isLoggingIn) return { ok: false, error: 'A login is already in progress.' };
  isLoggingIn = true;
  try {
    const { cookie, info } = await openLoginWindow();
    store.addAccount({ userId: info.id, username: info.name, displayName: info.displayName, cookie });
    enrich.status.delete(info.id);
    invalidateFriends();
    refreshAccounts({ force: true });
    return { ok: true, accounts: snapshotAccounts(), username: info.name };
  } catch (e) {
    if (e.code === 'LOGIN_CANCELED') return { ok: false, canceled: true };
    throw e;
  } finally {
    isLoggingIn = false;
    refreshTray();
  }
});

// ---- bulk import ------------------------------------------------------
// Each cookie is verified against Roblox before anything is saved. Cookies are never logged,
// returned or echoed: results carry only line numbers and usernames.
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function importCookies(cookies, rejected = 0) {
  const budget = { ms: 120000 };
  const results = [];
  let added = 0;
  let updated = 0;
  let failed = rejected;
  let stopped = null;
  for (let i = 0; i < cookies.length; i++) {
    try {
      const info = await retryOnRateLimit(() => roblox.getUserInfo(cookies[i]), budget);
      const existed = store.hasAccount(info.id);
      store.addAccount({ userId: info.id, username: info.name, displayName: info.displayName, cookie: cookies[i] });
      enrich.status.delete(info.id);
      results.push({ line: i + 1, ok: true, username: info.name, updated: existed });
      if (existed) updated += 1; else added += 1;
    } catch (e) {
      failed += 1;
      const reason = e.kind === 'auth' ? 'Not a valid logged-in session (expired, or not a .ROBLOSECURITY cookie).' : safeMsg(e);
      results.push({ line: i + 1, ok: false, error: reason });
      if (e.kind === 'ratelimit' || e.code === 'LIMIT') { stopped = reason; break; }
    }
    if (i < cookies.length - 1) await sleepMs(400);
  }
  invalidateFriends();
  refreshAccounts({ force: true });
  refreshTray();
  return { ok: true, added, updated, failed, rejected, stopped, results, accounts: snapshotAccounts() };
}

handleResult('accounts:importCookies', async (text) => {
  if (isLoggingIn) return { ok: false, error: 'A login is already in progress.' };
  const parsed = parseCookieText(args.string(text, { max: 1024 * 1024, name: 'Cookie list' }));
  if (!parsed.cookies.length) return { ok: false, error: 'No cookies found. Paste one .ROBLOSECURITY cookie per line.' };
  isLoggingIn = true;
  try { return { ...(await importCookies(parsed.cookies, parsed.rejected)), truncated: parsed.truncated }; } finally { isLoggingIn = false; }
});

handleResult('accounts:importCookieFile', async () => {
  if (isLoggingIn) return { ok: false, error: 'A login is already in progress.' };
  const { canceled, filePaths } = await dialog.showOpenDialog(safeWindow(), { title: 'Import cookies from a text file', filters: [{ name: 'Text', extensions: ['txt', 'csv', 'log'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  if (fs.statSync(filePaths[0]).size > 1024 * 1024) return { ok: false, error: 'That file is too large to be a cookie list.' };
  const parsed = parseCookieText(fs.readFileSync(filePaths[0], 'utf8'));
  if (!parsed.cookies.length) return { ok: false, error: 'No cookies found in that file.' };
  isLoggingIn = true;
  try { return { ...(await importCookies(parsed.cookies, parsed.rejected)), truncated: parsed.truncated }; } finally { isLoggingIn = false; }
});

// ---- stats ----
handle('app:getRateLimit', () => roblox.getRateLimit());
handle('stats:get', () => statsStore.summary());
handle('stats:reset', () => { statsStore.reset(); return statsStore.summary(); });

// Re-login for one expired account: same login window, but titled for that account, and the
// fresh cookie replaces the old one in place (group, favourite, note and history are kept).
// If the person signs in as someone else, that account is saved on its own and this one stays expired.
handleResult('accounts:relogin', async (userId) => {
  const id = args.userId(userId);
  const target = store.listAccounts().find((a) => a.userId === id);
  if (!target) return { ok: false, error: 'That account no longer exists.' };
  if (isLoggingIn) return { ok: false, error: 'A login is already in progress.' };
  isLoggingIn = true;
  try {
    const { cookie, info } = await openLoginWindow({ title: `Log in again as ${target.displayName} (@${target.username})` });
    store.addAccount({ userId: info.id, username: info.name, displayName: info.displayName, cookie });
    enrich.status.delete(info.id);
    invalidateFriends();
    refreshAccounts({ force: true });
    return { ok: true, accounts: snapshotAccounts(), username: info.name, matched: info.id === id, expected: target.username };
  } catch (e) {
    if (e.code === 'LOGIN_CANCELED') return { ok: false, canceled: true };
    throw e;
  } finally {
    isLoggingIn = false;
    refreshTray();
  }
});

handle('accounts:delete', (userId) => {
  const id = args.userId(userId);
  store.deleteAccount(id);
  invalidateFriends();
  [enrich.status, enrich.avatars, enrich.avatarAt].forEach((m) => m.delete(id));
  delete enrich.presence[id];
  historyStore.removeAccount(id);
  statsStore.removeAccount(id);
  refreshTray();
  return snapshotAccounts();
});

handle('accounts:reorder', (ids) => {
  store.reorderAccounts(args.userIdList(ids));
  refreshTray();
  return snapshotAccounts();
});

handle('accounts:setNote', (userId, note) => store.setNote(args.userId(userId), args.string(note, { max: 500, name: 'Note' })));
handle('accounts:setGroup', (userId, group) => store.setGroup(args.userId(userId), args.string(group, { max: 64, name: 'Group' })));
handle('accounts:setFavorite', (userId, favorite) => {
  const ok = store.setFavorite(args.userId(userId), args.bool(favorite, 'Favorite'));
  refreshTray();
  return ok;
});

handleResult('accounts:launch', async (userId, options) => {
  const o = options && typeof options === 'object' ? options : {};
  await launchAccount(userId, {
    joinLastGame: o.joinLastGame === true,
    placeId: o.placeId == null ? null : args.placeId(o.placeId),
    followUserId: o.followUserId == null ? null : args.userId(o.followUserId),
    followName: typeof o.followName === 'string' ? o.followName.slice(0, 64) : '',
  });
  return { ok: true };
});

handleResult('accounts:export', async (passphrase) => {
  args.string(passphrase, { min: 1, max: 1024, name: 'Passphrase' });
  const { canceled, filePath } = await dialog.showSaveDialog(safeWindow(), {
    title: 'Export Rexio accounts', defaultPath: 'rexio-accounts-backup.json', filters: [{ name: 'Rexio Backup', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const { records, skipped } = store.exportAll();
  if (!records.length) return { ok: false, error: skipped.length ? "None of your accounts could be decrypted on this machine, so there's nothing to export." : 'There are no accounts to export.' };
  writeFileAtomic(filePath, backup.encrypt(passphrase, JSON.stringify(records)), { mode: 0o600 });
  return { ok: true, filePath, count: records.length, skipped };
});

handleResult('accounts:import', async (passphrase) => {
  args.string(passphrase, { min: 1, max: 1024, name: 'Passphrase' });
  const { canceled, filePaths } = await dialog.showOpenDialog(safeWindow(), {
    title: 'Import Rexio accounts', filters: [{ name: 'Rexio Backup', extensions: ['json'] }], properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  if (fs.statSync(filePaths[0]).size > backup.MAX_FILE_BYTES) return { ok: false, error: 'That file is too large to be a Rexio backup.' };
  // decrypt → parse → validate everything → single atomic write. Any failure leaves accounts untouched.
  const plain = backup.decrypt(passphrase, fs.readFileSync(filePaths[0], 'utf8'));
  let records;
  try { records = JSON.parse(plain); } catch { return { ok: false, error: 'The backup decrypted but its contents are damaged. Nothing was imported.' }; }
  const result = store.importAll(records);
  refreshTray();
  refreshAccounts({ force: true });
  return { ok: true, ...result };
});

// ---- automatic backups ----
handle('backup:getInfo', () => ({ ...autoBackup.getInfo(backupsDir()), last: lastBackupResult }));
handle('backup:openFolder', async () => {
  fs.mkdirSync(backupsDir(), { recursive: true });
  const err = await shell.openPath(backupsDir());
  return err ? { ok: false, error: err } : { ok: true };
});

handleResult('backup:restoreLatest', async () => {
  const list = autoBackup.listBackups(backupsDir());
  if (!list.length) return { ok: false, error: 'There are no automatic backups yet.' };
  const newest = list[0];
  const { response } = await dialog.showMessageBox(safeWindow(), {
    type: 'warning', buttons: ['Cancel', 'Restore'], defaultId: 0, cancelId: 0,
    message: 'Restore accounts from the latest automatic backup?',
    detail: `Backup from ${new Date(newest.ts).toLocaleString()}. Your current accounts are replaced by it (a copy of the current file is kept in the backups folder).`,
  });
  if (response !== 1) return { ok: false, canceled: true };
  const r = store.restoreFromFile(newest.path, { keepCopyIn: backupsDir() });
  refreshTray();
  refreshAccounts({ force: true });
  return { ok: true, ...r, from: newest.file };
});

// ---- saved games ----
handle('games:list', () => {
  refreshGameIcons();
  return snapshotGames();
});

handleResult('games:add', async (input) => {
  const placeId = parsePlaceInput(args.string(input, { min: 1, max: 2048, name: 'Game link or id' }));
  if (!placeId) return { ok: false, error: 'Paste a roblox.com game link or a numeric place id.' };
  if (gameStore.has(placeId)) return { ok: false, error: 'That game is already in your list.' };
  let name = null;
  try { name = (await roblox.getPlaceNames([placeId], anyCookie()))[placeId] || null; } catch (e) {
    if (e.kind === 'network' || e.kind === 'ratelimit') return { ok: false, error: `Couldn't look that game up: ${safeMsg(e)}` };
  }
  if (!name) return { ok: false, error: "Roblox doesn't know a public game with that id." };
  gameStore.add({ placeId, name });
  enrich.placeNames.set(placeId, name);
  refreshGameIcons();
  return { ok: true, games: snapshotGames(), name };
});

handle('games:remove', (placeId) => { gameStore.remove(args.placeId(placeId)); return snapshotGames(); });
handleResult('games:rename', (placeId, name) => {
  const ok = gameStore.rename(args.placeId(placeId), args.string(name, { min: 1, max: 100, name: 'Name' }));
  return ok ? { ok: true, games: snapshotGames() } : { ok: false, error: 'That game is no longer in your list.' };
});

// ---- friends ----
handleResult('friends:get', async (force) => ({ ok: true, ...(await loadFriends(force === true)) }));

// ---- launch history ----
handle('history:list', () => historyStore.list(100));
handle('history:clear', () => { historyStore.clear(); return true; });

// ---- platform config ----
handleResult('config:load', () => ({ ok: true, ...platformConfig.load() }));
handleResult('config:save', (config) => { platformConfig.save(config); return { ok: true }; });

handle('config:presets', () => flagsLib.PRESETS.filter((p) => !p.platform || p.platform === (IS_WINDOWS ? 'win32' : 'linux')));

handleResult('config:exportFlags', async (fflags) => {
  const v = flagsLib.validateFlags(fflags);
  if (!v.ok) return { ok: false, error: `Fix these first: ${v.errors.slice(0, 3).join(' ')}` };
  const keys = Object.keys(v.fflags);
  if (!keys.length) return { ok: false, error: 'There are no flags to export.' };
  const { canceled, filePath } = await dialog.showSaveDialog(safeWindow(), {
    title: 'Export FastFlags', defaultPath: 'rexio-fastflags.json', filters: [{ name: 'FastFlags', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  writeFileAtomic(filePath, JSON.stringify(v.fflags, null, 4) + '\n');
  return { ok: true, filePath, count: keys.length };
});

handleResult('config:importFlags', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(safeWindow(), {
    title: 'Import FastFlags', filters: [{ name: 'FastFlags', extensions: ['json'] }], properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  if (fs.statSync(filePaths[0]).size > flagsLib.MAX_IMPORT_BYTES) return { ok: false, error: 'That file is too large to be a flag list.' };
  const parsed = flagsLib.parseFlagImport(fs.readFileSync(filePaths[0], 'utf8'));
  if (!parsed.ok) return { ok: false, error: `Nothing was imported. ${parsed.errors.slice(0, 3).join(' ')}` };
  return { ok: true, fflags: parsed.fflags, count: Object.keys(parsed.fflags).length };
});

// ---- app ----
handle('app:getPlatform', () => (IS_WINDOWS ? 'win32' : 'linux'));

handle('app:checkClientInstalled', () => new Promise((resolve) => {
  if (IS_WINDOWS) {
    try {
      platformConfig.findVersionFolder();
      resolve({ installed: true });
    } catch {
      resolve({ installed: false, message: "Roblox doesn't seem to be installed (or hasn't been launched yet).", actionLabel: 'Download Roblox', actionUrl: 'https://www.roblox.com/download' });
    }
    return;
  }
  execFile('flatpak', ['info', 'org.vinegarhq.Sober'], { timeout: 8000 }, (err) => {
    if (!err) { resolve({ installed: true }); return; }
    const noFlatpak = err.code === 'ENOENT';
    resolve({
      installed: false,
      message: noFlatpak ? "Flatpak isn't installed or isn't on PATH, so Rexio can't check for Sober. Launches will use the system's roblox-player: handler if one exists." : "Sober doesn't seem to be installed via Flatpak. Launches will fail until it is.",
      actionLabel: 'Install Sober',
      actionUrl: 'https://sober.vinegarhq.org',
    });
  });
}));

handle('app:openExternal', (url) => {
  if (!isSafeExternalUrl(url)) return { ok: false, error: "Rexio only opens links to known sites over https." };
  shell.openExternal(url);
  return { ok: true };
});

handle('app:getAutoLaunch', () => getAutoLaunch());
handle('app:setAutoLaunch', (enabled) => setAutoLaunch(args.bool(enabled, 'Start on login')));

handle('app:getPreferences', () => Object.fromEntries([...appSettings.KEYS].map((k) => [k, appSettings.get(k)])));
handle('app:setPreference', (key, value) => {
  const k = args.oneOf(args.string(key, { max: 40 }), [...appSettings.KEYS], 'Setting');
  appSettings.set(k, value);
  if (k === 'showTrayIcon') { if (value) createTray(); else destroyTray(); }
  if (k === 'showRobux') { enrich.status.forEach((s) => { s.at = 0; }); refreshAccounts(); }
  if (k === 'theme') nativeTheme.themeSource = value;
  return true;
});

handle('app:copyText', (text) => { clipboard.writeText(args.string(text, { max: 500, name: 'Text' })); return true; });

handle('app:getVersion', () => app.getVersion());
handle('app:checkForUpdates', () => checkForUpdates());
handle('app:openLogFile', async () => { const err = await shell.openPath(logger.path()); return err ? { ok: false, error: err } : { ok: true }; });
handle('app:drainNotices', () => notices.drain());

const zoom = (delta) => { const w = safeWindow(); if (w) w.webContents.zoomLevel = delta === 0 ? 0 : Math.max(-3, Math.min(3, w.webContents.zoomLevel + delta)); };
handle('window:zoomIn', () => zoom(0.5));
handle('window:zoomOut', () => zoom(-0.5));
handle('window:resetZoom', () => zoom(0));
handle('window:toggleFullscreen', () => { const w = safeWindow(); if (w) w.setFullScreen(!w.isFullScreen()); });
handle('app:quit', () => { isQuitting = true; app.quit(); });

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

let cleanedUp = false;
async function cleanup() {
  clearTimeout(presenceTimer);
  clearTimeout(backupTimer);
  runAutoBackup();
  if (loginWindow && !loginWindow.isDestroyed()) loginWindow.destroy();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    denyPermissions(session.defaultSession);
    nativeTheme.themeSource = appSettings.get('theme');
    watchRateLimit();
    const startHidden = process.argv.includes('--hidden') && appSettings.get('showTrayIcon');
    if (appSettings.get('showTrayIcon')) createTray();
    createMainWindow({ show: !(startHidden && tray) });
    buildAppMenu();
    startPresencePolling();

    scheduleBackups();
    setupAutoUpdater();
  });

  app.on('before-quit', (e) => {
    isQuitting = true;
    if (cleanedUp) return;
    e.preventDefault();
    cleanedUp = true;
    cleanup().catch((err) => logger.error('cleanup: ' + err.message)).finally(() => app.quit());
  });
  app.on('window-all-closed', () => { if (isQuitting) app.quit(); });

  let lastCrashNotice = 0;
  process.on('uncaughtException', (err) => {
    logger.error(err);
    if (Date.now() - lastCrashNotice > 10000) { lastCrashNotice = Date.now(); notify('Rexio error', safeMsg(err)); }
  });
  process.on('unhandledRejection', (reason) => logger.error(reason instanceof Error ? reason : String(reason)));
}
