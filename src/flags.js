// Pure validation for the FastFlag / platform config editor.
const FLAG_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_FLAGS = 2000;
const MAX_STRING = 512;

// Sober's general (non-FastFlag) settings the UI exposes, with their types.
const SOBER_GENERAL = {
  discord_rpc_enabled: 'bool', discord_rpc_show_join_button: 'bool', enable_gamemode: 'bool',
  enable_hidpi: 'bool', allow_gamepad_permission: 'bool', close_on_leave: 'bool',
  server_location_indicator_enabled: 'bool', use_console_experience: 'bool', use_libsecret: 'bool',
  use_opengl: 'bool', enable_mobile_home_screen: 'bool',
  graphics_optimization_mode: ['performance', 'balanced', 'quality'],
  touch_mode: ['off', 'fake-off', 'on'],
};

// "true"/"123"/"1.5" → typed JSON values; anything else stays a string.
function parseFlagValue(str) {
  if (typeof str !== 'string') return str;
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}

function checkFlagName(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Flag name can\'t be empty.';
  if (FORBIDDEN_NAMES.has(name)) return `"${name}" isn't allowed as a flag name.`;
  if (!FLAG_NAME_RE.test(name)) return 'Flag names may only contain letters, digits and underscores, and must start with a letter.';
  return null;
}

function checkFlagValue(v) {
  if (typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? null : 'Value must be a finite number.';
  if (typeof v === 'string') return v.length <= MAX_STRING ? null : `Value is too long (max ${MAX_STRING} characters).`;
  return 'Value must be true/false, a number, or text.';
}

// Returns { ok, errors: string[], fflags } where fflags is a clean copy.
function validateFlags(fflags) {
  const errors = [];
  const out = {};
  if (fflags === null || typeof fflags !== 'object' || Array.isArray(fflags)) return { ok: false, errors: ['FastFlags must be an object.'], fflags: {} };
  const keys = Object.keys(fflags);
  if (keys.length > MAX_FLAGS) errors.push(`Too many flags (${keys.length}); the limit is ${MAX_FLAGS}.`);
  for (const k of keys) {
    const ne = checkFlagName(k);
    if (ne) { errors.push(`${k.slice(0, 40)}: ${ne}`); continue; }
    const ve = checkFlagValue(fflags[k]);
    if (ve) { errors.push(`${k}: ${ve}`); continue; }
    out[k] = fflags[k];
  }
  return { ok: errors.length === 0, errors, fflags: out };
}

// Applies the renderer's edits on top of what is currently on disk, touching
// only fields Rexio manages. Unknown fields already in the file survive.
function applySoberEdits(current, edits) {
  const errors = [];
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) return { ok: false, errors: ['Invalid settings payload.'], config: current };
  const next = { ...current };
  for (const [key, spec] of Object.entries(SOBER_GENERAL)) {
    if (!(key in edits)) continue;
    const v = edits[key];
    if (spec === 'bool') {
      if (typeof v !== 'boolean') errors.push(`${key} must be on or off.`);
      else next[key] = v;
    } else if (!spec.includes(v)) {
      errors.push(`${key} must be one of ${spec.join(', ')}.`);
    } else {
      next[key] = v;
    }
  }
  if ('fflags' in edits) {
    const f = validateFlags(edits.fflags);
    errors.push(...f.errors);
    if (f.ok) next.fflags = f.fflags;
  }
  return { ok: errors.length === 0, errors, config: next };
}

// ---- presets ----------------------------------------------------------
// Common community flags. Roblox changes which flags it honors without notice,
// so the UI labels these as "may stop working" and only ever adds them to the
// unsaved working copy.
const PRESETS = [
  { id: 'fps-144', name: 'FPS cap: 144', desc: 'Raises the frame-rate cap to 144.', flags: { DFIntTaskSchedulerTargetFps: 144 } },
  { id: 'fps-240', name: 'FPS cap: 240', desc: 'Raises the frame-rate cap to 240.', flags: { DFIntTaskSchedulerTargetFps: 240 } },
  { id: 'fps-max', name: 'FPS cap: uncapped', desc: 'Effectively removes the frame-rate cap.', flags: { DFIntTaskSchedulerTargetFps: 9999 } },
  { id: 'quality-low', name: 'Lowest graphics quality', desc: 'Forces the lowest quality level for more FPS on weak hardware.', flags: { DFIntDebugFRMQualityLevelOverride: 1 } },
  { id: 'no-shadows', name: 'Disable shadows', desc: 'Turns shadow intensity off.', flags: { FIntRenderShadowIntensity: 0 } },
  { id: 'vulkan', name: 'Prefer Vulkan', desc: 'Asks the Windows client to render with Vulkan.', platform: 'win32', flags: { FFlagDebugGraphicsPreferVulkan: true } },
  { id: 'd3d11', name: 'Prefer Direct3D 11', desc: 'Asks the Windows client to render with Direct3D 11.', platform: 'win32', flags: { FFlagDebugGraphicsPreferD3D11: true } },
];

// ---- import / export ---------------------------------------------------
const MAX_IMPORT_BYTES = 1024 * 1024;

// Accepts either a flat {"Flag": value} object (Windows ClientAppSettings.json,
// what Rexio exports) or a Sober-style { "fflags": {...} } wrapper.
function parseFlagImport(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, errors: ['The file is empty.'], fflags: {} };
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, errors: ['That file is too large to be a flag list.'], fflags: {} };
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return { ok: false, errors: ['The file is not valid JSON.'], fflags: {} }; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, errors: ['Expected a JSON object of flags.'], fflags: {} };
  const source = data.fflags && typeof data.fflags === 'object' && !Array.isArray(data.fflags) ? data.fflags : data;
  return validateFlags(source);
}

module.exports = {
  FLAG_NAME_RE, SOBER_GENERAL, PRESETS, MAX_IMPORT_BYTES, parseFlagValue, checkFlagName, checkFlagValue, validateFlags, applySoberEdits, parseFlagImport,
};
