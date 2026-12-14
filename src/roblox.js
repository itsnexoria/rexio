const https = require('https');

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_RATE_LIMIT_MS = 60000;
const CHUNK = 100;                      // Roblox batch endpoints accept up to 100 ids

// kind: 'auth' | 'ratelimit' | 'network' | 'server' | 'malformed' | 'client'
// Messages are user-safe: they never contain cookies, tickets or response bodies.
class RobloxError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'RobloxError';
    this.kind = kind;
    Object.assign(this, extra);
    if (kind === 'auth') this.code = 'COOKIE_EXPIRED';
  }
}

let rateLimitedUntil = 0; // set on any 429; background refreshes back off until then

function rawRequest(opts, body, { timeoutMs = REQUEST_TIMEOUT_MS, maxBytes = MAX_RESPONSE_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = https.request(opts, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          req.destroy();
          finish(reject, new RobloxError('malformed', 'Roblox sent an unexpectedly large response.'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => finish(reject, new RobloxError('network', 'The connection to Roblox was interrupted.')));
    });
    // Hard overall deadline (socket timeouts alone don't cover a server that trickles bytes).
    const timer = setTimeout(() => {
      req.destroy();
      finish(reject, new RobloxError('network', `Roblox didn't respond within ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    req.on('error', (e) => finish(reject, new RobloxError('network', `Couldn't reach Roblox (${e.code || 'network error'}). Check your internet connection.`)));
    if (body) req.write(body);
    req.end();
  });
}

// Every request starts at least PACE_GAP_MS after the previous one, so bursts (7 accounts x
// presence + friends + avatars) never hammer Roblox. Tests set the gap to 0.
let paceGapMs = 120;
let nextSlot = 0;
async function pace() {
  if (paceGapMs <= 0) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + paceGapMs;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

async function request(opts, body, o) {
  await pace();
  const res = await rawRequest(opts, body, o);
  if (res.status >= 200 && res.status < 300) consecutive429 = 0;
  return res;
}

// Repeated 429s back off exponentially (5s, 10s, 20s, 40s, 60s) unless Roblox says how long to wait.
let consecutive429 = 0;
let rateLimitListener = null;

function retryAfterMs(headers) {
  const v = Number(headers['retry-after']);
  if (Number.isFinite(v) && v > 0) return Math.min(v * 1000, MAX_RATE_LIMIT_MS);
  return Math.min(5000 * 2 ** Math.max(0, consecutive429 - 1), MAX_RATE_LIMIT_MS);
}

// Called with the timestamp the limit lifts at, each time Roblox returns a 429.
function onRateLimit(cb) { rateLimitListener = typeof cb === 'function' ? cb : null; }
function getRateLimit() { return { until: Date.now() < rateLimitedUntil ? rateLimitedUntil : null }; }

// Turns a non-2xx response into the right RobloxError. Never retries a 429.
function classify(res, what) {
  const s = res.status;
  if (s >= 200 && s < 300) return null;
  if (s === 429) {
    consecutive429 += 1;
    const wait = retryAfterMs(res.headers);
    rateLimitedUntil = Date.now() + wait;
    try { if (rateLimitListener) rateLimitListener(rateLimitedUntil); } catch { /* listener must never break a request */ }
    return new RobloxError('ratelimit', `Roblox is rate-limiting requests (${what}). Try again in ${Math.ceil(wait / 1000)}s.`, { retryAfterMs: wait, status: s });
  }
  if (s === 401 || s === 403) return new RobloxError('auth', 'Session expired — please log in again.', { status: s });
  if (s >= 500) return new RobloxError('server', `Roblox had a server problem (${what}, HTTP ${s}). Try again shortly.`, { status: s });
  return new RobloxError('client', `Roblox rejected the request (${what}, HTTP ${s}).`, { status: s });
}

function parseJson(res, what) {
  try {
    return JSON.parse(res.body);
  } catch {
    throw new RobloxError('malformed', `Roblox returned an unreadable response (${what}).`);
  }
}

function checkBackground(background) {
  if (background && Date.now() < rateLimitedUntil) {
    throw new RobloxError('ratelimit', 'Roblox is rate-limiting requests; skipping this refresh.', { retryAfterMs: rateLimitedUntil - Date.now() });
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieHeader = (cookie) => `.ROBLOSECURITY=${cookie}`;
const isPositiveInt = (n) => Number.isSafeInteger(n) && n > 0;

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// Authenticated POST that handles Roblox's CSRF handshake (first call returns
// 403 + X-CSRF-TOKEN; the same call is repeated with the token).
async function authedPost(hostname, path, cookie, body, extraHeaders = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const opts = {
    hostname, path, method: 'POST',
    headers: {
      Cookie: cookieHeader(cookie),
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      ...extraHeaders,
    },
  };
  let res = await request(opts, payload || undefined);
  const csrf = res.headers['x-csrf-token'];
  if (csrf && (res.status === 403 || res.status === 401)) {
    res = await request({ ...opts, headers: { ...opts.headers, 'X-CSRF-TOKEN': csrf } }, payload || undefined);
  }
  return res;
}

async function getUserInfo(cookie, { background = false } = {}) {
  checkBackground(background);
  const res = await request({ hostname: 'users.roblox.com', path: '/v1/users/authenticated', method: 'GET', headers: { Cookie: cookieHeader(cookie) } });
  const err = classify(res, 'account check');
  if (err) throw err;
  const j = parseJson(res, 'account check');
  if (!j || !isPositiveInt(j.id) || typeof j.name !== 'string' || !j.name) throw new RobloxError('malformed', 'Roblox returned incomplete account details.');
  return { id: j.id, name: j.name, displayName: typeof j.displayName === 'string' && j.displayName ? j.displayName : j.name };
}

async function getAuthTicket(cookie, attempt = 0) {
  let res;
  try {
    res = await authedPost('auth.roblox.com', '/v1/authentication-ticket', cookie, undefined, { Referer: 'https://www.roblox.com/' });
  } catch (e) {
    if (e.kind === 'network' && attempt === 0) { await delay(800); return getAuthTicket(cookie, 1); }
    throw e;
  }
  const ticket = res.headers['rbx-authentication-ticket'];
  if (ticket && typeof ticket === 'string') return ticket;

  const err = classify(res, 'launch ticket') || new RobloxError('malformed', 'Roblox did not return a launch ticket.');
  // Retry once on a transient server hiccup only — never on auth failures or rate limits.
  if ((err.kind === 'server' || err.kind === 'malformed') && attempt === 0) {
    await delay(800);
    return getAuthTicket(cookie, 1);
  }
  throw err;
}

function buildLaunchUri(ticket) {
  return 'roblox-player:1+launchmode:app+gameinfo:' + encodeURIComponent(ticket)
    + '+launchtime:' + Date.now()
    + '+browsertrackerid:0+robloxLocale:en_us+gameLocale:en_us+channel:';
}

function buildJoinPlaceUri(ticket, placeId) {
  if (!isPositiveInt(placeId)) throw new RobloxError('client', 'That place id is invalid.');
  const placeLauncherUrl = `https://www.roblox.com/Game/PlaceLauncher.ashx?request=RequestGame&browserTrackerId=0&placeId=${placeId}&isPlayTogetherGame=false`;
  return 'roblox-player:1+launchmode:play+gameinfo:' + encodeURIComponent(ticket)
    + '+launchtime:' + Date.now()
    + '+placelauncherurl:' + encodeURIComponent(placeLauncherUrl)
    + '+browsertrackerid:0+robloxLocale:en_us+gameLocale:en_us+channel:';
}

// Joins the server a friend is currently in. Roblox decides whether that is allowed
// (the launching account must be their friend and they must allow joins).
function buildFollowUserUri(ticket, targetUserId) {
  if (!isPositiveInt(targetUserId)) throw new RobloxError('client', 'That user id is invalid.');
  const placeLauncherUrl = `https://www.roblox.com/Game/PlaceLauncher.ashx?request=RequestFollowUser&browserTrackerId=0&userId=${targetUserId}`;
  return 'roblox-player:1+launchmode:play+gameinfo:' + encodeURIComponent(ticket)
    + '+launchtime:' + Date.now()
    + '+placelauncherurl:' + encodeURIComponent(placeLauncherUrl)
    + '+browsertrackerid:0+robloxLocale:en_us+gameLocale:en_us+channel:';
}

// Place id -> name. The multiget endpoint needs a logged-in cookie these days, so it is tried
// with one when given; anything it can't answer falls back to the public universe lookup.
async function getPlaceNames(placeIds, cookie = null) {
  const ids = [...new Set(placeIds.filter(isPositiveInt))];
  const map = {};
  for (const part of chunk(ids, CHUNK)) {
    checkBackground(true);
    const headers = cookie ? { Cookie: cookieHeader(cookie) } : undefined;
    try {
      const res = await request({ hostname: 'games.roblox.com', path: `/v1/games/multiget-place-details?placeIds=${part.join(',')}`, method: 'GET', headers });
      const err = classify(res, 'place names');
      if (err) throw err;
      const json = parseJson(res, 'place names');
      (Array.isArray(json) ? json : []).forEach((p) => {
        if (p && isPositiveInt(p.placeId) && typeof p.name === 'string') map[p.placeId] = p.name.slice(0, 100);
      });
    } catch (e) {
      if (e.kind === 'network' || e.kind === 'ratelimit') throw e; // anything else: try the public route below
    }
  }
  const missing = ids.filter((id) => !map[id]).slice(0, 20);
  if (missing.length) Object.assign(map, await getPlaceNamesPublic(missing));
  return map;
}

// Public, no cookie: place -> universe -> game name.
async function getPlaceNamesPublic(placeIds) {
  const universeToPlace = new Map();
  for (const placeId of placeIds) {
    const res = await request({ hostname: 'apis.roblox.com', path: `/universes/v1/places/${placeId}/universe`, method: 'GET' });
    if (res.status === 404 || res.status === 400) continue;
    const err = classify(res, 'game lookup');
    if (err) throw err;
    const json = parseJson(res, 'game lookup');
    if (json && isPositiveInt(json.universeId)) universeToPlace.set(json.universeId, placeId);
  }
  const map = {};
  if (!universeToPlace.size) return map;
  const res = await request({ hostname: 'games.roblox.com', path: `/v1/games?universeIds=${[...universeToPlace.keys()].join(',')}`, method: 'GET' });
  const err = classify(res, 'game lookup');
  if (err) throw err;
  const json = parseJson(res, 'game lookup');
  (Array.isArray(json?.data) ? json.data : []).forEach((g) => {
    const placeId = universeToPlace.get(g?.id);
    if (placeId && typeof g.name === 'string' && g.name) map[placeId] = g.name.slice(0, 100);
  });
  return map;
}

// Only https avatar images from Roblox's CDN are ever handed to the renderer.
function isRobloxCdnImage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'rbxcdn.com' || u.hostname.endsWith('.rbxcdn.com'));
  } catch {
    return false;
  }
}

async function getAvatarHeadshots(userIds) {
  const ids = [...new Set(userIds.filter(isPositiveInt))];
  const map = {};
  for (const part of chunk(ids, CHUNK)) {
    checkBackground(true);
    const res = await request({ hostname: 'thumbnails.roblox.com', path: `/v1/users/avatar-headshot?userIds=${part.join(',')}&size=150x150&format=Png&isCircular=false`, method: 'GET' });
    const err = classify(res, 'avatars');
    if (err) throw err;
    const json = parseJson(res, 'avatars');
    (Array.isArray(json?.data) ? json.data : []).forEach((d) => {
      if (d && d.state === 'Completed' && isPositiveInt(d.targetId) && isRobloxCdnImage(d.imageUrl)) map[d.targetId] = d.imageUrl;
    });
  }
  return map;
}

// Game icons for saved places (same CDN-only rule as avatars).
async function getGameIcons(placeIds) {
  const ids = [...new Set(placeIds.filter(isPositiveInt))];
  const map = {};
  for (const part of chunk(ids, CHUNK)) {
    checkBackground(true);
    const res = await request({ hostname: 'thumbnails.roblox.com', path: `/v1/places/gameicons?placeIds=${part.join(',')}&size=150x150&format=Png&isCircular=false`, method: 'GET' });
    const err = classify(res, 'game icons');
    if (err) throw err;
    const json = parseJson(res, 'game icons');
    (Array.isArray(json?.data) ? json.data : []).forEach((d) => {
      if (d && d.state === 'Completed' && isPositiveInt(d.targetId) && isRobloxCdnImage(d.imageUrl)) map[d.targetId] = d.imageUrl;
    });
  }
  return map;
}

// userPresenceType: 0 Offline, 1 Online, 2 InGame, 3 InStudio
async function getPresence(cookie, userIds, { background = false } = {}) {
  checkBackground(background);
  const ids = [...new Set(userIds.filter(isPositiveInt))];
  const map = {};
  for (const part of chunk(ids, CHUNK)) {
    const res = await authedPost('presence.roblox.com', '/v1/presence/users', cookie, { userIds: part });
    const err = classify(res, 'presence');
    if (err) throw err;
    const json = parseJson(res, 'presence');
    (Array.isArray(json?.userPresences) ? json.userPresences : []).forEach((p) => {
      if (!p || !isPositiveInt(p.userId)) return;
      map[p.userId] = {
        userId: p.userId,
        userPresenceType: Number.isInteger(p.userPresenceType) ? p.userPresenceType : 0,
        lastLocation: typeof p.lastLocation === 'string' ? p.lastLocation.slice(0, 100) : '',
        placeId: isPositiveInt(p.placeId) ? p.placeId : null,
        rootPlaceId: isPositiveInt(p.rootPlaceId) ? p.rootPlaceId : null,
      };
    });
  }
  return map;
}

const MAX_FRIENDS = 1000;

// Public user lookup by id (names for friend entries that came back without one).
async function getUsersByIds(userIds) {
  const ids = [...new Set(userIds.filter(isPositiveInt))];
  const map = {};
  for (const part of chunk(ids, CHUNK)) {
    const payload = JSON.stringify({ userIds: part, excludeBannedUsers: false });
    const res = await request({ hostname: 'users.roblox.com', path: '/v1/users', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, payload);
    const err = classify(res, 'user lookup');
    if (err) throw err;
    const json = parseJson(res, 'user lookup');
    (Array.isArray(json?.data) ? json.data : []).forEach((u) => {
      if (u && isPositiveInt(u.id) && typeof u.name === 'string' && u.name) {
        map[u.id] = { name: u.name.slice(0, 64), displayName: typeof u.displayName === 'string' && u.displayName ? u.displayName.slice(0, 64) : u.name.slice(0, 64) };
      }
    });
  }
  return map;
}

async function getFriendCount(cookie, userId) {
  const res = await request({ hostname: 'friends.roblox.com', path: `/v1/users/${userId}/friends/count`, method: 'GET', headers: { Cookie: cookieHeader(cookie) } });
  if (classify(res, 'friend count')) return null;
  const json = parseJson(res, 'friend count');
  return Number.isInteger(json?.count) && json.count >= 0 ? json.count : null;
}

// The full friend list of one user. Tolerant of response shapes: entries may be objects with or
// without names (or bare ids); missing names are looked up. An empty list that contradicts
// Roblox's own friend count is reported as an error instead of silently showing "0 friends".
async function getFriends(cookie, userId, { background = false } = {}) {
  checkBackground(background);
  if (!isPositiveInt(userId)) throw new RobloxError('client', 'That user id is invalid.');
  const res = await request({ hostname: 'friends.roblox.com', path: `/v1/users/${userId}/friends`, method: 'GET', headers: { Cookie: cookieHeader(cookie) } });
  const err = classify(res, 'friends');
  if (err) throw err;
  const json = parseJson(res, 'friends');
  const raw = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : null;
  if (!raw) throw new RobloxError('malformed', 'Roblox returned an unreadable friends list.');

  const seen = new Set();
  const entries = [];
  for (const f of raw) {
    const id = isPositiveInt(f) ? f : isPositiveInt(f?.id) ? f.id : isPositiveInt(f?.userId) ? f.userId : null;
    if (!id || seen.has(id) || (f && f.isDeleted === true)) continue;
    seen.add(id);
    const name = typeof f?.name === 'string' && f.name ? f.name.slice(0, 64) : null;
    const displayName = typeof f?.displayName === 'string' && f.displayName ? f.displayName.slice(0, 64) : null;
    entries.push({ id, name, displayName });
    if (entries.length >= MAX_FRIENDS) break;
  }

  if (entries.length === 0) {
    const count = await getFriendCount(cookie, userId).catch(() => null);
    if (count && count > 0) throw new RobloxError('malformed', `Roblox says this account has ${count} friends but returned none, so the list couldn't be read.`);
    return [];
  }

  const missing = entries.filter((e) => !e.name).map((e) => e.id);
  if (missing.length) {
    const users = await getUsersByIds(missing).catch(() => ({}));
    entries.forEach((e) => { if (!e.name && users[e.id]) { e.name = users[e.id].name; e.displayName = e.displayName || users[e.id].displayName; } });
  }
  return entries.map((e) => ({ id: e.id, name: e.name || `User ${e.id}`, displayName: e.displayName || e.name || `User ${e.id}` }));
}

async function getRobuxBalance(cookie, { background = false } = {}) {
  checkBackground(background);
  const res = await request({ hostname: 'economy.roblox.com', path: '/v1/user/currency', method: 'GET', headers: { Cookie: cookieHeader(cookie) } });
  const err = classify(res, 'Robux balance');
  if (err) throw err;
  const j = parseJson(res, 'Robux balance');
  if (typeof j?.robux !== 'number' || !Number.isFinite(j.robux)) throw new RobloxError('malformed', 'Roblox returned an unreadable Robux balance.');
  return j.robux;
}

module.exports = {
  RobloxError, getUserInfo, getAuthTicket, buildLaunchUri, buildJoinPlaceUri, buildFollowUserUri,
  getAvatarHeadshots, getPresence, getPlaceNames, getUsersByIds, getGameIcons, getFriends, getRobuxBalance, isRobloxCdnImage,
  onRateLimit, getRateLimit,
  _internals: { classify, request, chunk, resetRateLimit: () => { rateLimitedUntil = 0; consecutive429 = 0; }, setPaceGap: (ms) => { paceGapMs = ms; nextSlot = 0; } },
};
