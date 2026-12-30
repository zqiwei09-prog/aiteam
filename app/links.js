/** Reads an invitation link such as http://host:4317/#token=ath_… or returns null. */
export function parseTeamLink(text) {
  let url;
  try { url = new URL(String(text).trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  if (!/^ath_[A-Za-z0-9_-]{20,}$/.test(token ?? '')) return null;
  return { href: `${url.origin}/#token=${token}`, host: url.host };
}

/** The page puts the number of waiting items in its title: "(3) AIteam". */
export const waitingCount = (title) => Number(/^\((\d+)\)/.exec(title)?.[1] ?? 0);

/** The address teammates can reach. Skips VPN and proxy adapters, whose addresses only work on this Mac. */
export function lanAddress(interfaces) {
  const all = Object.entries(interfaces).flatMap(([name, list]) => list.filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address })));
  const home = all.filter((i) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address));
  return (home.find((i) => i.name.startsWith('en')) ?? home[0] ?? all[0])?.address ?? null;
}
