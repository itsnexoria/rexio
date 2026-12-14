// Activity page: recent launches, grouped by day.
(function () {
  const { h, icon, toast, confirmDialog, errText, clear, clockTime, dayLabel, plural } = window.ui;
  const $ = (id) => document.getElementById(id);

  let entries = [];
  let onlyFailed = false;

  function render() {
    const box = $('historyList');
    clear(box);
    const shown = onlyFailed ? entries.filter((e) => !e.ok) : entries;
    $('historyEmpty').hidden = shown.length > 0;
    $('historyEmpty').querySelector('h2').textContent = onlyFailed && entries.length ? 'No failed launches' : 'Nothing here yet';
    $('clearHistoryBtn').disabled = entries.length === 0;

    const failed = entries.filter((e) => !e.ok).length;
    $('historySub').textContent = entries.length
      ? `${plural(entries.length, 'recent launch', 'recent launches')}${failed ? ` · ${failed} failed` : ''}`
      : 'Your recent launches.';

    let lastDay = null;
    shown.forEach((e) => {
      const day = dayLabel(e.at);
      if (day !== lastDay) { box.append(h('div', { class: 'history-day', text: day })); lastDay = day; }
      const who = e.displayName || e.username || `User ${e.userId}`;
      const title = h('div', { class: 'history-title' }, who, e.username && e.displayName && e.username !== e.displayName ? h('span', { class: 'muted', text: `  @${e.username}` }) : null);
      const sub = e.ok ? (e.placeName ? `Joined ${e.placeName}` : e.placeId ? `Joined place ${e.placeId}` : 'Opened Roblox') : (e.error || 'Launch failed');
      box.append(h('div', { class: `history-row${e.ok ? '' : ' failed'}` },
        h('span', { class: 'history-icon' }, icon(e.ok ? 'zap' : 'alert')),
        h('div', { class: 'history-main' }, title, h('div', { class: 'history-sub', title: sub, text: sub })),
        h('span', { class: 'history-time', text: clockTime(e.at) })));
    });
  }

  async function reload() {
    try { entries = await window.api.listHistory(); render(); } catch (e) { toast(`Couldn't load activity: ${errText(e)}`, 'error'); }
  }

  function setFilter(failedOnly) {
    onlyFailed = failedOnly;
    $('historyFilterAll').classList.toggle('active', !failedOnly);
    $('historyFilterFailed').classList.toggle('active', failedOnly);
    $('historyFilterAll').setAttribute('aria-pressed', !failedOnly);
    $('historyFilterFailed').setAttribute('aria-pressed', failedOnly);
    render();
  }
  $('historyFilterAll').addEventListener('click', () => setFilter(false));
  $('historyFilterFailed').addEventListener('click', () => setFilter(true));

  $('clearHistoryBtn').addEventListener('click', async () => {
    if (!(await confirmDialog('Clear your whole launch history? This only removes the log, not your accounts.', { title: 'Clear activity', okLabel: 'Clear' }))) return;
    try { await window.api.clearHistory(); entries = []; render(); } catch (e) { toast(`Couldn't clear: ${errText(e)}`, 'error'); }
  });

  window.api.onHistoryUpdate(() => { if (window.rexio.current === 'activity') reload(); });
  window.rexio.views.activity = { show: reload };
})();
