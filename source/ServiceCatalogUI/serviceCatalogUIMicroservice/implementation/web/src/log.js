const MAX_SHOWN = 1000;

/** Adds new entries. Two reads can overlap, so an entry may arrive twice. */
export function mergeLog(old, added) {
  const last = old.at(-1)?.id || 0;
  const fresh = added.filter(({ id }) => id > last);
  return fresh.length ? [...old, ...fresh].slice(-MAX_SHOWN) : old;
}

export function filterLog(entries, filter) {
  if (filter === 'all') return entries;
  return entries.filter((entry) => (filter === 'rejected' ? entry.rejected : entry.to === filter));
}
