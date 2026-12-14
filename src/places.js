// Turns whatever a person pastes (a place id, a roblox.com game URL, a share URL
// with ?placeId=) into a numeric place id. Pure, so it is unit-tested.
const isId = (n) => Number.isSafeInteger(n) && n > 0;

function parsePlaceInput(input) {
  if (typeof input === 'number') return isId(input) ? input : null;
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || text.length > 2048) return null;
  if (/^\d{1,15}$/.test(text)) { const n = Number(text); return isId(n) ? n : null; }

  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'roblox.com' && !host.endsWith('.roblox.com')) return null;

  const fromQuery = u.searchParams.get('placeId');
  if (fromQuery && /^\d{1,15}$/.test(fromQuery)) { const n = Number(fromQuery); if (isId(n)) return n; }
  const m = /\/games\/(\d{1,15})(?:[/?#]|$)/.exec(u.pathname);
  if (m) { const n = Number(m[1]); if (isId(n)) return n; }
  return null;
}

module.exports = { parsePlaceInput };
