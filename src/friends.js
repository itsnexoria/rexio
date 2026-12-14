// Pure helpers for the friends overview: given each Rexio account's friend list,
// work out which of your own accounts are friends with each other and a de-duplicated
// list of everyone else, with the accounts that know them. No network, no Electron.

function buildOverview(accounts, friendLists, { maxFriends = 500 } = {}) {
  const own = new Map(accounts.map((a) => [a.userId, a]));
  const linkKeys = new Set();
  const links = [];
  const byId = new Map();
  const summaries = [];

  for (const a of accounts) {
    const list = friendLists.get(a.userId);
    if (!Array.isArray(list)) { summaries.push({ userId: a.userId, friendCount: null }); continue; }
    summaries.push({ userId: a.userId, friendCount: list.length });
    for (const f of list) {
      if (own.has(f.id)) {
        const [x, y] = a.userId < f.id ? [a.userId, f.id] : [f.id, a.userId];
        const key = `${x}:${y}`;
        if (!linkKeys.has(key)) { linkKeys.add(key); links.push({ a: x, b: y }); }
        continue;
      }
      let entry = byId.get(f.id);
      if (!entry) { entry = { userId: f.id, name: f.name, displayName: f.displayName || f.name, via: [] }; byId.set(f.id, entry); }
      if (!entry.via.includes(a.userId)) entry.via.push(a.userId);
    }
  }

  let friends = [...byId.values()];
  const total = friends.length;
  // Most-shared friends first so the cap drops the least interesting ones.
  friends.sort((x, y) => y.via.length - x.via.length || x.displayName.localeCompare(y.displayName));
  friends = friends.slice(0, maxFriends);
  return { links, friends, total, accounts: summaries };
}

const statusRank = (type) => (type === 2 || type === 3 ? 0 : type === 1 ? 1 : 2);

function sortFriends(friends) {
  return [...friends].sort((x, y) => statusRank(x.presence?.userPresenceType) - statusRank(y.presence?.userPresenceType)
    || y.via.length - x.via.length || x.displayName.localeCompare(y.displayName));
}

module.exports = { buildOverview, sortFriends };
