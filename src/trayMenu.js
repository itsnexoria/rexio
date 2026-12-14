// Builds the tray's quick-launch menu as plain data (no Electron), so the layout rules are testable:
//   * no groups  -> flat list, favourites first
//   * with groups -> favourites on top, one submenu per group, then an "Ungrouped" submenu
// Accounts whose session expired are shown disabled instead of failing at launch time.

const DOTS = { 0: '⚪', 1: '🟢', 2: '🎮', 3: '🎮' };

function buildTrayModel(accounts, presence = {}, { expired = new Set(), maxTop = 25, maxPerGroup = 25, maxFavourites = 10, maxGroups = 20 } = {}) {
  const name = (a) => a.displayName || a.username;
  const byFavThenName = (a, b) => Number(b.favorite) - Number(a.favorite) || name(a).localeCompare(name(b), undefined, { sensitivity: 'base' });

  const item = (a, { top }) => {
    const dot = DOTS[presence[a.userId]?.userPresenceType] || '';
    const star = a.favorite ? '★ ' : '';
    if (expired.has(a.userId)) return { kind: 'account', userId: a.userId, label: `⚠ ${name(a)} — log in again`, enabled: false };
    return { kind: 'account', userId: a.userId, label: `${star}${dot ? `${dot} ` : ''}${top ? 'Launch ' : ''}${name(a)}`, enabled: true };
  };

  const capped = (list, max, top) => {
    const out = list.slice(0, max).map((a) => item(a, { top }));
    if (list.length > max) out.push({ kind: 'note', label: `…and ${list.length - max} more (open Rexio)`, enabled: false });
    return out;
  };

  if (!accounts.length) return [{ kind: 'note', label: 'No accounts yet', enabled: false }];

  const groups = [...new Set(accounts.map((a) => a.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  if (!groups.length) return capped([...accounts].sort(byFavThenName), maxTop, true);

  const model = [];
  const favourites = accounts.filter((a) => a.favorite).sort(byFavThenName);
  if (favourites.length) {
    model.push(...capped(favourites, maxFavourites, true), { kind: 'separator' });
  }
  groups.slice(0, maxGroups).forEach((g) => {
    const members = accounts.filter((a) => a.group === g).sort(byFavThenName);
    model.push({ kind: 'submenu', label: `${g}  (${members.length})`, items: capped(members, maxPerGroup, false) });
  });
  const ungrouped = accounts.filter((a) => !a.group).sort(byFavThenName);
  if (ungrouped.length) model.push({ kind: 'submenu', label: `Ungrouped  (${ungrouped.length})`, items: capped(ungrouped, maxPerGroup, false) });
  return model;
}

module.exports = { buildTrayModel };
