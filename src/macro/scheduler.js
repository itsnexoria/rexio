const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_TIMEOUT = 2 ** 31 - 1;

// Milliseconds until the next occurrence of HH:MM local time (always in the future).
function msUntilNextTime(hhmm, now = new Date()) {
  const m = TIME.exec(hhmm || '');
  if (!m) throw new Error(`Invalid time "${hhmm}"`);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(m[1]), Number(m[2]), 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

function createScheduler({ log = { error() {} }, setT = setTimeout, clearT = clearTimeout } = {}) {
  const active = new Map(); // macroId -> { timer }

  function clearEntry(id) {
    const e = active.get(id);
    if (!e) return;
    e.dead = true;
    clearT(e.timer);
    active.delete(id);
  }

  const fire = (onTrigger, id) => {
    Promise.resolve().then(() => onTrigger(id)).catch((e) => log.error(`scheduled trigger ${id}: ${e.message}`));
  };

  // onTrigger(macroId) fires whenever a schedule elapses. Every sync tears
  // down all timers first, so edits can never leave a stale timer behind.
  function syncAll(macros, onTrigger) {
    for (const id of [...active.keys()]) clearEntry(id);
    for (const macro of macros) {
      const s = macro.schedule;
      if (!s || !s.enabled) continue;
      const entry = { timer: null, dead: false };
      active.set(macro.id, entry);

      if (s.kind === 'interval' && Number.isFinite(s.intervalMinutes) && s.intervalMinutes >= 1) {
        const ms = Math.min(MAX_TIMEOUT, Math.round(s.intervalMinutes * 60000));
        const tick = () => {
          if (entry.dead) return;
          entry.timer = setT(() => { fire(onTrigger, macro.id); tick(); }, ms);
        };
        tick();
      } else if (s.kind === 'time' && TIME.test(s.atTime || '')) {
        const tick = () => {
          if (entry.dead) return;
          // Recomputed each day, so DST shifts and system sleep can't accumulate drift.
          entry.timer = setT(() => { fire(onTrigger, macro.id); tick(); }, Math.min(MAX_TIMEOUT, msUntilNextTime(s.atTime)));
        };
        tick();
      } else {
        active.delete(macro.id);
        log.error(`schedule for ${macro.id} is invalid and was skipped`);
      }
    }
  }

  return { syncAll, unregisterAll: () => { for (const id of [...active.keys()]) clearEntry(id); }, activeCount: () => active.size };
}

const shared = createScheduler({ log: require('../logger') });

module.exports = { createScheduler, msUntilNextTime, syncAll: shared.syncAll, unregisterAll: shared.unregisterAll };
