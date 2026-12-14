// Bulk add: paste cookies (or pick a text file) and import them in one go.
(function () {
  const { h, toast, errText, clear, openModal, closeModal, withBusy, plural } = window.ui;
  const $ = (id) => document.getElementById(id);
  const overlay = $('bulkOverlay');
  const text = $('bulkText');
  const resultsBox = $('bulkResults');
  let running = false;

  function close() {
    if (running) return;                 // never abandon a batch halfway through
    text.value = '';                     // cookies must not linger in the page
    resultsBox.hidden = true;
    clear(resultsBox);
    closeModal(overlay);
  }

  function open() {
    text.value = '';
    resultsBox.hidden = true;
    clear(resultsBox);
    openModal(overlay, { onEscape: close, initialFocus: '#bulkText' });
  }

  function showResults(r) {
    clear(resultsBox);
    const parts = [];
    if (r.added) parts.push(`${plural(r.added, 'account')} added`);
    if (r.updated) parts.push(`${r.updated} refreshed`);
    if (r.failed) parts.push(`${r.failed} failed`);
    resultsBox.append(h('div', { class: 'bulk-summary', text: parts.join(' · ') || 'Nothing was imported.' }));
    if (r.rejected) resultsBox.append(h('div', { class: 'res-row bad' }, h('span', { class: 'res-mark', text: '✗' }), h('span', { text: `${plural(r.rejected, 'line')} didn't look like a cookie and ${r.rejected === 1 ? 'was' : 'were'} skipped.` })));
    r.results.forEach((x) => {
      resultsBox.append(x.ok
        ? h('div', { class: 'res-row ok' }, h('span', { class: 'res-mark', text: '✓' }), h('span', { text: `Line ${x.line}: ${x.username}${x.updated ? ' (already saved — session refreshed)' : ''}` }))
        : h('div', { class: 'res-row bad' }, h('span', { class: 'res-mark', text: '✗' }), h('span', { text: `Line ${x.line}: ${x.error}` })));
    });
    if (r.stopped) resultsBox.append(h('div', { class: 'res-row bad' }, h('span', { class: 'res-mark', text: '!' }), h('span', { text: `Stopped early: ${r.stopped}` })));
    if (r.truncated) resultsBox.append(h('div', { class: 'res-row bad' }, h('span', { class: 'res-mark', text: '!' }), h('span', { text: 'Only the first 100 cookies were processed. Run it again for the rest.' })));
    resultsBox.hidden = false;
  }

  async function run(fromFile) {
    const btn = fromFile ? $('bulkFileBtn') : $('bulkRunBtn');
    if (!fromFile && !text.value.trim()) { toast('Paste at least one cookie first.', 'error'); text.focus(); return; }
    running = true;
    $('bulkRunBtn').disabled = true; $('bulkFileBtn').disabled = true; $('bulkCloseBtn').disabled = true;
    try {
      await withBusy(btn, 'Importing…', async () => {
        const r = fromFile ? await window.api.importCookieFile() : await window.api.importCookies(text.value);
        if (r.canceled) return;
        if (!r.ok) { toast(r.error, 'error'); return; }
        text.value = '';                 // done with the secrets
        showResults(r);
        window.rexio.accounts.reload();
      });
    } catch (e) {
      toast(`Import failed: ${errText(e)}`, 'error');
    } finally {
      running = false;
      $('bulkRunBtn').disabled = false; $('bulkFileBtn').disabled = false; $('bulkCloseBtn').disabled = false;
    }
  }

  $('bulkAddBtn').addEventListener('click', open);
  $('bulkRunBtn').addEventListener('click', () => run(false));
  $('bulkFileBtn').addEventListener('click', () => run(true));
  $('bulkCloseBtn').addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

  window.rexio.bulkAdd = open;
})();
