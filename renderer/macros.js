(function () {
  const { h, toast, confirmDialog, alertDialog, setSwitch, isOn, bindSwitch, errText, clear, timeAgo, openModal, closeModal, withBusy, countdown } = window.ui;
  const $ = (id) => document.getElementById(id);

  const macroList = $('macroList');
  const recordMacroBtn = $('recordMacroBtn');
  const newMacroBtn = $('newMacroBtn');
  const importMacroBtn = $('importMacroBtn');
  const killSwitch = $('macroKillSwitch');
  const editorOverlay = $('macroEditorOverlay');
  const editorList = $('macroEditorList');
  const nameInput = $('macroEditorName');
  const tagsInput = $('macroEditorTags');
  const loopsInput = $('macroLoops');
  const loopForever = $('macroLoopForever');
  const speedSelect = $('macroSpeed');
  const scaleToggle = $('macroScaleToggle');
  const targetDisplay = $('macroTargetDisplay');
  const jitterToggle = $('macroJitterToggle');
  const jitterMs = $('macroJitterMs');
  const jitterPx = $('macroJitterPx');
  const confirmToggle = $('macroConfirmToggle');
  const pixelToggle = $('macroPixelToggle');
  const pixelFields = $('macroPixelFields');
  const pixelX = $('macroPixelX');
  const pixelY = $('macroPixelY');
  const pixelColor = $('macroPixelColor');
  const pixelTolerance = $('macroPixelTolerance');
  const pixelPoll = $('macroPixelPoll');
  const scheduleToggle = $('macroScheduleToggle');
  const scheduleFields = $('macroScheduleFields');
  const scheduleKind = $('macroScheduleKind');
  const scheduleIntervalWrap = $('macroScheduleIntervalWrap');
  const scheduleInterval = $('macroScheduleInterval');
  const scheduleTimeWrap = $('macroScheduleTimeWrap');
  const scheduleTime = $('macroScheduleTime');
  const versionSelect = $('macroVersionSelect');

  const RESERVED_ACCELERATOR = 'CommandOrControl+Shift+Escape';
  const RISKY_ACCELERATORS = new Set(['Alt+F4', 'CommandOrControl+W', 'CommandOrControl+Q', 'CommandOrControl+Alt+Delete', 'Super+L']);

  // Overwritten with the main process's list (the source of truth) once it arrives.
  let KEY_NAMES = [
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split(''),
    'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
    'Space','Enter','Escape','Tab','Backspace','Delete','Insert','Home','End','PageUp','PageDown',
    'ArrowUp','ArrowDown','ArrowLeft','ArrowRight',
    'Shift','ShiftRight','Ctrl','CtrlRight','Alt','AltRight','Meta','MetaRight','CapsLock',
  ];
  window.api.getKeyNames().then((n) => { if (Array.isArray(n) && n.length) KEY_NAMES = n; }).catch(() => {});

  let macros = [];
  let displays = [];
  let searchTerm = '';
  let selectedMacroIds = new Set();
  let macroState = { state: 'IDLE', macroId: null };
  let progress = { macroId: null, index: -1 };
  let features = { playback: true, recording: true };
  let recording = false;
  let recordingScreen = null;
  let appendRecording = false;
  let capturingHotkeyFor = null;
  let playRequestInFlight = false;
  let started = false;
  const rowRefs = new Map(); // macroId -> { playBtn, progressEl }

  // editor draft
  let draftId = null;
  let draftActions = [];
  let draftScreen = null;
  let initialSnapshot = '';
  let history = [];
  let future = [];
  let stepClipboard = [];
  let selectedSteps = new Set();
  let validateTimer = null;
  let validateSeq = 0;
  let stepEls = [];

  const busy = () => macroState.state !== 'IDLE';

  const actionCount = (actions) => {
    const n = (actions || []).filter((a) => a.type !== 'wait').length;
    return `${n} step${n === 1 ? '' : 's'}`;
  };

  const STEP_LABEL = {
    moveMouse: 'Move mouse', mouseButton: 'Mouse click', keyboardKey: 'Key press', keyCombo: 'Key combo',
    text: 'Type text', wait: 'Wait', waitForPixel: 'Wait for pixel', runMacro: 'Run macro',
  };

  // ---------------------------------------------------------------------
  // Hotkey capture — uses physical key codes so Shift+1 is "Shift+1", not "!"
  // ---------------------------------------------------------------------
  const CODE_NAMES = {
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down',
    ArrowLeft: 'Left', ArrowRight: 'Right',
  };

  function acceleratorFromEvent(e) {
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return { pending: true };
    let key = null;
    const c = e.code;
    if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
    else if (/^Digit\d$/.test(c)) key = c.slice(5);
    else if (/^F([1-9]|1\d|2[0-4])$/.test(c)) key = c;
    else if (CODE_NAMES[c]) key = CODE_NAMES[c];
    if (!key) return { error: "That key can't be used for a hotkey. Use a letter, digit, F-key, arrow, or Space/Enter/Tab/Home/End/etc." };
    const mods = [];
    if (e.ctrlKey) mods.push('CommandOrControl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    return { accelerator: [...mods, key].join('+'), bare: mods.length === 0 };
  }

  // ---------------------------------------------------------------------
  // Kill switch, feature availability, playback state
  // ---------------------------------------------------------------------
  killSwitch.addEventListener('change', async () => {
    const want = killSwitch.checked;
    try {
      await window.api.setKillSwitch(want);
      toast(want ? 'All macro triggers disabled.' : 'Macro triggers re-enabled.');
    } catch (e) {
      killSwitch.checked = !want;
      toast(`Couldn't change the kill switch: ${errText(e)}`, 'error');
    }
  });
  window.api.onMacroKillSwitchChanged((d) => { killSwitch.checked = d; });
  $('panicBtn').addEventListener('click', async () => {
    try {
      await window.api.panicReleaseMacros();
      toast('Stopped playback and released all keys/buttons Rexio was holding.', 'success');
    } catch (e) { toast(`Couldn't release inputs: ${errText(e)}`, 'error'); }
    syncState();
  });
  window.api.onMacroPanicked(() => toast('Panic release: playback stopped and all macro-held keys/buttons were released.', 'error'));

  async function checkSession() {
    try {
      const info = await window.api.getSessionInfo();
      $('waylandBanner').hidden = !info.isWayland;
      features = { playback: info.macros.playback, recording: info.macros.recording };
      const problems = [info.macros.playbackError, info.macros.recordingError].filter(Boolean);
      $('macroUnavailableBanner').hidden = problems.length === 0;
      $('macroUnavailableText').textContent = problems.join(' ');
    } catch {
      $('waylandBanner').hidden = true;
    }
    updateControls();
  }

  async function syncState() {
    try { setMacroState(await window.api.getMacroState()); } catch { /* keep last known */ }
  }

  function setMacroState(s) {
    macroState = s;
    if (s.state === 'IDLE') progress = { macroId: null, index: -1 };
    updateControls();
  }

  let progressFrame = null;
  function queueProgressPaint() {
    if (progressFrame) return;
    progressFrame = requestAnimationFrame(() => { progressFrame = null; paintProgress(); });
  }

  function paintProgress() {
    const macro = macros.find((m) => m.id === progress.macroId);
    const total = macro ? macro.actions.length : 0;
    rowRefs.forEach((refs, id) => {
      const active = macroState.state !== 'IDLE' && macroState.macroId === id;
      refs.progressEl.hidden = !active;
      if (active) {
        refs.progressEl.textContent = macroState.state === 'STOPPING' ? 'Stopping…'
          : progress.index >= 0 && total ? `Playing — step ${progress.index + 1} of ${total}` : 'Playing…';
      }
    });
    if (draftId && progress.macroId === draftId) {
      stepEls.forEach((el, i) => el.classList.toggle('active-step', i === progress.index));
      if (progress.index >= 0 && stepEls[progress.index]) stepEls[progress.index].scrollIntoView({ block: 'nearest' });
    } else {
      stepEls.forEach((el) => el.classList.remove('active-step'));
    }
    const bar = $('macroPlayingBar');
    const running = macroState.state !== 'IDLE';
    bar.hidden = !running;
    if (running) {
      const name = macro ? macro.name : macroState.source === 'test' ? 'a test step' : 'a macro';
      $('macroPlayingText').textContent = macroState.state === 'STOPPING' ? `Stopping ${name}…`
        : `Playing ${name}${progress.index >= 0 && total ? ` — step ${progress.index + 1} of ${total}` : ''}`;
      $('macroPlayingStop').disabled = macroState.state === 'STOPPING';
    }
  }

  function updateControls() {
    const running = busy();
    recordMacroBtn.disabled = (!features.recording && !recording) || (running && !recording);
    recordMacroBtn.title = !features.recording ? 'Input recording is unavailable on this system' : running ? 'Stop playback before recording' : '';
    $('macroAppendRecordBtn').disabled = (!features.recording && !appendRecording) || (running && !appendRecording);
    rowRefs.forEach((refs, id) => {
      const mine = macroState.macroId === id && running;
      const stopping = mine && macroState.state === 'STOPPING';
      refs.playBtn.textContent = stopping ? 'Stopping…' : mine ? '■ Stop' : '▶ Play';
      refs.playBtn.classList.toggle('is-stop', mine && !stopping);
      refs.playBtn.disabled = stopping || (!mine && (running || recording || !features.playback));
      refs.playBtn.title = !features.playback ? 'Input playback is unavailable on this system' : (running && !mine ? 'Another macro is running' : recording ? 'Recording in progress' : '');
    });
    stepEls.forEach((el) => el.querySelectorAll('[data-test], [data-run-from]').forEach((b) => { b.disabled = running || b.dataset.locked === '1'; }));
    paintProgress();
  }

  window.api.onMacroState((s) => {
    const wasBusy = busy();
    setMacroState(s);
    if (wasBusy && s.state === 'IDLE') loadMacros(); // refresh last-run lines
  });
  window.api.onMacroProgress(({ macroId, index }) => { progress = { macroId, index }; queueProgressPaint(); });
  $('macroPlayingStop').addEventListener('click', () => window.api.stopMacroPlaying().catch((e) => toast(errText(e), 'error')));
  window.addEventListener('focus', syncState);

  // ---------------------------------------------------------------------
  // Macro list
  // ---------------------------------------------------------------------
  function triggerSummary(m) {
    const parts = [];
    if (m.hotkey) parts.push(m.hotkey.replace('CommandOrControl', 'Ctrl'));
    if (m.pixelTrigger && m.pixelTrigger.enabled) parts.push(`pixel (${m.pixelTrigger.x},${m.pixelTrigger.y})`);
    if (m.schedule && m.schedule.enabled) parts.push(m.schedule.kind === 'time' ? `daily @ ${m.schedule.atTime}` : `every ${m.schedule.intervalMinutes}m`);
    return parts.length ? parts.join(' · ') : 'none';
  }

  function runLogSummary(m) {
    if (!m.lastRun) return '';
    const { ok, at, error } = m.lastRun;
    return ok ? `Last run ${timeAgo(at)}` : `Last run ${timeAgo(at)} failed: ${error || 'unknown error'}`;
  }

  const matchesSearch = (m, term) => !term || `${m.name} ${(m.tags || []).join(' ')}`.toLowerCase().includes(term.toLowerCase());

  function buildMacroRow(macro) {
    const li = h('li', { class: 'account-card' });
    const check = h('input', { type: 'checkbox', class: 'macro-select-checkbox', checked: selectedMacroIds.has(macro.id), 'aria-label': `Select ${macro.name}` });
    check.addEventListener('change', () => { if (check.checked) selectedMacroIds.add(macro.id); else selectedMacroIds.delete(macro.id); updateBulkBar(); });

    const tags = (macro.tags || []).map((t) => h('span', { class: 'macro-tag-badge', text: t, title: t }));
    const runLog = runLogSummary(macro);
    const progressEl = h('div', { class: 'macro-progress', hidden: true, role: 'status' });
    const hotkeyLabel = h('span', { class: 'hotkey-label', text: triggerSummary(macro) });

    const editBtn = h('button', { class: 'btn-cancel', type: 'button', text: 'Edit', 'aria-label': `Edit ${macro.name}`, onclick: () => openEditor(macro) });
    const hotkeyBtn = h('button', { class: 'btn-cancel', type: 'button', text: macro.hotkey ? 'Change hotkey' : 'Set hotkey', 'aria-label': `Set hotkey for ${macro.name}` });
    const clearHotkeyBtn = macro.hotkey ? h('button', { class: 'btn-cancel', type: 'button', text: '⌫', title: 'Remove hotkey', 'aria-label': `Remove hotkey from ${macro.name}` }) : null;
    const playBtn = h('button', { class: 'btn-launch', type: 'button', text: '▶ Play', 'aria-label': `Play ${macro.name}` });
    const delBtn = h('button', { class: 'btn-delete', type: 'button', text: '✕', title: 'Delete macro', 'aria-label': `Delete ${macro.name}` });

    li.append(
      check,
      h('div', { class: 'avatar-wrap', 'aria-hidden': 'true' }, h('div', { class: 'avatar' }, '🎯')),
      h('div', { class: 'account-info' },
        h('div', { class: 'account-name' }, h('span', { class: 'account-name-text', text: macro.name, title: macro.name }), tags),
        h('div', { class: 'account-handle' }, `${actionCount(macro.actions)} · Trigger: `, hotkeyLabel),
        macro.hotkeyProblem ? h('div', { class: 'macro-warning', text: `⚠ Hotkey not active — ${macro.hotkeyProblem}` }) : null,
        progressEl,
        runLog ? h('div', { class: `macro-last-run ${macro.lastRun.ok ? 'ok' : 'error'}`, text: runLog }) : null),
      h('div', { class: 'account-actions' }, editBtn, hotkeyBtn, clearHotkeyBtn, playBtn, delBtn),
    );

    rowRefs.set(macro.id, { playBtn, progressEl });

    playBtn.addEventListener('click', async () => {
      if (macroState.macroId === macro.id && macroState.state === 'PLAYING') {
        window.api.stopMacroPlaying().catch((e) => toast(errText(e), 'error'));
        return;
      }
      if (busy() || playRequestInFlight) return;
      if (macro.confirmBeforeRun) {
        const ok = await confirmDialog(`Run "${macro.name}"? It's flagged to confirm first (it may type text or perform sensitive actions).`, { title: 'Run macro', okLabel: 'Run', danger: false });
        if (!ok) return;
      }
      playRequestInFlight = true;
      try {
        const r = await window.api.playMacro(macro.id);
        if (!r.ok) toast(r.error || 'Playback failed.', 'error');
      } catch (e) {
        toast(errText(e), 'error');
      } finally {
        playRequestInFlight = false;
        syncState();
      }
    });

    delBtn.addEventListener('click', async () => {
      const ok = await confirmDialog(`Delete macro "${macro.name}"? Any macro that runs it, and any account using it as an auto-run macro, will stop working.`, { title: 'Delete macro', okLabel: 'Delete' });
      if (!ok) return;
      try { macros = await window.api.deleteMacro(macro.id); selectedMacroIds.delete(macro.id); renderMacros(); } catch (e) { toast(errText(e), 'error'); }
    });

    if (clearHotkeyBtn) {
      clearHotkeyBtn.addEventListener('click', async () => {
        try {
          const r = await window.api.setMacroHotkey(macro.id, null);
          if (r.ok) { replaceMacro(r.macro); renderMacros(); } else toast(r.error, 'error');
        } catch (e) { toast(errText(e), 'error'); }
      });
    }

    hotkeyBtn.addEventListener('click', () => {
      if (capturingHotkeyFor) return;
      capturingHotkeyFor = macro.id;
      const prevLabel = hotkeyBtn.textContent;
      hotkeyBtn.textContent = 'Press keys… (Esc to cancel)';

      const cleanup = () => {
        document.removeEventListener('keydown', onKey, true);
        hotkeyBtn.removeEventListener('blur', cancel);
        hotkeyBtn.textContent = prevLabel;
        capturingHotkeyFor = null;
      };
      const cancel = () => cleanup();
      const onKey = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') { cleanup(); return; }
        const r = acceleratorFromEvent(e);
        if (r.pending) return;
        if (r.error) { toast(r.error, 'error'); return; }
        cleanup();
        if (r.accelerator === RESERVED_ACCELERATOR) { toast('That combo is reserved for the emergency release shortcut.', 'error'); return; }
        if (RISKY_ACCELERATORS.has(r.accelerator)) toast(`Heads up: ${r.accelerator} is normally an OS/app shortcut — binding it may have side effects.`, 'error');
        try {
          const res = await window.api.setMacroHotkey(macro.id, r.accelerator);
          if (res.ok) {
            replaceMacro(res.macro); renderMacros();
            toast(`Hotkey set to ${r.accelerator.replace('CommandOrControl', 'Ctrl')}.`, 'success');
            if (r.bare) toast(`"${r.accelerator}" is a single-key trigger: the key still works normally in other apps, but the macro also runs every time you press it (except while typing in Rexio or while a macro is playing). Use a Ctrl/Alt/Shift combo if that's too easy to hit by accident.`, 'info', 9000);
          }
          else toast(res.error, 'error');
        } catch (err) { toast(errText(err), 'error'); }
      };
      document.addEventListener('keydown', onKey, true);
      hotkeyBtn.addEventListener('blur', cancel);
    });

    return li;
  }

  function replaceMacro(updated) {
    const i = macros.findIndex((m) => m.id === updated.id);
    if (i >= 0) macros[i] = updated; else macros.push(updated);
  }

  function updateBulkBar() {
    const valid = new Set(macros.map((m) => m.id));
    selectedMacroIds = new Set([...selectedMacroIds].filter((id) => valid.has(id)));
    $('macroBulkBar').hidden = selectedMacroIds.size === 0;
    $('macroBulkCount').textContent = `${selectedMacroIds.size} selected`;
  }

  function renderMacros(loading = false) {
    const filtered = macros.filter((m) => matchesSearch(m, searchTerm));
    clear(macroList);
    rowRefs.clear();
    $('macroLoading').hidden = !loading;
    $('macroEmptyState').hidden = loading || macros.length > 0;
    $('macroNoResults').hidden = loading || !(macros.length > 0 && filtered.length === 0);
    filtered.forEach((m) => macroList.append(buildMacroRow(m)));
    updateBulkBar();
    updateControls();
  }

  async function loadMacros() {
    try {
      macros = await window.api.listMacros();
    } catch (e) {
      toast(`Couldn't load macros: ${errText(e)}`, 'error');
    }
    renderMacros();
  }

  $('macroSearchInput').addEventListener('input', (e) => { searchTerm = e.target.value.trim(); renderMacros(); });

  // ---- recording (new macro) ----
  async function startRecording() {
    const r = await window.api.startMacroRecording();
    if (!r.ok) throw new Error(r.error);
    return r.screen;
  }

  function reportRecording(res) {
    if (res.truncated) toast('The recording hit the step limit and was cut off.', 'error');
    return res.actions || [];
  }

  recordMacroBtn.addEventListener('click', async () => {
    if (!recording) {
      try {
        recordingScreen = await startRecording();
      } catch (e) { toast(errText(e), 'error'); return; }
      recording = true;
      recordMacroBtn.textContent = '■ Stop recording';
      recordMacroBtn.classList.add('recording');
      updateControls();
      toast('Recording — perform the mouse/keyboard sequence, then click Stop.');
      return;
    }
    recording = false;
    recordMacroBtn.textContent = '● Record new macro';
    recordMacroBtn.classList.remove('recording');
    let actions = [];
    try { actions = reportRecording(await window.api.stopMacroRecording()); } catch (e) { toast(errText(e), 'error'); }
    updateControls();
    if (!actions.length) { toast('Nothing was recorded.', 'error'); return; }
    openEditor({ name: 'New macro', actions, screenSize: recordingScreen });
  });

  newMacroBtn.addEventListener('click', async () => {
    let screenSize = null;
    try { screenSize = await window.api.getScreenSize(); } catch { /* optional */ }
    openEditor({ name: 'New macro', actions: [], screenSize });
  });

  importMacroBtn.addEventListener('click', async () => {
    let r;
    try { r = await window.api.importMacro(); } catch (e) { toast(errText(e), 'error'); return; }
    if (r.canceled) return;
    if (r.imported && r.imported.length) {
      macros.push(...r.imported);
      renderMacros();
      toast(`Imported ${r.imported.length} macro(s). Hotkeys, pixel triggers and schedules are switched off on import — enable them in the editor.`, 'success', 7000);
    }
    if (r.errors && r.errors.length) await alertDialog('Some files were not imported', r.errors);
    else if (r.warnings && r.warnings.length) toast(r.warnings.join(' '), 'info', 8000);
  });

  $('macroBulkClearBtn').addEventListener('click', () => { selectedMacroIds = new Set(); renderMacros(); });
  $('macroBulkTagBtn').addEventListener('click', async () => {
    const input = $('macroBulkTagInput');
    const tag = input.value.trim();
    if (!tag) { toast('Type a tag first.', 'error'); input.focus(); return; }
    try {
      macros = await window.api.bulkAddMacroTag([...selectedMacroIds], tag);
      input.value = '';
      renderMacros();
      toast(`Tagged ${selectedMacroIds.size} macro(s) with "${tag}".`);
    } catch (e) { toast(errText(e), 'error'); }
  });
  $('macroBulkExportBtn').addEventListener('click', async () => {
    for (const id of selectedMacroIds) {
      const r = await window.api.exportMacro(id);
      if (r.canceled) break;
      if (!r.ok) { toast(r.error || 'Export failed', 'error'); break; }
    }
  });
  $('macroBulkDeleteBtn').addEventListener('click', async () => {
    const n = selectedMacroIds.size;
    if (!(await confirmDialog(`Delete ${n} selected macro(s)? This can't be undone.`, { title: 'Delete macros', okLabel: 'Delete' }))) return;
    try { macros = await window.api.bulkDeleteMacros([...selectedMacroIds]); selectedMacroIds = new Set(); renderMacros(); toast(`Deleted ${n} macro(s).`); } catch (e) { toast(errText(e), 'error'); }
  });

  // ---------------------------------------------------------------------
  // Editor: draft, history, validation
  // ---------------------------------------------------------------------
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const numOrNull = (el) => (el.value === '' ? null : Number(el.value));

  function collectDraft() {
    const existing = draftId ? macros.find((m) => m.id === draftId) : null;
    return {
      id: draftId,
      name: nameInput.value.trim() || 'Untitled macro',
      actions: draftActions,
      hotkey: existing ? existing.hotkey : null,
      loops: numOrNull(loopsInput),
      loopForever: loopForever.checked,
      speed: Number(speedSelect.value),
      scaleToScreen: isOn(scaleToggle),
      screenSize: draftScreen,
      targetDisplayId: targetDisplay.value ? Number(targetDisplay.value) : null,
      jitter: isOn(jitterToggle) ? { enabled: true, ms: numOrNull(jitterMs), px: numOrNull(jitterPx) } : null,
      confirmBeforeRun: isOn(confirmToggle),
      tags: tagsInput.value.split(',').map((t) => t.trim()).filter(Boolean),
      pixelTrigger: isOn(pixelToggle)
        ? { enabled: true, x: numOrNull(pixelX), y: numOrNull(pixelY), color: pixelColor.value, tolerance: numOrNull(pixelTolerance), pollMs: numOrNull(pixelPoll) }
        : null,
      schedule: isOn(scheduleToggle)
        ? { enabled: true, kind: scheduleKind.value, intervalMinutes: numOrNull(scheduleInterval), atTime: scheduleTime.value || '09:00' }
        : null,
    };
  }

  const isDirty = () => !editorOverlay.hidden && JSON.stringify(collectDraft()) !== initialSnapshot;

  function pushHistory() {
    history.push(JSON.stringify(draftActions));
    if (history.length > 100) history.shift();
    future = [];
    updateHistoryButtons();
  }
  function updateHistoryButtons() {
    $('macroUndoBtn').disabled = history.length === 0;
    $('macroRedoBtn').disabled = future.length === 0;
  }
  function undo() {
    if (!history.length) return;
    future.push(JSON.stringify(draftActions));
    draftActions = JSON.parse(history.pop());
    afterStructureChange();
  }
  function redo() {
    if (!future.length) return;
    history.push(JSON.stringify(draftActions));
    draftActions = JSON.parse(future.pop());
    afterStructureChange();
  }
  function afterStructureChange(focusIdx) {
    selectedSteps.clear();
    updateHistoryButtons();
    renderEditorList(focusIdx);
    scheduleValidate();
  }

  function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(runValidation, 350);
  }

  async function runValidation() {
    if (editorOverlay.hidden) return null;
    const seq = ++validateSeq;
    let issues;
    try { issues = await window.api.validateMacro(collectDraft()); } catch { return null; }
    if (seq !== validateSeq || editorOverlay.hidden) return null;
    showIssues(issues);
    return issues;
  }

  function showIssues(issues) {
    const box = $('macroIssues');
    const errors = issues.filter((i) => i.level === 'error');
    box.hidden = issues.length === 0;
    box.classList.toggle('has-errors', errors.length > 0);
    $('macroIssuesTitle').textContent = errors.length ? `${errors.length} problem${errors.length === 1 ? '' : 's'} to fix before saving` : 'Heads up';
    const ul = $('macroIssuesList');
    clear(ul);
    issues.forEach((i) => {
      const li = h('li', { class: i.level });
      if (i.step) li.append(h('button', { class: 'link-btn', type: 'button', text: `Step ${i.step}`, onclick: () => { const el = stepEls[i.step - 1]; if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } } }), ': ');
      li.append(i.message);
      ul.append(li);
    });
    stepEls.forEach((el, idx) => {
      const mine = issues.filter((i) => i.step === idx + 1);
      const slot = el.querySelector('.step-issue');
      slot.hidden = mine.length === 0;
      slot.textContent = mine.map((i) => i.message).join(' ');
      slot.classList.toggle('warning', mine.length > 0 && mine.every((i) => i.level === 'warning'));
      el.classList.toggle('has-error', mine.some((i) => i.level === 'error'));
    });
  }

  // ---- step rows ----
  function defaultActionFor(type) {
    switch (type) {
      case 'moveMouse': return { type, x: 0, y: 0, relative: false };
      case 'mouseButton': return { type, button: 'left', method: 'press', x: 0, y: 0, relative: false };
      case 'keyboardKey': return { type, key: 'A', method: 'press' };
      case 'keyCombo': return { type, keys: ['Ctrl', 'C'] };
      case 'text': return { type, text: '' };
      case 'wait': return { type, ms: 500 };
      case 'waitForPixel': return { type, x: 0, y: 0, color: '#ff0000', tolerance: 10, timeoutMs: 10000, pollMs: 200 };
      default: return null;
    }
  }

  function field(label, control, cls) {
    return h('label', { class: cls || '' }, `${label} `, control);
  }

  function selectOf(idx, key, options, current, labelFor) {
    const opts = options.includes(current) ? options : [...options, current];
    const sel = h('select', {}, opts.map((o) => h('option', { value: o, text: options.includes(o) ? (labelFor ? labelFor(o) : o) : `${o} (unsupported)`, selected: o === current })));
    sel.addEventListener('change', () => { pushHistory(); draftActions[idx][key] = sel.value; scheduleValidate(); });
    return sel;
  }

  function numberField(idx, key, action, attrs = {}) {
    const el = h('input', { type: 'number', value: action[key] ?? '', step: attrs.step || 1, ...(attrs.min !== undefined ? { min: attrs.min } : {}), ...(attrs.max !== undefined ? { max: attrs.max } : {}) });
    el.addEventListener('change', () => { pushHistory(); draftActions[idx][key] = numOrNull(el); scheduleValidate(); });
    return el;
  }

  function checkField(idx, key, action, label) {
    const el = h('input', { type: 'checkbox', checked: Boolean(action[key]) });
    el.addEventListener('change', () => { pushHistory(); draftActions[idx][key] = el.checked; scheduleValidate(); });
    return h('label', { class: 'checkbox' }, el, ` ${label}`);
  }

  async function pickInto(btn, label, fn) {
    btn.disabled = true;
    const prev = btn.textContent;
    try { await countdown(btn, label); await fn(); } catch (e) { toast(errText(e), 'error'); } finally { btn.disabled = false; btn.textContent = prev; }
  }

  function fieldsFor(action, idx) {
    switch (action.type) {
      case 'moveMouse':
      case 'mouseButton': {
        const out = [];
        if (action.type === 'mouseButton') {
          out.push(field('Button', selectOf(idx, 'button', ['left', 'right', 'middle'], action.button)));
          out.push(field('Action', selectOf(idx, 'method', ['press', 'down', 'up'], action.method)));
        }
        out.push(field('X', numberField(idx, 'x', action)), field('Y', numberField(idx, 'y', action)), checkField(idx, 'relative', action, 'Relative'));
        const pick = h('button', { class: 'btn-cancel small', type: 'button', text: 'Pick position' });
        pick.addEventListener('click', () => pickInto(pick, 'Move mouse…', async () => {
          const p = await window.api.getCursorPos();
          if (!p.ok) throw new Error(p.error);
          pushHistory(); draftActions[idx].x = p.x; draftActions[idx].y = p.y; afterStructureChange(idx);
        }));
        out.push(pick);
        return out;
      }
      case 'keyboardKey':
        return [field('Key', selectOf(idx, 'key', KEY_NAMES, action.key)), field('Action', selectOf(idx, 'method', ['press', 'down', 'up'], action.method))];
      case 'text': {
        const el = h('input', { type: 'text', value: action.text || '', maxLength: 2000 });
        el.addEventListener('change', () => { pushHistory(); draftActions[idx].text = el.value; scheduleValidate(); });
        return [field('Text', el, 'grow')];
      }
      case 'wait':
        return [field('Milliseconds', numberField(idx, 'ms', action, { min: 0 }))];
      case 'keyCombo': {
        const el = h('input', { type: 'text', value: (action.keys || []).join(',') });
        el.addEventListener('change', () => { pushHistory(); draftActions[idx].keys = el.value.split(',').map((k) => k.trim()).filter(Boolean); scheduleValidate(); });
        return [field('Keys, comma-separated (e.g. Ctrl,Shift,A)', el, 'grow')];
      }
      case 'waitForPixel': {
        const color = h('input', { type: 'color', value: /^#[0-9a-fA-F]{6}$/.test(action.color) ? action.color : '#ff0000' });
        color.addEventListener('change', () => { pushHistory(); draftActions[idx].color = color.value; scheduleValidate(); });
        const pick = h('button', { class: 'btn-cancel small', type: 'button', text: 'Pick pixel under cursor' });
        pick.addEventListener('click', () => pickInto(pick, 'Hover target…', async () => {
          const p = await window.api.pickPixel();
          if (!p.ok) throw new Error(p.error);
          pushHistory(); Object.assign(draftActions[idx], { x: p.x, y: p.y, color: p.color }); afterStructureChange(idx);
        }));
        return [field('X', numberField(idx, 'x', action)), field('Y', numberField(idx, 'y', action)), field('Color', color),
          field('Tolerance', numberField(idx, 'tolerance', action, { min: 0, max: 255 })), field('Timeout (ms)', numberField(idx, 'timeoutMs', action, { min: 0 })), pick];
      }
      case 'runMacro': {
        const choices = macros.filter((m) => m.id !== draftId);
        const known = choices.some((m) => m.id === action.macroId);
        const sel = h('select', {},
          !known ? h('option', { value: action.macroId || '', text: action.macroName ? `${action.macroName} (missing)` : '(missing macro)', selected: true }) : null,
          choices.map((m) => h('option', { value: m.id, text: m.name, selected: m.id === action.macroId })));
        sel.addEventListener('change', () => {
          pushHistory();
          draftActions[idx].macroId = sel.value;
          draftActions[idx].macroName = (macros.find((m) => m.id === sel.value) || {}).name;
          scheduleValidate();
        });
        return [field('Macro', sel, 'grow')];
      }
      default:
        return [h('span', { class: 'muted', text: `Unknown step type "${String(action.type).slice(0, 30)}" — delete this step.` })];
    }
  }

  function moveStep(from, to) {
    if (to < 0 || to >= draftActions.length || from === to) return;
    pushHistory();
    const [m] = draftActions.splice(from, 1);
    draftActions.splice(to, 0, m);
    afterStructureChange(to);
  }
  function duplicateStep(idx) { pushHistory(); draftActions.splice(idx + 1, 0, clone(draftActions[idx])); afterStructureChange(idx + 1); }
  function removeStep(idx) { pushHistory(); draftActions.splice(idx, 1); afterStructureChange(Math.min(idx, draftActions.length - 1)); }

  function buildEditorRow(action, idx) {
    const li = h('li', { class: 'macro-step', tabIndex: 0, dataset: { idx }, aria: { label: `Step ${idx + 1}: ${STEP_LABEL[action.type] || action.type}` } });
    const check = h('input', { type: 'checkbox', class: 'step-check', checked: selectedSteps.has(idx), 'aria-label': `Select step ${idx + 1}` });
    check.addEventListener('change', () => { if (check.checked) selectedSteps.add(idx); else selectedSteps.delete(idx); updateStepBulk(); });
    const handle = h('span', { class: 'drag-handle', text: '⠿', 'aria-hidden': 'true', title: 'Drag to reorder (or focus the step and press Alt+↑ / Alt+↓)' });

    const testBtn = h('button', { class: 'btn-cancel small', type: 'button', text: '▶', title: 'Run just this step', 'aria-label': `Run step ${idx + 1} only`, dataset: { test: '1' } });
    const fromBtn = h('button', { class: 'btn-cancel small', type: 'button', text: '⏭', title: 'Run the saved macro starting from this step', 'aria-label': `Run from step ${idx + 1}`, dataset: { runFrom: '1' } });
    const dupBtn = h('button', { class: 'btn-cancel small', type: 'button', text: '⧉', title: 'Duplicate step', 'aria-label': `Duplicate step ${idx + 1}`, onclick: () => duplicateStep(idx) });
    const upBtn = h('button', { class: 'btn-cancel small', type: 'button', text: '↑', title: 'Move up', 'aria-label': `Move step ${idx + 1} up`, disabled: idx === 0, onclick: () => moveStep(idx, idx - 1) });
    const downBtn = h('button', { class: 'btn-cancel small', type: 'button', text: '↓', title: 'Move down', 'aria-label': `Move step ${idx + 1} down`, disabled: idx === draftActions.length - 1, onclick: () => moveStep(idx, idx + 1) });
    const rmBtn = h('button', { class: 'btn-delete', type: 'button', text: '✕', title: 'Remove step', 'aria-label': `Remove step ${idx + 1}`, onclick: () => removeStep(idx) });

    if (action.type === 'runMacro') { testBtn.disabled = true; testBtn.dataset.locked = '1'; testBtn.title = 'Use ▶ Play on the macro list to test a nested macro'; }
    testBtn.addEventListener('click', async () => {
      try { const r = await window.api.testMacroAction(draftActions[idx]); if (!r.ok) toast(r.error || 'Test failed', 'error'); } catch (e) { toast(errText(e), 'error'); }
    });
    fromBtn.addEventListener('click', async () => {
      if (!draftId) { toast('Save the macro first, then you can run from a specific step.', 'error'); return; }
      if (isDirty()) { toast('You have unsaved changes — playback uses the saved version. Save first.', 'error'); return; }
      try { const r = await window.api.playMacroFrom(draftId, idx); if (!r.ok) toast(r.error || 'Playback failed', 'error'); } catch (e) { toast(errText(e), 'error'); }
    });

    li.append(check, handle, h('span', { class: 'macro-step-type', text: `${idx + 1}. ${STEP_LABEL[action.type] || action.type}` }),
      h('div', { class: 'macro-step-fields' }, fieldsFor(action, idx)),
      h('div', { class: 'macro-step-actions' }, testBtn, fromBtn, dupBtn, upBtn, downBtn, rmBtn),
      h('div', { class: 'step-issue', role: 'alert', hidden: true }));

    li.addEventListener('keydown', (e) => {
      if (e.target !== li) return;
      if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); moveStep(idx, idx - 1); }
      else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); moveStep(idx, idx + 1); }
      else if (e.key === 'Delete') { e.preventDefault(); removeStep(idx); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateStep(idx); }
      else if (e.key === 'ArrowDown' && !e.altKey) { e.preventDefault(); stepEls[idx + 1]?.focus(); }
      else if (e.key === 'ArrowUp' && !e.altKey) { e.preventDefault(); stepEls[idx - 1]?.focus(); }
    });

    // Rows are only draggable while the handle is held, so text inputs stay selectable.
    handle.addEventListener('mousedown', () => { li.draggable = true; });
    li.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(idx)); e.dataTransfer.effectAllowed = 'move'; li.classList.add('dragging'); });
    li.addEventListener('dragend', () => { li.draggable = false; li.classList.remove('dragging'); });
    li.addEventListener('dragover', (e) => e.preventDefault());
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/plain'));
      if (Number.isInteger(from)) moveStep(from, idx);
    });
    return li;
  }

  function updateStepBulk() {
    const n = selectedSteps.size;
    $('macroStepBulk').hidden = n === 0;
    $('macroStepBulkCount').textContent = `${n} step${n === 1 ? '' : 's'} selected`;
  }

  function renderTimeline() {
    const el = $('macroTimeline');
    clear(el);
    draftActions.forEach((a, i) => {
      const seg = h('div', { class: `macro-timeline-seg ${a.type}`, title: `${i + 1}. ${STEP_LABEL[a.type] || a.type}` });
      seg.style.width = a.type === 'wait' && Number.isFinite(a.ms) ? `${Math.min(120, Math.max(6, a.ms / 20))}px` : '14px';
      seg.addEventListener('click', () => stepEls[i]?.scrollIntoView({ block: 'center' }));
      el.append(seg);
    });
  }

  function renderEditorList(focusIdx) {
    clear(editorList);
    $('macroEditorEmpty').hidden = draftActions.length > 0;
    stepEls = draftActions.map((a, i) => buildEditorRow(a, i));
    stepEls.forEach((el) => editorList.append(el));
    renderTimeline();
    updateStepBulk();
    updateControls();
    if (focusIdx !== undefined && stepEls[focusIdx]) stepEls[focusIdx].focus();
  }

  // ---- option toggles ----
  const setPixel = (on) => { setSwitch(pixelToggle, on); pixelFields.hidden = !on; };
  const setSchedule = (on) => { setSwitch(scheduleToggle, on); scheduleFields.hidden = !on; };
  const updateScheduleKind = () => { const t = scheduleKind.value === 'time'; scheduleTimeWrap.hidden = !t; scheduleIntervalWrap.hidden = t; };

  [scaleToggle, jitterToggle, confirmToggle].forEach((sw) => bindSwitch(sw, scheduleValidate));
  bindSwitch(pixelToggle, (on) => { pixelFields.hidden = !on; scheduleValidate(); });
  bindSwitch(scheduleToggle, (on) => { scheduleFields.hidden = !on; scheduleValidate(); });
  scheduleKind.addEventListener('change', () => { updateScheduleKind(); scheduleValidate(); });
  [nameInput, tagsInput, loopsInput, loopForever, speedSelect, targetDisplay, jitterMs, jitterPx, pixelX, pixelY, pixelColor, pixelTolerance, pixelPoll, scheduleInterval, scheduleTime]
    .forEach((el) => el.addEventListener('change', scheduleValidate));
  loopForever.addEventListener('change', () => { loopsInput.disabled = loopForever.checked; });

  const pixelPick = $('macroPixelPick');
  pixelPick.addEventListener('click', () => pickInto(pixelPick, 'Hover target…', async () => {
    const p = await window.api.pickPixel();
    if (!p.ok) throw new Error(p.error);
    pixelX.value = p.x; pixelY.value = p.y; pixelColor.value = p.color; scheduleValidate();
  }));

  function fillTargetDisplays(currentId, recordedId) {
    clear(targetDisplay);
    targetDisplay.append(h('option', { value: '', text: `Auto (as recorded${recordedId != null ? '' : ', primary'})` }));
    displays.forEach((d) => targetDisplay.append(h('option', { value: d.id, text: d.label, selected: currentId === d.id })));
    if (currentId != null && !displays.some((d) => d.id === currentId)) {
      targetDisplay.append(h('option', { value: currentId, text: 'Saved display (disconnected — primary will be used)', selected: true }));
    }
    if (currentId == null) targetDisplay.value = '';
  }

  async function fillVersions(id) {
    clear(versionSelect);
    versionSelect.append(h('option', { value: '', text: 'No previous versions' }));
    if (!id) return;
    try {
      (await window.api.getMacroVersions(id)).forEach((v) => versionSelect.append(h('option', { value: v.at, text: `${new Date(v.at).toLocaleString()} — "${v.name}" (${actionCount(v.actions)})` })));
    } catch { /* history is optional */ }
  }

  function openEditor(macro) {
    draftId = macro.id || null;
    draftActions = clone(macro.actions || []);
    draftScreen = macro.screenSize || null;
    history = []; future = []; selectedSteps = new Set();
    updateHistoryButtons();

    nameInput.value = macro.name || 'New macro';
    tagsInput.value = (macro.tags || []).join(', ');
    loopsInput.value = macro.loops ?? 1;
    loopForever.checked = Boolean(macro.loopForever);
    loopsInput.disabled = loopForever.checked;
    speedSelect.value = String(macro.speed || 1);
    if (!speedSelect.value) speedSelect.value = '1';
    setSwitch(scaleToggle, macro.scaleToScreen !== false);
    fillTargetDisplays(macro.targetDisplayId ?? null, macro.screenSize?.displayId ?? null);
    setSwitch(jitterToggle, Boolean(macro.jitter && macro.jitter.enabled));
    jitterMs.value = macro.jitter?.ms ?? 30;
    jitterPx.value = macro.jitter?.px ?? 2;
    setSwitch(confirmToggle, Boolean(macro.confirmBeforeRun));

    const runLog = runLogSummary(macro);
    const lastRun = $('macroLastRun');
    lastRun.hidden = !runLog;
    lastRun.textContent = runLog;
    lastRun.className = `settings-note macro-last-run ${macro.lastRun?.ok ? 'ok' : 'error'}`;
    const stats = $('macroStats');
    if (macro.stats && macro.stats.runCount) {
      const { runCount, successCount, totalMs } = macro.stats;
      stats.hidden = false;
      stats.textContent = `${runCount} run${runCount === 1 ? '' : 's'} · ${Math.round((successCount / runCount) * 100)}% success · avg ${(totalMs / runCount / 1000).toFixed(1)}s per run`;
    } else stats.hidden = true;

    const t = macro.pixelTrigger || {};
    setPixel(Boolean(t.enabled));
    pixelX.value = t.x ?? 0; pixelY.value = t.y ?? 0; pixelColor.value = t.color || '#ff0000';
    pixelTolerance.value = Number.isFinite(t.tolerance) ? t.tolerance : 10;
    pixelPoll.value = t.pollMs || 300;
    const s = macro.schedule || {};
    setSchedule(Boolean(s.enabled));
    scheduleKind.value = s.kind || 'interval';
    scheduleInterval.value = s.intervalMinutes || 30;
    scheduleTime.value = s.atTime || '09:00';
    updateScheduleKind();

    $('macroIssues').hidden = true;
    fillVersions(draftId);
    renderEditorList();
    initialSnapshot = JSON.stringify(collectDraft());
    // A brand-new macro from a recording counts as unsaved so Escape asks first.
    if (!macro.id) initialSnapshot = '';
    openModal(editorOverlay, { onEscape: requestClose, initialFocus: '#macroEditorName' });
    scheduleValidate();
  }

  async function requestClose() {
    if (isDirty() || (initialSnapshot === '' && (draftActions.length > 0 || draftId === null))) {
      const hasContent = draftActions.length > 0 || isDirty();
      if (hasContent && !(await confirmDialog('Discard your unsaved changes to this macro?', { title: 'Unsaved changes', okLabel: 'Discard' }))) return;
    }
    closeEditor();
  }

  function closeEditor() {
    clearTimeout(validateTimer);
    validateSeq += 1;
    if (appendRecording) stopAppendRecording(false);
    closeModal(editorOverlay);
    draftId = null;
    draftActions = [];
    stepEls = [];
  }

  document.querySelectorAll('.macro-add-bar [data-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = defaultActionFor(btn.dataset.add);
      if (!action) return;
      pushHistory();
      draftActions.push(action);
      afterStructureChange(draftActions.length - 1);
    });
  });

  $('macroAddRunMacroBtn').addEventListener('click', () => {
    const picker = $('macroRunMacroPicker');
    const choices = macros.filter((m) => m.id !== draftId);
    if (!choices.length) { toast('No other macros to run yet — create one first.', 'error'); return; }
    clear(picker);
    picker.append(h('option', { value: '', text: 'Choose a macro to run…' }), choices.map((m) => h('option', { value: m.id, text: m.name })));
    picker.hidden = false;
    picker.focus();
  });
  $('macroRunMacroPicker').addEventListener('change', (e) => {
    const picker = e.target;
    if (!picker.value) return;
    pushHistory();
    draftActions.push({ type: 'runMacro', macroId: picker.value, macroName: (macros.find((m) => m.id === picker.value) || {}).name });
    picker.hidden = true;
    picker.value = '';
    afterStructureChange(draftActions.length - 1);
  });

  $('macroUndoBtn').addEventListener('click', undo);
  $('macroRedoBtn').addEventListener('click', redo);
  $('macroCopyAllBtn').addEventListener('click', () => { stepClipboard = clone(selectedSteps.size ? [...selectedSteps].sort((a, b) => a - b).map((i) => draftActions[i]) : draftActions); toast(`Copied ${stepClipboard.length} step(s).`); });
  $('macroPasteBtn').addEventListener('click', () => {
    if (!stepClipboard.length) { toast('Clipboard is empty — copy steps from a macro first.', 'error'); return; }
    pushHistory();
    draftActions.push(...clone(stepClipboard));
    afterStructureChange(draftActions.length - 1);
  });

  $('macroStepBulkClear').addEventListener('click', () => { selectedSteps.clear(); renderEditorList(); });
  $('macroStepBulkDup').addEventListener('click', () => {
    pushHistory();
    [...selectedSteps].sort((a, b) => b - a).forEach((i) => draftActions.splice(i + 1, 0, clone(draftActions[i])));
    afterStructureChange();
  });
  $('macroStepBulkDel').addEventListener('click', async () => {
    const n = selectedSteps.size;
    if (!(await confirmDialog(`Delete ${n} selected step(s)?`, { title: 'Delete steps', okLabel: 'Delete' }))) return;
    pushHistory();
    draftActions = draftActions.filter((_, i) => !selectedSteps.has(i));
    afterStructureChange();
  });

  $('macroExportBtn').addEventListener('click', async () => {
    if (!draftId) { toast('Save the macro first, then export it.', 'error'); return; }
    if (isDirty()) { toast('Export uses the saved version — save your changes first.', 'error'); return; }
    const r = await window.api.exportMacro(draftId);
    if (r.canceled) return;
    if (r.ok) toast(`Exported to ${r.filePath}`); else toast(r.error || 'Export failed', 'error');
  });

  $('macroValidateBtn').addEventListener('click', async () => {
    const issues = await runValidation();
    if (issues && !issues.length) toast('No problems found.', 'success');
    else if (issues) $('macroIssues').scrollIntoView({ block: 'nearest' });
  });

  $('macroRestoreVersionBtn').addEventListener('click', async () => {
    if (!versionSelect.value || !draftId) { toast('Pick a version to restore first.', 'error'); return; }
    if (!(await confirmDialog('Restore this version? Unsaved edits in this editor are discarded.', { title: 'Restore version', okLabel: 'Restore' }))) return;
    try {
      const r = await window.api.restoreMacroVersion(draftId, Number(versionSelect.value));
      if (!r.ok) { toast(r.issues ? r.issues.map((i) => i.message).join(' ') : 'Could not restore that version.', 'error'); return; }
      replaceMacro(r.macro);
      renderMacros();
      openEditor(r.macro);
      toast('Version restored.', 'success');
    } catch (e) { toast(errText(e), 'error'); }
  });

  // ---- append recording ----
  async function stopAppendRecording(merge = true) {
    appendRecording = false;
    const btn = $('macroAppendRecordBtn');
    btn.textContent = '● Append recording';
    btn.classList.remove('recording');
    let actions = [];
    try { actions = reportRecording(await window.api.stopMacroRecording()); } catch (e) { toast(errText(e), 'error'); }
    updateControls();
    if (merge && actions.length) {
      pushHistory();
      draftActions.push(...actions);
      afterStructureChange();
      toast(`Appended ${actionCount(actions)}.`);
    }
  }
  $('macroAppendRecordBtn').addEventListener('click', async () => {
    const btn = $('macroAppendRecordBtn');
    if (appendRecording) { await stopAppendRecording(true); return; }
    try { await startRecording(); } catch (e) { toast(errText(e), 'error'); return; }
    appendRecording = true;
    btn.textContent = '■ Stop appending';
    btn.classList.add('recording');
    updateControls();
    toast('Recording more steps — click Stop appending when done.');
  });

  document.addEventListener('keydown', (e) => {
    if (editorOverlay.hidden || !(e.ctrlKey || e.metaKey)) return;
    if (e.target.matches('input[type="text"], input[type="number"], textarea')) return; // keep native text undo
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  });

  $('macroEditorCancel').addEventListener('click', requestClose);

  $('macroEditorSave').addEventListener('click', () => withBusy($('macroEditorSave'), 'Saving…', async () => {
    let r;
    try { r = await window.api.saveMacro(collectDraft()); } catch (e) { toast(`Couldn't save: ${errText(e)}`, 'error'); return; }
    if (!r.ok) {
      showIssues(r.issues);
      $('macroIssues').scrollIntoView({ block: 'nearest' });
      toast(`Not saved — ${r.issues.filter((i) => i.level === 'error').length} problem(s) need fixing. See the list at the top of the editor.`, 'error');
      return;
    }
    replaceMacro(r.macro);
    closeEditor();
    renderMacros();
    toast(`Saved "${r.macro.name}" (${actionCount(r.macro.actions)}).`, 'success');
    const warn = r.issues.filter((i) => i.level === 'warning');
    if (warn.length) toast(warn.map((i) => i.message).join(' '), 'info', 7000);
  }));

  window.initMacros = async function initMacros() {
    if (!started) { started = true; renderMacros(true); }
    await Promise.all([
      loadMacros(),
      window.api.getDisplays().then((d) => { displays = d; }).catch(() => {}),
      window.api.getKillSwitch().then((v) => { killSwitch.checked = v; }).catch(() => {}),
      checkSession(),
      syncState(),
    ]);
    if (window.rexioPollNotices) window.rexioPollNotices();
  };
})();
