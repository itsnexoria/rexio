// Single place that decides whether a macro may start, stop, or is ignored.
//
// Policy (deterministic, documented in README):
//   IDLE      any trigger may start a macro.
//   PLAYING   * the hotkey of the macro that is playing stops it (toggle);
//             * every other trigger (another hotkey, pixel, schedule, launch,
//               or the Play button) is ignored/refused — a trigger never
//               stops a macro it doesn't own, so pixel/schedule storms can't
//               make macros flap on and off.
//   STOPPING  everything is ignored until the current playback has fully
//             finished and released its keys/buttons.
// Pixel and schedule triggers additionally respect a short per-macro cooldown
// after a run ends. Nothing starts while a recording is in progress.
const STATES = { IDLE: 'IDLE', PLAYING: 'PLAYING', STOPPING: 'STOPPING' };
const TRIGGER_COOLDOWN_MS = 1000;

function createController({
  player, getMacro, listMacros, isDisabled = () => false, isRecording = () => false,
  getBounds = () => null, validate, recordResult = () => {}, onState = () => {}, onStep = () => {},
  notify = () => {}, log = { error() {}, info() {} }, now = Date.now,
}) {
  let state = STATES.IDLE;
  let current = null; // { macroId, source, startedAt }
  const lastFinished = new Map();

  const emit = () => { try { onState({ state, macroId: current?.macroId ?? null, source: current?.source ?? null }); } catch { /* UI only */ } };
  const reject = (reason, message) => ({ status: 'rejected', reason, message });

  function macroOpts(macro) {
    return { scaleToScreen: macro.scaleToScreen, screenSize: macro.screenSize, jitter: macro.jitter };
  }

  async function run(macro, source, { startIndex = 0, singlePass = false } = {}) {
    const startedAt = now();
    state = STATES.PLAYING;
    current = { macroId: macro.id, source, startedAt };
    emit();
    let result;
    try {
      await player.play(macro.actions, {
        loops: singlePass ? 1 : (macro.loopForever ? Infinity : macro.loops),
        speed: macro.speed,
        macroOpts: macroOpts(macro),
        currentBounds: getBounds(macro),
        startIndex,
        resolveMacro: getMacro,
        onStep: (i) => onStep(macro.id, i),
      });
      result = { status: 'finished', ok: true };
      recordResult(macro.id, { ok: true, durationMs: now() - startedAt });
    } catch (e) {
      log.error(`macro "${macro.name}" (${source}) failed: ${e.message}`);
      result = { status: 'finished', ok: false, error: e.message };
      recordResult(macro.id, { ok: false, error: e.message, durationMs: now() - startedAt });
      if (source !== 'ui') notify(`Macro "${macro.name}" failed: ${e.message}`);
    } finally {
      lastFinished.set(macro.id, now());
      state = STATES.IDLE;
      current = null;
      emit();
    }
    return result;
  }

  // source: 'ui' | 'hotkey' | 'pixel' | 'schedule' | 'launch'
  function request(macroId, source, opts = {}) {
    if (source !== 'ui' && isDisabled()) return Promise.resolve(reject('disabled', 'Macro triggers are disabled.'));
    if (isRecording()) return Promise.resolve(reject('recording', 'A recording is in progress.'));
    if (state === STATES.STOPPING) return Promise.resolve(reject('stopping', 'The previous macro is still stopping.'));

    if (state === STATES.PLAYING) {
      if (source === 'hotkey' && current && current.macroId === macroId) {
        stop();
        return Promise.resolve({ status: 'stopping' });
      }
      return Promise.resolve(reject('busy', 'Another macro is already running. Stop it first.'));
    }

    if ((source === 'pixel' || source === 'schedule') && now() - (lastFinished.get(macroId) || 0) < TRIGGER_COOLDOWN_MS) {
      return Promise.resolve(reject('cooldown', 'Ignored: this macro just finished.'));
    }

    const macro = getMacro(macroId);
    if (!macro) return Promise.resolve(reject('missing', 'Macro not found.'));
    const issues = validate(macro, listMacros());
    const errors = issues.filter((i) => i.level === 'error');
    if (errors.length) {
      const msg = errors.map((i) => (i.step ? `Step ${i.step}: ${i.message}` : i.message)).join(' ');
      recordResult(macro.id, { ok: false, error: msg.slice(0, 300), durationMs: 0 });
      if (source !== 'ui') notify(`Macro "${macro.name}" was not run: ${msg}`);
      return Promise.resolve(reject('invalid', msg));
    }
    return run(macro, source, opts);
  }

  // The editor's "Test step": a single action, never while anything else is active.
  async function runSingle(action) {
    if (state !== STATES.IDLE) return reject('busy', 'A macro is running. Stop it first.');
    if (isRecording()) return reject('recording', 'A recording is in progress.');
    state = STATES.PLAYING;
    current = { macroId: null, source: 'test', startedAt: now() };
    emit();
    try {
      await player.runSingle(action);
      return { status: 'finished', ok: true };
    } catch (e) {
      return { status: 'finished', ok: false, error: e.message };
    } finally {
      state = STATES.IDLE;
      current = null;
      emit();
    }
  }

  function stop() {
    if (state !== STATES.PLAYING) return false;
    state = STATES.STOPPING;
    emit();
    player.stop();
    return true;
  }

  async function panic() {
    if (state === STATES.PLAYING) { state = STATES.STOPPING; emit(); }
    await player.panicReleaseAll();
  }

  return {
    request, runSingle, stop, panic,
    getState: () => ({ state, macroId: current?.macroId ?? null, source: current?.source ?? null }),
    isBusy: () => state !== STATES.IDLE,
  };
}

module.exports = { createController, STATES, TRIGGER_COOLDOWN_MS };
