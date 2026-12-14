// Argument coercion for IPC handlers. The renderer is treated as untrusted:
// every value is checked in the main process before use.
class ArgError extends Error {}

const ID_RE = /^[\w.-]{1,100}$/;

function userId(v) {
  const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n <= 0) throw new ArgError('Invalid account id.');
  return n;
}

function userIdList(v, max = 500) {
  if (!Array.isArray(v) || v.length > max) throw new ArgError('Invalid account list.');
  return v.map(userId);
}

function string(v, { max = 1000, min = 0, name = 'Value' } = {}) {
  if (typeof v !== 'string' || v.length < min || v.length > max) throw new ArgError(`${name} must be text of ${min}–${max} characters.`);
  return v;
}

function bool(v, name = 'Value') {
  if (typeof v !== 'boolean') throw new ArgError(`${name} must be true or false.`);
  return v;
}

function int(v, { min = -Infinity, max = Infinity, name = 'Value' } = {}) {
  if (!Number.isInteger(v) || v < min || v > max) throw new ArgError(`${name} must be a whole number.`);
  return v;
}

function oneOf(v, allowed, name = 'Value') {
  if (!allowed.includes(v)) throw new ArgError(`${name} must be one of: ${allowed.join(', ')}.`);
  return v;
}

function placeId(v) {
  const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n <= 0) throw new ArgError('Invalid place id.');
  return n;
}

module.exports = { ArgError, userId, userIdList, placeId, oneOf, string, bool, int };
