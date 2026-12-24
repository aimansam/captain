// Group dated items under day headings (Today, Yesterday, then dates), newest first.

const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Today, Yesterday, a weekday within the week, or a date. */
export function dayLabel(ms, now = Date.now()) {
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Date(ms).toLocaleDateString(undefined, { weekday: 'long' });
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: days > 300 ? 'numeric' : undefined });
}

/** [{ key, label, items }] newest day first, items newest first; undated items go last. */
export function groupByDay(items, at, now = Date.now()) {
  const groups = new Map();
  const sorted = [...items].sort((a, b) => (at(b) || 0) - (at(a) || 0));
  for (const item of sorted) {
    const t = at(item);
    const key = t ? dayStart(t) : 0;
    if (!groups.has(key)) groups.set(key, { key, label: t ? dayLabel(t, now) : 'Earlier', items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()];
}
