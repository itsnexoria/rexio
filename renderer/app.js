// App shell: navigation, theme/appearance, shared state and startup.
// Other renderer scripts register themselves on window.rexio.
(function () {
  const { toast, errText } = window.ui;
  const root = document.documentElement;

  const DEFAULT_PREFS = { theme: 'dark', accent: 'crimson', density: 'cozy', showRobux: true, notifyExpiry: true, showTrayIcon: true, minimizeToTray: true, confirmLaunchAll: true, bulkLaunchDelaySec: 2 };

  const rexio = {
    prefs: { ...DEFAULT_PREFS },
    platform: 'linux',
    views: {},          // name -> { show() } registered by each page script
    current: 'accounts',
    openPalette: () => {},
  };
  window.rexio = rexio;

  // ---- appearance -------------------------------------------------------
  const lightQuery = window.matchMedia('(prefers-color-scheme: light)');
  function applyAppearance() {
    const p = rexio.prefs;
    root.dataset.theme = p.theme === 'system' ? (lightQuery.matches ? 'light' : 'dark') : p.theme;
    root.dataset.accent = p.accent;
    root.dataset.density = p.density;
  }
  lightQuery.addEventListener('change', () => { if (rexio.prefs.theme === 'system') applyAppearance(); });

  // Persists one setting through the main process (which validates it) and applies it right away.
  rexio.setPref = async (key, value) => {
    const prev = rexio.prefs[key];
    rexio.prefs[key] = value;
    applyAppearance();
    try {
      await window.api.setPreference(key, value);
      document.dispatchEvent(new CustomEvent('rexio:prefs', { detail: { key, value } }));
    } catch (e) {
      rexio.prefs[key] = prev;
      applyAppearance();
      toast(`Couldn't change that setting: ${errText(e)}`, 'error');
      throw e;
    }
  };

  // ---- navigation -------------------------------------------------------
  const tabs = [...document.querySelectorAll('.nav-item')];

  function selectView(name, { focus = false } = {}) {
    const tab = tabs.find((t) => t.dataset.view === name);
    if (!tab) return;
    tabs.forEach((t) => { const on = t === tab; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; });
    document.querySelectorAll('.view').forEach((v) => { v.hidden = true; });
    document.getElementById(`view-${name}`).hidden = false;
    document.getElementById('content').scrollTop = 0;
    rexio.current = name;
    if (focus) tab.focus();
    rexio.views[name]?.show?.();
  }
  rexio.goto = selectView;

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectView(tab.dataset.view));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      if (e.key === 'Home') next = tabs[0];
      if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); selectView(next.dataset.view, { focus: true }); }
    });
  });

  document.getElementById('paletteBtn').addEventListener('click', () => rexio.openPalette());
  window.api.onMenuGoto((view) => selectView(view));
  window.api.onMenuPalette(() => rexio.openPalette());

  // Plain "/" jumps to the account search from anywhere that isn't a text field.
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || window.ui.hasOpenModal()) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    e.preventDefault();
    selectView('accounts');
    const search = document.getElementById('accountSearch');
    search.focus();
    search.select();
  });

  // ---- rate limits ----------------------------------------------------------
  // Roblox throttles busy clients. Rexio spaces requests out and retries by itself; this just shows
  // what is happening ("retrying in 38s") instead of leaving errors on screen.
  let rateUntil = null;
  let rateTimer = null;
  const rateBanner = document.getElementById('rateBanner');
  function paintRate() {
    const left = rateUntil ? Math.ceil((rateUntil - Date.now()) / 1000) : 0;
    if (!rateUntil || left <= 0) {
      const wasActive = rateUntil !== null;
      rateUntil = null;
      clearInterval(rateTimer);
      rateTimer = null;
      rateBanner.hidden = true;
      if (wasActive) document.dispatchEvent(new CustomEvent('rexio:ratelimit-clear'));
      return;
    }
    document.getElementById('rateBannerText').textContent = `Roblox is rate-limiting requests — retrying in ${left}s`;
    rateBanner.hidden = false;
  }
  function setRateLimit(until) {
    rateUntil = until && until > Date.now() ? until : null;
    if (rateUntil && !rateTimer) rateTimer = setInterval(paintRate, 1000);
    paintRate();
  }
  window.api.onRateLimit((p) => setRateLimit(p && p.until));
  window.api.getRateLimit().then((r) => setRateLimit(r && r.until)).catch(() => {});

  // ---- startup ------------------------------------------------------------
  async function pollNotices() {
    try {
      const items = await window.api.drainNotices();
      items.forEach((n) => toast(n.message, n.level === 'error' ? 'error' : 'info', 12000));
    } catch { /* non-critical */ }
  }
  rexio.pollNotices = pollNotices;

  async function init() {
    try { Object.assign(rexio.prefs, await window.api.getPreferences()); } catch { /* defaults */ }
    applyAppearance();

    try {
      rexio.platform = await window.api.getPlatform();
      const label = rexio.platform === 'win32' ? 'Roblox Settings' : 'Sober Settings';
      document.getElementById('platformNavLabel').textContent = label;
      document.getElementById('platformTitle').textContent = label;
    } catch { /* keeps the neutral label */ }

    window.api.getVersion().then((v) => { document.getElementById('sidebarVersion').textContent = `Rexio v${v}`; }).catch(() => {});
    document.dispatchEvent(new CustomEvent('rexio:ready'));
    selectView('accounts');
    pollNotices();
  }

  // Page scripts after this one (accounts.js …) register their views while the document is still
  // parsing; DOMContentLoaded fires only after every one of them has run.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
