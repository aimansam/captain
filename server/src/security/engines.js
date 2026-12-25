// Whether a runtime version meets a package's `engines` range (npm's semver range syntax):
// `>=20`, `^18.17.0 || >=20.5.0`, `14 - 16`, `~16.13`, `16.x`, `*`. Pre-release tags are ignored.
// Returns null when the version or the range can't be read, so callers can leave the fix alone.

const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// The given leading numbers: [] for `*`, [16] for `16` or `16.x`, [16, 13, 1] for `16.13.1`.
function partial(s) {
  const m = PARTIAL.exec(s);
  if (!m) return null;
  const nums = [];
  for (const x of m.slice(1, 4)) {
    if (x === undefined || /[xX*]/.test(x)) break;
    nums.push(Number(x));
  }
  return nums;
}

const full = (n) => [n[0] || 0, n[1] || 0, n[2] || 0];
// The first version past everything the leading numbers up to index i cover: bump(16.13, 1) = 16.14.0.
const bump = (n, i) => {
  const v = full(n);
  v[i] += 1;
  for (let j = i + 1; j < 3; j += 1) v[j] = 0;
  return v;
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// One comparator as simple [op, version] bounds, all of which must hold.
function bounds(op, n) {
  const k = n.length;
  if (k === 0) return op === '<' || op === '>' ? [['<', [0, 0, 0]]] : [];
  const upper = bump(n, k - 1);
  switch (op) {
    case '':
    case '=': return k === 3 ? [['=', n]] : [['>=', full(n)], ['<', upper]];
    case '>=': return [['>=', full(n)]];
    case '>': return k === 3 ? [['>', n]] : [['>=', upper]];
    case '<': return [['<', full(n)]];
    case '<=': return k === 3 ? [['<=', n]] : [['<', upper]];
    case '~':
    case '~>': return [['>=', full(n)], ['<', bump(n, k === 1 ? 0 : 1)]];
    case '^': {
      const at = n[0] > 0 || k === 1 ? 0 : n[1] > 0 || k === 2 ? 1 : 2;
      return [['>=', full(n)], ['<', bump(n, at)]];
    }
    default: return null;
  }
}

const holds = (v, [op, w]) => {
  const c = cmp(v, w);
  return op === '=' ? c === 0 : op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : c <= 0;
};

// One `||` alternative as bounds, or null when it can't be read.
function alternative(text) {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
  if (hyphen) {
    const lo = partial(hyphen[1]);
    const hi = partial(hyphen[2]);
    if (!lo || !hi) return null;
    const out = [['>=', full(lo)]];
    if (hi.length === 3) out.push(['<=', hi]);
    else if (hi.length) out.push(['<', bump(hi, hi.length - 1)]);
    return out;
  }
  const out = [];
  // npm allows a space between the operator and the version: `>= 14`.
  for (const token of text.replace(/(<=|>=|<|>|=|\^|~>?)\s+/g, '$1').split(/\s+/).filter(Boolean)) {
    const m = /^(<=|>=|<|>|=|\^|~>?)?(.*)$/.exec(token);
    const n = partial(m[2]);
    const b = n && bounds(m[1] || '', n);
    if (!b) return null;
    out.push(...b);
  }
  return out;
}

export function satisfies(version, range) {
  const v = partial(String(version || '').trim());
  if (!v || v.length < 3) return null;
  if (typeof range !== 'string') return null;
  const alternatives = range.trim().split('||').map((s) => s.trim());
  let ok = false;
  for (const text of alternatives) {
    if (!text) { ok = true; continue; }
    const b = alternative(text);
    if (!b) return null;
    if (b.every((x) => holds(v, x))) ok = true;
  }
  return ok;
}
