const { hexToRgb, colorMatches } = require('./player');

const FAILURE_BACKOFF_AFTER = 10;   // consecutive failed reads before slowing down
const FAILURE_BACKOFF_MS = 5000;

function createPixelTrigger({ colorAt, log = { error() {} } }) {
  const active = new Map(); // macroId -> { dead, timer, wasMatching }

  function stopEntry(e) {
    e.dead = true;
    clearTimeout(e.timer);
  }

  // onTrigger(macroId) is called once each time the pixel *transitions* into a
  // match. Each macro polls with a self-rescheduling timeout (not setInterval),
  // so a slow screen read can never stack up overlapping polls.
  function syncAll(macros, onTrigger) {
    for (const e of active.values()) stopEntry(e);
    active.clear();

    for (const macro of macros) {
      const t = macro.pixelTrigger;
      if (!t || !t.enabled) continue;
      const target = hexToRgb(t.color);
      const tolerance = Number.isFinite(t.tolerance) ? t.tolerance : 10;
      const pollMs = Math.max(100, t.pollMs || 300);
      const entry = { dead: false, timer: null, wasMatching: false, failures: 0, warned: false };

      const tick = async () => {
        if (entry.dead) return;
        let delay = pollMs;
        try {
          const sample = await colorAt(t.x, t.y);
          entry.failures = 0;
          entry.warned = false;
          const matches = colorMatches(sample, target, tolerance);
          if (matches && !entry.wasMatching && !entry.dead) {
            Promise.resolve().then(() => onTrigger(macro.id)).catch((e) => log.error(`pixel trigger ${macro.id}: ${e.message}`));
          }
          entry.wasMatching = matches;
        } catch (e) {
          entry.failures += 1;
          if (entry.failures >= FAILURE_BACKOFF_AFTER) {
            delay = FAILURE_BACKOFF_MS;
            if (!entry.warned) {
              entry.warned = true;
              log.error(`pixel trigger for ${macro.id} can't read the screen (${e.message}); polling slowed down`);
            }
          }
        }
        if (!entry.dead) entry.timer = setTimeout(tick, delay);
      };

      active.set(macro.id, entry);
      entry.timer = setTimeout(tick, pollMs);
    }
  }

  return { syncAll, unregisterAll: () => { for (const e of active.values()) stopEntry(e); active.clear(); }, activeCount: () => active.size };
}

const native = require('./native');
const shared = createPixelTrigger({
  colorAt: (x, y) => native.getNut().screen.colorAt(new (native.getNut().Point)(x, y)),
  log: require('../logger'),
});

module.exports = { createPixelTrigger, syncAll: shared.syncAll, unregisterAll: shared.unregisterAll };
