// Shared UI helpers. Everything user-controlled goes through textContent /
// DOM APIs here — there is deliberately no innerHTML helper.
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // h('div', { class: 'x', dataset: { id: 1 }, aria: { label: 'y' }, onclick: fn }, child, 'text', ...)
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'aria') for (const [a, av] of Object.entries(v)) el.setAttribute(`aria-${a}`, String(av));
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k in el && k !== 'list') el[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    append(el, children);
    return el;
  }

  function append(el, children) {
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }

  const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); };
  const replaceChildren = (el, ...children) => { clear(el); append(el, children); };

  // <svg class="ico"><use href="#i-name"/></svg> built with DOM APIs (the sprite lives in index.html).
  function icon(name, extraClass) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', extraClass ? `ico ${extraClass}` : 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  // ---- formatting ----
  function timeAgo(ts) {
    if (!ts) return null;
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 86400 * 14) return `${Math.floor(s / 86400)}d ago`;
    if (s < 86400 * 60) return `${Math.floor(s / (86400 * 7))}w ago`;
    return new Date(ts).toLocaleDateString();
  }

  const clockTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  function dayLabel(ts) {
    const d = new Date(ts);
    const today = new Date();
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }

  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || `${one}s`}`;

  // ---- toasts (announced to screen readers via the aria-live container) ----
  function toast(message, type = 'info', ms) {
    const container = document.getElementById('toastContainer');
    const el = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status', text: String(message) });
    const remove = () => {
      if (!el.isConnected) return;
      el.classList.add('leaving');
      el.addEventListener('animationend', () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 600); // reduced-motion: no animationend
    };
    el.addEventListener('click', remove);
    container.appendChild(el);
    while (container.children.length > 4) container.firstChild.remove();
    setTimeout(remove, ms || (type === 'error' ? 8000 : 3500));
  }

  // ---- modal management: focus trap, Escape, focus restore ----
  const stack = [];
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function focusables(root) {
    return [...root.querySelectorAll(FOCUSABLE)].filter((e) => !e.hidden && e.offsetParent !== null);
  }

  function openModal(overlay, { onEscape, initialFocus } = {}) {
    stack.push({ overlay, onEscape, opener: document.activeElement });
    overlay.hidden = false;
    const target = (initialFocus && overlay.querySelector(initialFocus)) || focusables(overlay)[0];
    if (target) target.focus();
  }

  function closeModal(overlay) {
    const i = stack.findIndex((m) => m.overlay === overlay);
    overlay.hidden = true;
    if (i < 0) return;
    const [m] = stack.splice(i, 1);
    if (m.opener && m.opener.isConnected && typeof m.opener.focus === 'function') m.opener.focus();
  }

  document.addEventListener('keydown', (e) => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (top.onEscape) top.onEscape();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = focusables(top.overlay);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (!top.overlay.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }, true);

  const hasOpenModal = () => stack.length > 0;

  // ---- confirm / alert / prompt ----
  function confirmDialog(message, { okLabel = 'Remove', danger = true, hideCancel = false, title = 'Are you sure?' } = {}) {
    return new Promise((resolve) => {
      const overlay = document.getElementById('confirmOverlay');
      const ok = document.getElementById('confirmOk');
      const cancel = document.getElementById('confirmCancel');
      document.getElementById('confirmTitle').textContent = title;
      document.getElementById('confirmMessage').textContent = message;
      ok.textContent = okLabel;
      ok.className = danger ? 'btn-danger' : 'btn-add small';
      cancel.hidden = hideCancel;
      const done = (result) => {
        ok.onclick = null;
        cancel.onclick = null;
        closeModal(overlay);
        resolve(result);
      };
      ok.onclick = () => done(true);
      cancel.onclick = () => done(false);
      openModal(overlay, { onEscape: () => done(false), initialFocus: danger ? '#confirmCancel' : '#confirmOk' });
    });
  }

  const alertDialog = (title, lines) => confirmDialog(Array.isArray(lines) ? lines.join('\n') : String(lines), { title, okLabel: 'OK', danger: false, hideCancel: true });

  function promptDialog(message, {
    title = 'Enter a value', okLabel = 'Continue', confirmField = false,
    type = 'password', value = '', placeholder = '', label = 'Passphrase', suggestions = [], allowEmpty = false, maxLength = 1024,
  } = {}) {
    return new Promise((resolve) => {
      const overlay = document.getElementById('promptOverlay');
      const input = document.getElementById('promptInput');
      const input2 = document.getElementById('promptInput2');
      const ok = document.getElementById('promptOk');
      const cancel = document.getElementById('promptCancel');
      const err = document.getElementById('promptError');
      const list = document.getElementById('promptSuggestions');
      document.getElementById('promptTitle').textContent = title;
      document.getElementById('promptMessage').textContent = message;
      document.getElementById('promptInputLabel').textContent = label;
      input.type = type;
      input.value = value;
      input.placeholder = placeholder;
      input.maxLength = maxLength;
      input2.value = '';
      input2.hidden = !confirmField;
      document.getElementById('promptInput2Label').hidden = !confirmField;
      clear(list);
      suggestions.slice(0, 50).forEach((sug) => list.append(h('option', { value: sug })));
      err.hidden = true;
      ok.textContent = okLabel;
      const done = (result) => {
        ok.onclick = null; cancel.onclick = null; input.onkeydown = null; input2.onkeydown = null;
        input.type = 'password'; input.value = ''; input.placeholder = ''; input.maxLength = 1024; clear(list);
        closeModal(overlay);
        resolve(result);
      };
      const submit = () => {
        if (!input.value && !allowEmpty) { err.textContent = type === 'password' ? 'Enter a passphrase.' : 'Enter a value.'; err.hidden = false; input.focus(); return; }
        if (confirmField && input.value !== input2.value) { err.textContent = "The two passphrases don't match."; err.hidden = false; input2.focus(); return; }
        done(input.value);
      };
      ok.onclick = submit;
      cancel.onclick = () => done(null);
      const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
      input.onkeydown = onKey;
      input2.onkeydown = onKey;
      openModal(overlay, { onEscape: () => done(null), initialFocus: '#promptInput' });
      input.select();
    });
  }

  // ---- switches (<button role="switch">) ----
  function setSwitch(el, on) {
    el.classList.toggle('on', Boolean(on));
    el.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  const isOn = (el) => el.classList.contains('on');
  function bindSwitch(el, onChange) {
    el.addEventListener('click', () => {
      if (el.disabled) return;
      const next = !isOn(el);
      setSwitch(el, next);
      if (onChange) onChange(next);
    });
  }

  // Runs an async button action with a busy label and guaranteed restore. If the
  // button is "icon + <span>", only the span's text changes so the icon survives.
  async function withBusy(btn, label, fn) {
    const labelEl = btn.lastElementChild && btn.lastElementChild.tagName === 'SPAN' ? btn.lastElementChild : btn;
    const prev = labelEl.textContent;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    if (label) labelEl.textContent = label;
    try { return await fn(); } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      labelEl.textContent = prev;
    }
  }

  // Every failure from window.api is normalised to a readable string.
  const errText = (e) => String((e && e.message) || e || 'Unknown error').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // Countdown used by "pick position/pixel" buttons; resolves when it is time to sample the cursor.
  async function countdown(btn, label, seconds = 3) {
    for (let s = seconds; s > 0; s--) {
      btn.textContent = `${label} ${s}`;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  // ---- popover menu anchored to an element ----
  // items: { label, icon, onSelect, danger, disabled } | { separator: true } | { header: 'Text' }
  let openMenu = null;
  function closeMenu() {
    if (!openMenu) return;
    const { el, opener, off } = openMenu;
    openMenu = null;
    off();
    el.remove();
    if (opener && opener.isConnected) opener.focus();
  }

  function menu(anchor, items, { align = 'right' } = {}) {
    closeMenu();
    const el = h('div', { class: 'menu-pop', role: 'menu' });
    const buttons = [];
    items.forEach((it) => {
      if (it.separator) { el.append(h('div', { class: 'menu-sep', role: 'separator' })); return; }
      if (it.header) { el.append(h('div', { class: 'menu-header', text: it.header })); return; }
      const b = h('button', { class: `menu-item${it.danger ? ' danger' : ''}`, type: 'button', role: 'menuitem', disabled: Boolean(it.disabled) },
        it.icon ? icon(it.icon) : null, h('span', { text: it.label }));
      b.addEventListener('click', () => { closeMenu(); if (it.onSelect) Promise.resolve(it.onSelect()).catch(() => {}); });
      buttons.push(b);
      el.append(b);
    });
    document.body.append(el);

    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    let left = align === 'right' ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + hgt > window.innerHeight - 8) top = Math.max(8, r.top - hgt - 6);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;

    const onDown = (e) => { if (!el.contains(e.target)) closeMenu(); };
    const onKey = (e) => {
      const i = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
      else if (e.key === 'Tab') closeMenu();
    };
    const onBlur = () => closeMenu();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    openMenu = { el, opener: anchor, off: () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    } };
    (buttons.find((b) => !b.disabled) || el).focus();
    return el;
  }

  // ---- segmented control built from options [{ value, label }] ----
  function segmented(container, options, value, onChange) {
    clear(container);
    const btns = options.map((o) => {
      const b = h('button', { type: 'button', class: 'seg-btn text', text: o.label, aria: { pressed: o.value === value } });
      b.classList.toggle('active', o.value === value);
      b.addEventListener('click', () => {
        btns.forEach((x, i) => { const on = options[i].value === o.value; x.classList.toggle('active', on); x.setAttribute('aria-pressed', on); });
        onChange(o.value);
      });
      container.append(b);
      return b;
    });
  }

  async function copy(text, what = 'Copied') {
    try { await window.api.copyText(String(text)); toast(`${what} to the clipboard.`, 'success', 2200); } catch (e) { toast(`Couldn't copy: ${errText(e)}`, 'error'); }
  }

  window.ui = {
    icon, menu, closeMenu, segmented, copy, clockTime, dayLabel, plural,
    h, append, clear, replaceChildren, timeAgo, toast, openModal, closeModal, hasOpenModal,
    confirmDialog, alertDialog, promptDialog, setSwitch, isOn, bindSwitch, withBusy, errText, countdown,
  };
  // Back-compat globals used by the other renderer scripts.
  window.toast = toast;
  window.timeAgo = timeAgo;
})();
