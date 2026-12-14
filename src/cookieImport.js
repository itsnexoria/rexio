// Turns pasted text or a file's contents into a de-duplicated list of .ROBLOSECURITY cookies.
// Pure and Electron-free so it can be unit-tested. Cookies are never logged or echoed anywhere.

const MAX_LINES = 100;
const WARNING_RE = /_\|WARNING:[^\s"';,]+/;
const looksLikeCookie = (c) => c.length >= 100 && c.length <= 8192 && /^[\x21-\x7e]+$/.test(c) && !/[;,]/.test(c);

function parseCookieText(text) {
  if (typeof text !== 'string') return { cookies: [], rejected: 0, truncated: false };
  const cookies = [];
  const seen = new Set();
  let rejected = 0;
  let truncated = false;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    // Accepts "cookie", ".ROBLOSECURITY=cookie", "user:pass:cookie" and quoted variants.
    const m = WARNING_RE.exec(line);
    if (m) line = m[0];
    else line = line.replace(/^["']|["']$/g, '').replace(/^\.?ROBLOSECURITY=/i, '');
    if (!looksLikeCookie(line)) { rejected += 1; continue; }
    if (seen.has(line)) continue;
    if (cookies.length >= MAX_LINES) { truncated = true; break; }
    seen.add(line);
    cookies.push(line);
  }
  return { cookies, rejected, truncated };
}

module.exports = { parseCookieText, MAX_LINES };
