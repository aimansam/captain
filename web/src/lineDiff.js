// Line diff for reviewing a compose edit before it is saved: LCS over lines, then hunks with a
// few lines of context. Compose files are small; past MAX_CELLS the diff falls back to showing
// the whole old file removed and the new one added, which is still correct, just less tidy.

const MAX_CELLS = 4_000_000;

/** [{ t: 'ctx' | 'add' | 'rem', s, a?, b? }] where a/b are 1-based line numbers in old/new. */
export function diffLines(before, after) {
  const a = String(before).split(/\r?\n/);
  const b = String(after).split(/\r?\n/);
  // Trim the common head and tail first: an edit usually touches a few lines in the middle.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);

  const out = a.slice(0, head).map((s, i) => ({ t: 'ctx', s, a: i + 1, b: i + 1 }));
  if (x.length * y.length > MAX_CELLS) {
    x.forEach((s, i) => out.push({ t: 'rem', s, a: head + i + 1 }));
    y.forEach((s, i) => out.push({ t: 'add', s, b: head + i + 1 }));
  } else {
    // lcs[i][j] = length of the LCS of x[i..] and y[j..]
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) {
        lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        out.push({ t: 'ctx', s: x[i], a: head + i + 1, b: head + j + 1 });
        i += 1;
        j += 1;
      } else if (i < x.length && (j >= y.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
        out.push({ t: 'rem', s: x[i], a: head + i + 1 }); // removals first, like a unified diff
        i += 1;
      } else {
        out.push({ t: 'add', s: y[j], b: head + j + 1 });
        j += 1;
      }
    }
  }
  a.slice(a.length - tail).forEach((s, k) => out.push({
    t: 'ctx', s, a: a.length - tail + k + 1, b: b.length - tail + k + 1,
  }));
  return out;
}

/** Changed lines with `context` lines around them; gaps become { t: 'gap', skipped }. */
export function hunks(lines, context = 3) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.t === 'ctx') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k += 1) keep[k] = true;
  });
  const out = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ t: 'gap', skipped });
      skipped = 0;
      out.push(l);
    } else {
      skipped += 1;
    }
  });
  if (skipped && out.length) out.push({ t: 'gap', skipped });
  return out;
}

export const countChanges = (lines) => ({
  added: lines.filter((l) => l.t === 'add').length,
  removed: lines.filter((l) => l.t === 'rem').length,
});

/**
 * Rows for a side-by-side view of `hunks()` output: each row is { left, right } (a side is
 * { n, s, t } or null) or { gap: skipped }. A run of removed lines pairs up with the added lines
 * right after it, so a changed line sits next to what replaced it.
 */
export function sideBySide(lines) {
  const rows = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.t === 'gap') { rows.push({ gap: l.skipped }); i += 1; continue; }
    if (l.t === 'ctx') { rows.push({ left: { n: l.a, s: l.s, t: 'ctx' }, right: { n: l.b, s: l.s, t: 'ctx' } }); i += 1; continue; }
    const rem = [];
    const add = [];
    while (i < lines.length && lines[i].t === 'rem') rem.push(lines[i++]);
    while (i < lines.length && lines[i].t === 'add') add.push(lines[i++]);
    for (let k = 0; k < Math.max(rem.length, add.length); k += 1) {
      rows.push({
        left: rem[k] ? { n: rem[k].a, s: rem[k].s, t: 'rem' } : null,
        right: add[k] ? { n: add[k].b, s: add[k].s, t: 'add' } : null,
      });
    }
  }
  return rows;
}
