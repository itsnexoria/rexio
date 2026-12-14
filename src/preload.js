const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...a) => ipcRenderer.invoke(channel, ...a);
// Subscribes to a main→renderer event; returns an unsubscribe function.
const on = (channel) => (cb) => {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('api', {
  // accounts
  list: invoke('accounts:list'),
  refreshAccounts: invoke('accounts:refresh'),
  add: invoke('accounts:add'),
  relogin: invoke('accounts:relogin'),
  importCookies: invoke('accounts:importCookies'),
  importCookieFile: invoke('accounts:importCookieFile'),
  delete: invoke('accounts:delete'),
  reorder: invoke('accounts:reorder'),
  setNote: invoke('accounts:setNote'),
  setGroup: invoke('accounts:setGroup'),
  setFavorite: invoke('accounts:setFavorite'),
  launch: invoke('accounts:launch'),
  exportAccounts: invoke('accounts:export'),
  importAccounts: invoke('accounts:import'),

  // stats
  getStats: invoke('stats:get'),
  resetStats: invoke('stats:reset'),

  // friends overview
  getFriends: invoke('friends:get'),

  // saved games + launch history
  listGames: invoke('games:list'),
  addGame: invoke('games:add'),
  removeGame: invoke('games:remove'),
  renameGame: invoke('games:rename'),
  listHistory: invoke('history:list'),
  clearHistory: invoke('history:clear'),

  // platform config (Sober on Linux, ClientAppSettings.json on Windows)
  loadConfig: invoke('config:load'),
  saveConfig: invoke('config:save'),
  getFlagPresets: invoke('config:presets'),
  exportFlags: invoke('config:exportFlags'),
  importFlags: invoke('config:importFlags'),

  // app
  getPlatform: invoke('app:getPlatform'),
  checkClientInstalled: invoke('app:checkClientInstalled'),
  openExternal: invoke('app:openExternal'),
  copyText: invoke('app:copyText'),
  getAutoLaunch: invoke('app:getAutoLaunch'),
  setAutoLaunch: invoke('app:setAutoLaunch'),
  getPreferences: invoke('app:getPreferences'),
  setPreference: invoke('app:setPreference'),
  getVersion: invoke('app:getVersion'),
  getRateLimit: invoke('app:getRateLimit'),
  checkForUpdates: invoke('app:checkForUpdates'),
  openLogFile: invoke('app:openLogFile'),
  drainNotices: invoke('app:drainNotices'),
  getBackupInfo: invoke('backup:getInfo'),
  openBackupsFolder: invoke('backup:openFolder'),
  restoreLatestBackup: invoke('backup:restoreLatest'),

  // window
  zoomIn: invoke('window:zoomIn'),
  zoomOut: invoke('window:zoomOut'),
  resetZoom: invoke('window:resetZoom'),
  toggleFullscreen: invoke('window:toggleFullscreen'),
  quitApp: invoke('app:quit'),

  // events
  onAccountsUpdate: on('accounts:update'),
  onGamesUpdate: on('games:update'),
  onRateLimit: on('ratelimit:update'),
  onHistoryUpdate: on('history:update'),
  onMenuGoto: on('menu:goto'),
  onMenuPalette: on('menu:palette'),
  onMenuAddAccount: on('menu:add-account'),
  onMenuRefresh: on('menu:refresh'),
  onMenuViewMode: on('menu:view-mode'),
});
