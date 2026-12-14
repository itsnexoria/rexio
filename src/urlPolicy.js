// Decides which URLs the renderer may ask the main process to open.
const ALLOWED_EXTERNAL_HOSTS = [
  'github.com',
  'www.roblox.com',
  'roblox.com',
  'sober.vinegarhq.org',
  'vinegarhq.org',
];

function hostAllowed(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_EXTERNAL_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
}

// Only https + allowlisted hosts, no embedded credentials, sane length.
function isSafeExternalUrl(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 2048) return false;
  let u;
  try {
    u = new URL(input);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  return hostAllowed(u.hostname);
}

// The Roblox login window may only stay on Roblox pages.
function isRobloxUrl(input) {
  try {
    const u = new URL(input);
    return u.protocol === 'https:' && (u.hostname === 'roblox.com' || u.hostname.endsWith('.roblox.com'));
  } catch {
    return false;
  }
}

module.exports = { isSafeExternalUrl, isRobloxUrl, ALLOWED_EXTERNAL_HOSTS };
