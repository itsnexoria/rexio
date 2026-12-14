// Client settings (Sober / FastFlags) and app settings.
(function () {
  const { h, icon, toast, confirmDialog, alertDialog, promptDialog, setSwitch, withBusy, errText, clear, timeAgo, plural } = window.ui;
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------
  // Shared: a labelled row with a switch
  // ---------------------------------------------------------------------
  let rowCounter = 0;
  function switchRow(label, desc, value, onToggle) {
    const labelId = `sw-${++rowCounter}`;
    const sw = h('button', { type: 'button', class: 'switch', role: 'switch', aria: { labelledby: labelId, checked: Boolean(value) } });
    setSwitch(sw, Boolean(value));
    sw.addEventListener('click', async () => {
      const next = !sw.classList.contains('on');
      sw.disabled = true;
      try {
        const res = await onToggle(next);
        if (res && res.ok === false) throw new Error(res.error);
        setSwitch(sw, next);
      } catch (e) {
        toast(`Couldn't change that setting: ${errText(e)}`, 'error');
      } finally { sw.disabled = false; }
    });
    return h('div', { class: 'setting-row' },
      h('div', {}, h('div', { class: 'setting-label', id: labelId, text: label }), desc ? h('div', { class: 'setting-desc', text: desc }) : null), sw);
  }

  function selectRow(label, desc, options, value, onChange) {
    const id = `sel-${++rowCounter}`;
    const sel = h('select', { id, class: 'select' }, options.map((o) => h('option', { value: String(o.value), text: o.label, selected: String(o.value) === String(value) })));
    sel.addEventListener('change', () => onChange(sel.value));
    return h('div', { class: 'setting-row' },
      h('div', {}, h('label', { class: 'setting-label', for: id, text: label }), desc ? h('div', { class: 'setting-desc', text: desc }) : null), sel);
  }

  // ---------------------------------------------------------------------
  // Client settings
  // ---------------------------------------------------------------------
  const SOBER_GROUPS = [
    { title: 'Performance', fields: [
      { key: 'enable_gamemode', label: 'GameMode', desc: 'Use Feral Interactive GameMode for a performance boost.', type: 'bool' },
      { key: 'graphics_optimization_mode', label: 'Graphics optimization', desc: 'Trade visual quality for speed or the other way round.', type: 'select', options: ['performance', 'balanced', 'quality'] },
      { key: 'use_opengl', label: 'Force OpenGL', desc: 'Use OpenGL instead of Vulkan (for GPUs without Vulkan support).', type: 'bool' },
      { key: 'enable_hidpi', label: 'HiDPI scaling', desc: 'Optimize rendering for high-resolution displays.', type: 'bool' },
    ] },
    { title: 'Display & input', fields: [
      { key: 'server_location_indicator_enabled', label: 'Server location indicator', desc: 'Show the server region in-game.', type: 'bool' },
      { key: 'use_console_experience', label: 'Console experience', desc: 'Use the console-oriented UI layout.', type: 'bool' },
      { key: 'enable_mobile_home_screen', label: 'Mobile home screen', desc: 'Use the mobile-style home screen layout.', type: 'bool' },
      { key: 'touch_mode', label: 'Touch mode', type: 'select', options: ['off', 'fake-off', 'on'] },
      { key: 'allow_gamepad_permission', label: 'Gamepad access', desc: 'Allow Roblox to detect connected controllers.', type: 'bool' },
    ] },
    { title: 'Discord', fields: [
      { key: 'discord_rpc_enabled', label: 'Discord Rich Presence', desc: 'Show your Roblox activity on Discord.', type: 'bool' },
      { key: 'discord_rpc_show_join_button', label: 'Discord join button', desc: 'Let friends join your game from Discord.', type: 'bool' },
    ] },
    { title: 'Behaviour', fields: [
      { key: 'close_on_leave', label: 'Close on leave', desc: 'Quit Sober automatically after leaving a game.', type: 'bool' },
      { key: 'use_libsecret', label: 'Use libsecret', desc: 'Store credentials via the system keyring instead of plaintext.', type: 'bool' },
    ] },
  ];

  // Mirrors src/flags.js so mistakes are caught before saving; the main process re-validates.
  const FLAG_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
  const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

  let config = null;        // working copy
  let savedJson = '';       // what is on disk, for the dirty check
  let platform = 'linux';
  let platformStarted = false;
  let presets = [];

  const parseFlagValue = (str) => { try { return JSON.parse(str); } catch { return str; } };
  const isDirty = () => config !== null && JSON.stringify(config) !== savedJson;
  const boolLike = (v) => typeof v === 'boolean' || (typeof v === 'string' && /^(true|false)$/i.test(v));
  const boolOf = (v) => (typeof v === 'boolean' ? v : v.toLowerCase() === 'true');

  function updateDirty() {
    const dirty = isDirty();
    $('unsavedBadge').hidden = !dirty;
    $('saveConfigBtn').disabled = !dirty;
  }

  function showConfigError(message) {
    const box = $('configError');
    box.hidden = !message;
    box.textContent = message || '';
  }

  function showFlagError(message) {
    const el = $('flagError');
    el.hidden = !message;
    el.textContent = message || '';
  }

  function checkFlag(name) {
    if (!name) return 'Enter a flag name.';
    if (FORBIDDEN.has(name)) return `"${name}" isn't allowed as a flag name.`;
    if (!FLAG_NAME_RE.test(name)) return 'Flag names may only contain letters, digits and underscores, and must start with a letter.';
    return null;
  }

  function renderGeneral() {
    const box = $('generalSettings');
    clear(box);
    box.hidden = platform === 'win32'; // Windows has no equivalent of Sober's general settings
    if (box.hidden) return;
    const card = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('div', {}, h('h3', { text: 'Sober' }), h('p', { class: 'card-sub', text: 'General settings read from and written to Sober’s config.json.' }))));
    SOBER_GROUPS.forEach((group) => {
      card.append(h('div', { class: 'settings-group-title', text: group.title }));
      group.fields.forEach((f) => {
        if (f.type === 'bool') {
          card.append(switchRow(f.label, f.desc, config[f.key], (on) => { config[f.key] = on; updateDirty(); }));
        } else {
          card.append(selectRow(f.label, f.desc, f.options.map((o) => ({ value: o, label: o })), config[f.key] ?? f.options[0], (v) => { config[f.key] = v; updateDirty(); }));
        }
      });
    });
    box.append(card);
  }

  function presetActive(p) {
    return Object.entries(p.flags).every(([k, v]) => config.fflags[k] === v);
  }

  function renderPresets() {
    const box = $('presetList');
    clear(box);
    box.parentElement.hidden = presets.length === 0;
    presets.forEach((p) => {
      const on = presetActive(p);
      const chip = h('button', { class: `chip${on ? ' active' : ''}`, type: 'button', title: p.desc, aria: { pressed: on } }, icon(on ? 'check' : 'plus'), p.name);
      chip.addEventListener('click', () => {
        if (presetActive(p)) { Object.keys(p.flags).forEach((k) => { delete config.fflags[k]; }); toast(`Removed ${p.name}.`); }
        else { Object.assign(config.fflags, p.flags); toast(`Added ${p.name}. Press Save to apply it.`); }
        updateDirty();
        renderFlags();
      });
      box.append(chip);
    });
  }

  function renderFlags() {
    const listEl = $('flagList');
    const filter = $('flagSearch').value.trim().toLowerCase();
    clear(listEl);
    const flags = config.fflags || {};
    const all = Object.keys(flags);
    $('flagCount').textContent = String(all.length);
    const keys = all.filter((k) => k.toLowerCase().includes(filter)).sort();
    $('flagEmpty').hidden = keys.length > 0;
    $('flagEmpty').firstElementChild.textContent = filter ? 'No flags match your search.' : 'No FastFlags set. Add one above or pick a preset.';
    keys.forEach((key) => {
      let control;
      const value = flags[key];
      if (boolLike(value)) {
        const labelId = `flag-${++rowCounter}`;
        const tag = h('span', { class: 'tag', id: labelId, text: boolOf(value) ? 'True' : 'False' });
        const sw = h('button', { type: 'button', class: 'switch', role: 'switch', aria: { labelledby: labelId, checked: boolOf(value) } });
        setSwitch(sw, boolOf(value));
        sw.addEventListener('click', () => {
          const next = !sw.classList.contains('on');
          setSwitch(sw, next);
          tag.textContent = next ? 'True' : 'False';
          config.fflags[key] = typeof value === 'boolean' ? next : (next ? 'True' : 'False');
          updateDirty();
          renderPresets();
        });
        control = h('div', { class: 'flag-bool' }, sw, tag);
      } else {
        control = h('input', { class: 'flag-value', value: String(value), maxLength: 512, autocomplete: 'off', spellcheck: false, 'aria-label': `Value of ${key}` });
        control.addEventListener('change', () => { config.fflags[key] = parseFlagValue(control.value); updateDirty(); renderPresets(); renderFlags(); });
      }
      const remove = h('button', { class: 'icon-btn flag-remove', type: 'button', title: 'Remove flag', 'aria-label': `Remove ${key}` }, icon('x'));
      remove.addEventListener('click', () => { delete config.fflags[key]; updateDirty(); renderPresets(); renderFlags(); });
      listEl.append(h('div', { class: 'flag-row' }, h('span', { class: 'flag-key', title: key, text: key }), control, remove));
    });
  }

  async function loadConfig() {
    showConfigError('');
    $('configBody').hidden = true;
    $('configLoading').hidden = false;
    $('saveConfigBtn').disabled = true;
    let result;
    try { result = await window.api.loadConfig(); } catch (e) { result = { ok: false, error: errText(e) }; }
    $('configLoading').hidden = true;
    if (!result.ok) {
      config = null;
      savedJson = '';
      showConfigError(result.error);
      updateDirty();
      return;
    }
    config = result.config;
    if (!config.fflags || typeof config.fflags !== 'object') config.fflags = {};
    savedJson = JSON.stringify(config);
    $('configBody').hidden = false;
    renderGeneral();
    renderPresets();
    renderFlags();
    updateDirty();
  }

  async function saveConfig() {
    if (!config) return;
    const isWin = platform === 'win32';
    await withBusy($('saveConfigBtn'), 'Saving…', async () => {
      let result;
      try { result = await window.api.saveConfig(config); } catch (e) { result = { ok: false, error: errText(e) }; }
      if (!result.ok) { showConfigError(`Not saved: ${result.error}`); return; }
      showConfigError('');
      toast(`${isWin ? 'Roblox' : 'Sober'} settings saved.`, 'success');
      await loadConfig(); // show what is actually on disk now
    });
    updateDirty();
  }

  async function initPlatformSettings() {
    if (platformStarted) return;
    platformStarted = true;
    try { platform = await window.api.getPlatform(); } catch { /* keep default */ }
    const isWin = platform === 'win32';
    try { presets = await window.api.getFlagPresets(); } catch { presets = []; }

    const note = $('platformNote');
    clear(note);
    if (isWin) {
      note.append('Edits ', h('code', { text: 'ClientAppSettings.json' }), ' in your newest Roblox install folder. Roblox honors only a small allowlist of FastFlags, and the file is wiped whenever Roblox updates.');
    } else {
      note.append('Edits Sober’s ', h('code', { text: 'config.json' }), ' directly (a backup is kept as ', h('code', { text: 'config.json.rexio-bak' }), '). Invalid FastFlags can stop Sober from launching.');
    }

    $('flagSearch').addEventListener('input', renderFlags);
    $('reloadConfigBtn').addEventListener('click', async () => {
      if (isDirty() && !(await confirmDialog('Discard your unsaved changes and reload from disk?', { title: 'Reload settings', okLabel: 'Discard & reload' }))) return;
      loadConfig();
    });
    $('saveConfigBtn').addEventListener('click', saveConfig);

    const addFlag = () => {
      if (!config) return;
      const key = $('newFlagKey').value.trim();
      const err = checkFlag(key);
      if (err) { showFlagError(err); $('newFlagKey').focus(); return; }
      const raw = $('newFlagValue').value.trim();
      const existed = Object.prototype.hasOwnProperty.call(config.fflags, key);
      config.fflags[key] = parseFlagValue(raw || 'True');
      $('newFlagKey').value = '';
      $('newFlagValue').value = '';
      showFlagError('');
      $('flagSearch').value = '';
      updateDirty();
      renderPresets();
      renderFlags();
      if (existed) toast(`${key} already existed — its value was updated.`);
      $('newFlagKey').focus();
    };
    $('addFlagBtn').addEventListener('click', addFlag);
    [$('newFlagKey'), $('newFlagValue')].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFlag(); } }));
    $('newFlagKey').addEventListener('input', () => showFlagError(''));

    $('exportFlagsBtn').addEventListener('click', async () => {
      if (!config) return;
      const r = await window.api.exportFlags(config.fflags);
      if (r.canceled) return;
      if (!r.ok) { toast(r.error, 'error'); return; }
      toast(`Exported ${plural(r.count, 'flag')} to ${r.filePath}`, 'success');
    });

    $('importFlagsBtn').addEventListener('click', async () => {
      if (!config) return;
      const r = await window.api.importFlags();
      if (r.canceled) return;
      if (!r.ok) { toast(r.error, 'error'); return; }
      Object.assign(config.fflags, r.fflags);
      updateDirty();
      renderPresets();
      renderFlags();
      toast(`Imported ${plural(r.count, 'flag')}. Press Save to apply them.`, 'success');
    });

    await loadConfig();
  }
  window.rexio.views.platform = { show: initPlatformSettings };

  // ---------------------------------------------------------------------
  // App settings
  // ---------------------------------------------------------------------
  const ACCENTS = [
    ['crimson', 'Crimson'], ['violet', 'Violet'], ['azure', 'Azure'], ['emerald', 'Emerald'], ['amber', 'Amber'], ['rose', 'Rose'],
  ];
  let appStarted = false;

  function describeBackup(info) {
    const parts = [];
    if (info.latest) parts.push(`${info.count} kept, most recent ${timeAgo(info.latest)}.`);
    else parts.push('None yet — the first one is written shortly after Rexio starts, once you have accounts.');
    if (info.last && info.last.status === 'error') parts.push(`The last backup attempt failed: ${info.last.reason}`);
    return parts.join(' ');
  }

  async function refreshBackupInfo() {
    const el = $('autoBackupInfo');
    try { el.textContent = describeBackup(await window.api.getBackupInfo()); } catch (e) { el.textContent = `Couldn't read backup status: ${errText(e)}`; }
  }

  async function initAppSettings() {
    if (appStarted) { refreshBackupInfo(); return; }
    appStarted = true;
    const prefs = window.rexio.prefs;

    // appearance
    window.ui.segmented($('themeSeg'), [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }], prefs.theme, (v) => window.rexio.setPref('theme', v).catch(() => {}));
    window.ui.segmented($('densitySeg'), [{ value: 'cozy', label: 'Cozy' }, { value: 'compact', label: 'Compact' }], prefs.density, (v) => window.rexio.setPref('density', v).catch(() => {}));
    const swatchBox = $('accentSwatches');
    const swatches = ACCENTS.map(([value, label]) => {
      const b = h('button', { class: 'swatch', type: 'button', dataset: { accent: value }, title: label, aria: { label, pressed: prefs.accent === value } });
      b.addEventListener('click', () => {
        window.rexio.setPref('accent', value).then(() => swatches.forEach((s) => s.setAttribute('aria-pressed', s === b))).catch(() => {});
      });
      swatchBox.append(b);
      return b;
    });

    // startup & tray
    let autoLaunch = false;
    try { autoLaunch = await window.api.getAutoLaunch(); } catch { /* shown as off */ }
    const startup = $('appSettings');
    startup.append(
      switchRow('Start Rexio on login', 'Launches Rexio automatically in the background when you sign in.', autoLaunch, (v) => window.api.setAutoLaunch(v)),
      switchRow('Show tray icon', 'Adds a Rexio icon to the system tray with a quick-launch menu (favourites first).', prefs.showTrayIcon, (v) => window.rexio.setPref('showTrayIcon', v)),
      switchRow('Minimize to tray on close', 'Closing the window hides Rexio instead of quitting it. Needs the tray icon.', prefs.minimizeToTray, (v) => window.rexio.setPref('minimizeToTray', v)),
      switchRow('Notify me when a session expires', 'Shows a desktop notification when an account needs to log in again (only while Rexio isn’t in front).', prefs.notifyExpiry, (v) => window.rexio.setPref('notifyExpiry', v)),
      switchRow('Show Robux balance', "Fetches each account's balance. Turn off before screen-sharing if you'd rather not show it.", prefs.showRobux, (v) => window.rexio.setPref('showRobux', v)),
    );

    // launching
    $('launchSettings').append(
      switchRow('Confirm before launching several accounts', 'Asks once before “Launch” runs on a multi-account selection.', prefs.confirmLaunchAll, (v) => window.rexio.setPref('confirmLaunchAll', v)),
      selectRow('Delay between launches', 'How long to wait between accounts when launching a selection.',
        [1, 2, 3, 5, 10].map((n) => ({ value: n, label: `${n} second${n === 1 ? '' : 's'}` })), prefs.bulkLaunchDelaySec,
        (v) => window.rexio.setPref('bulkLaunchDelaySec', Number(v)).catch(() => {})),
    );

    // backup
    $('openBackupsBtn').addEventListener('click', async () => {
      const r = await window.api.openBackupsFolder();
      if (r && r.ok === false) toast(`Couldn't open the folder: ${r.error}`, 'error');
    });

    $('restoreBackupBtn').addEventListener('click', () => withBusy($('restoreBackupBtn'), 'Restoring…', async () => {
      const r = await window.api.restoreLatestBackup();
      if (r.canceled) return;
      if (!r.ok) { toast(r.error, 'error'); return; }
      toast(`Restored ${r.count} account(s) from ${r.from}.`, 'success');
      window.rexio.accounts.reload();
    }));

    $('exportBtn').addEventListener('click', async () => {
      const pass = await promptDialog('Choose a passphrase to protect this file. You will need it to import the accounts again — it cannot be recovered.', { title: 'Export accounts', okLabel: 'Choose file…', confirmField: true });
      if (!pass) return;
      const r = await window.api.exportAccounts(pass);
      if (r.canceled) return;
      if (!r.ok) { toast(`Export failed: ${r.error}`, 'error'); return; }
      toast(`Exported ${r.count} account(s) to ${r.filePath}`, 'success');
      if (r.skipped && r.skipped.length) await alertDialog('Some accounts were not exported', [`These accounts couldn't be decrypted on this machine and were left out: ${r.skipped.join(', ')}.`, 'Log in to them again, then export again.']);
    });

    $('importBtn').addEventListener('click', async () => {
      const pass = await promptDialog('Enter the passphrase for the backup file.', { title: 'Import accounts', okLabel: 'Choose file…' });
      if (!pass) return;
      const r = await window.api.importAccounts(pass);
      if (r.canceled) return;
      if (!r.ok) { toast(`Import failed: ${r.error}`, 'error'); return; }
      toast(`Imported ${r.total} account(s): ${r.added} new, ${r.updated} updated.`, 'success');
      window.rexio.accounts.reload();
    });

    // about
    window.api.getVersion().then((v) => { $('appVersion').textContent = `v${v}`; }).catch(() => {});
    $('checkUpdateBtn').addEventListener('click', async () => {
      const btn = $('checkUpdateBtn');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      const r = await window.api.checkForUpdates();
      btn.disabled = false;
      if (!r.ok) { btn.textContent = 'Check for updates'; toast(r.error, 'error'); return; }
      btn.textContent = r.version ? `Update to v${r.version} available` : 'Up to date';
      setTimeout(() => { btn.textContent = 'Check for updates'; }, 4000);
    });
    $('githubBtn').addEventListener('click', () => window.api.openExternal('https://github.com/itsnexoria/rexio'));
    $('openLogBtn').addEventListener('click', async () => {
      const r = await window.api.openLogFile();
      if (r && r.ok === false) toast(`Couldn't open the log: ${r.error}`, 'error');
    });

    refreshBackupInfo();
  }
  window.rexio.views.app = { show: initAppSettings };
})();
