// Line-based edits to compose YAML for the compose editor's proposals (Show fix, a new image tag).
// Only the lines a change touches are rewritten, so comments, ordering and formatting elsewhere
// survive. When the file uses a form these edits can't handle safely (inline lists, a key that is
// already a block, a value set elsewhere), the result says why instead of guessing: the person
// then makes that change by hand in the editor. Pure: no fs, no Docker.

const fail = (reason, line = null) => ({ ok: false, reason, line });

const indentOf = (line) => line.length - line.trimStart().length;
const isContent = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');

/** Text without a trailing comment (` # ...` outside quotes). */
function stripComment(s) {
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s.trimEnd();
}

const unquote = (s) => {
  const t = stripComment(String(s)).trim();
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.at(-1) === t[0] ? t.slice(1, -1) : t;
};

/** Docker Hub refs written in different ways compare equal: nginx, nginx:latest, docker.io/library/nginx. */
export function normalizeRef(ref) {
  let s = unquote(ref).replace(/^(?:index\.)?docker\.io\//, '').replace(/^library\//, '');
  if (!s.includes('@')) {
    const slash = s.lastIndexOf('/');
    if (s.lastIndexOf(':') <= slash) s += ':latest';
  }
  return s;
}

// `key: value` -> ['key', 'value'] (value unquoted, comment dropped); null when not a key line.
function keyValue(text) {
  const m = /^(['"]?)([\w.-]+)\1\s*:(?:\s+(.*))?$/.exec(stripComment(text.trim()));
  return m ? [m[2], unquote(m[3] ?? '')] : null;
}

const sameScalar = (a, b) => {
  const x = keyValue(a);
  const y = keyValue(b);
  if (!x || !y || x[0] !== y[0]) return false;
  return x[0] === 'image' ? normalizeRef(x[1]) === normalizeRef(y[1]) : x[1] === y[1];
};

// YAML-safe value for a `KEY: value` map entry.
const yamlValue = (v) => (/^[\w./:@-]+$/.test(v) && !/^(?:true|false|yes|no|on|off|null|~|[\d.]+)$/i.test(v) ? v : JSON.stringify(v));

export function splitLines(text) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  return { lines: String(text).split(/\r?\n/), eol };
}

/** The block of one service: its key line, where its content ends and the indent of its keys. */
export function findService(lines, name) {
  const top = lines.findIndex((l) => /^services\s*:\s*(?:#.*)?$/.test(l));
  if (top < 0) return null;
  let serviceIndent = null;
  for (let i = top + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (!isContent(l)) continue;
    const ind = indentOf(l);
    if (ind === 0) break; // the next top-level key ends `services:`
    serviceIndent ??= ind;
    if (ind !== serviceIndent) continue;
    const kv = keyValue(l);
    if (!kv || kv[0] !== name) continue;
    let end = i + 1;
    let last = i;
    for (; end < lines.length; end += 1) {
      if (!isContent(lines[end])) continue;
      if (indentOf(lines[end]) <= ind) break;
      last = end;
    }
    const first = lines.slice(i + 1, last + 1).find(isContent);
    return { start: i, end: last + 1, indent: ind, keyIndent: first ? indentOf(first) : ind + 2 };
  }
  return null;
}

// A service's direct key (`ports:`) inside its block: line index, and whether it has an inline value.
function findKey(lines, block, key) {
  for (let i = block.start + 1; i < block.end; i += 1) {
    const l = lines[i];
    if (!isContent(l) || indentOf(l) !== block.keyIndent) continue;
    const kv = keyValue(l);
    if (kv && kv[0] === key) return { index: i, inline: kv[1] !== '' };
  }
  return null;
}

// The entries under a key: `- item` lines (which may sit at the key's own indent) or `KEY: value`.
function entriesOf(lines, keyLine, keyIndent, end) {
  const out = [];
  let style = null;
  for (let i = keyLine + 1; i < end; i += 1) {
    const l = lines[i];
    if (!isContent(l)) continue;
    const ind = indentOf(l);
    const dash = l.trimStart().startsWith('- ');
    if (ind < keyIndent || (ind === keyIndent && !dash)) break;
    style ??= dash ? 'seq' : 'map';
    if (out.length && ind !== out[0].indent) continue; // nested lines of a long-syntax entry
    out.push({ index: i, indent: ind, text: l.trimStart() });
  }
  return { style, entries: out };
}

function applyList(lines, block, change) {
  const key = findKey(lines, block, change.key);
  const remove = [...change.remove];
  const add = [...change.add];
  if (!key) {
    if (remove.length) return fail(`\`${change.key}:\` isn't in this service, so there is nothing to remove`, block.start + 1);
    if (!add.length) return { ok: true };
    const ind = ' '.repeat(block.keyIndent);
    lines.splice(block.end, 0, `${ind}${change.key}:`, ...add.map((x) => `${ind}  - ${x}`));
    block.end += add.length + 1;
    return { ok: true };
  }
  if (key.inline) return fail(`\`${change.key}:\` is written on one line; change it by hand`, key.index + 1);
  const found = entriesOf(lines, key.index, block.keyIndent, block.end);
  let { entries } = found;
  const style = found.style || 'seq';
  const itemIndent = entries[0]?.indent ?? block.keyIndent + 2;
  const pad = ' '.repeat(itemIndent);
  const asMap = (x) => {
    const eq = x.indexOf('=');
    return eq > 0 ? [x.slice(0, eq), x.slice(eq + 1)] : [x, ''];
  };
  const matches = (entry, x) => (style === 'seq'
    ? entry.text.startsWith('- ') && unquote(entry.text.slice(2)) === unquote(x)
    : keyValue(entry.text)?.[0] === asMap(unquote(x))[0]);
  const render = (x) => (style === 'seq' ? `${pad}- ${x}` : `${pad}${asMap(unquote(x))[0]}: ${yamlValue(asMap(unquote(x))[1])}`);

  // Pair removals with additions so a changed entry keeps its place.
  for (const x of remove) {
    const hit = entries.find((e) => matches(e, x));
    if (!hit) return fail(`couldn't find \`${unquote(x)}\` under \`${change.key}:\``, key.index + 1);
    const replacement = add.length ? render(add.shift()) : null;
    if (replacement) lines[hit.index] = replacement;
    else {
      lines.splice(hit.index, 1);
      block.end -= 1;
      for (const e of entries) if (e.index > hit.index) e.index -= 1;
    }
    entries = entries.filter((e) => e !== hit);
  }
  if (add.length) {
    const after = entries.length ? Math.max(...entries.map((e) => e.index)) + 1 : key.index + 1;
    // A map entry for a key that is already set is replaced, not duplicated.
    const fresh = [];
    for (const x of add) {
      const existing = style === 'map' && entries.find((e) => matches(e, x));
      if (existing) lines[existing.index] = render(x);
      else fresh.push(render(x));
    }
    lines.splice(after, 0, ...fresh);
    block.end += fresh.length;
  }
  return { ok: true };
}

function applyBlock(lines, block, change) {
  const key = findKey(lines, block, change.key);
  if (key) return fail(`this service already has \`${change.key}:\`; edit it by hand`, key.index + 1);
  if (!change.add.length) return { ok: true };
  const ind = ' '.repeat(block.keyIndent);
  lines.splice(block.end, 0, `${ind}${change.key}:`, ...change.add.map((x) => `${ind}  ${x}`));
  block.end += change.add.length + 1;
  return { ok: true };
}

function applyScalar(lines, block, change) {
  const ind = ' '.repeat(block.keyIndent);
  const keyLines = () => {
    const out = [];
    for (let i = block.start + 1; i < block.end; i += 1) {
      if (isContent(lines[i]) && indentOf(lines[i]) === block.keyIndent) out.push(i);
    }
    return out;
  };
  const add = [...change.add];
  for (const x of change.remove) {
    const hit = keyLines().find((i) => sameScalar(lines[i], x));
    if (hit === undefined) return fail(`couldn't find \`${x}\` in this service (it may be set in another file)`, block.start + 1);
    if (add.length) lines[hit] = `${ind}${add.shift()}`;
    else {
      lines.splice(hit, 1);
      block.end -= 1;
    }
  }
  for (const x of add) {
    const name = keyValue(x)?.[0];
    const existing = name ? keyLines().find((i) => keyValue(lines[i])?.[0] === name) : undefined;
    if (existing !== undefined) {
      // A plain value is replaced; a key that opens a block (no value) is left to the person.
      if (keyValue(lines[existing])[1] === '') return fail(`\`${name}:\` is a block here; edit it by hand`, existing + 1);
      lines[existing] = `${ind}${x}`;
    } else {
      lines.splice(block.end, 0, `${ind}${x}`);
      block.end += 1;
    }
  }
  return { ok: true };
}

/**
 * Apply a Show fix (`configFix(...).changes`, plus its optional extra service) to one service.
 * Returns { ok, content } or { ok: false, reason, line } (1-based line to point the editor at).
 */
export function applyServiceChanges(text, service, changes = [], { extra = null } = {}) {
  const { lines, eol } = splitLines(text);
  const block = findService(lines, service);
  if (!block) return fail(`service \`${service}\` isn't in this file`);
  for (const change of changes) {
    const r = change.key
      ? (change.list ? applyList(lines, block, change) : applyBlock(lines, block, change))
      : applyScalar(lines, block, change);
    if (!r.ok) return r;
  }
  if (extra?.lines?.length) {
    const name = keyValue(extra.lines[0])?.[0];
    if (name && !findService(lines, name)) {
      const pad = ' '.repeat(block.indent);
      lines.splice(block.end, 0, ...extra.lines.map((l) => `${pad}${l}`.replace(/\s+#.*$/, '')));
    }
  }
  const content = lines.join(eol);
  return content === text ? fail('this change is already in the file') : { ok: true, content, line: block.start + 1 };
}

/** Point every `image:` line that uses `from` at `to`, keeping quotes and comments. */
export function replaceImage(text, from, to) {
  const { lines, eol } = splitLines(text);
  const want = normalizeRef(from);
  let count = 0;
  let variable = 0;
  let first = null;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(\s*image\s*:\s*)(['"]?)([^'"\s#]+)\2(\s*#.*)?$/.exec(lines[i]);
    if (!m) continue;
    if (m[3].includes('${')) { variable += 1; continue; }
    if (normalizeRef(m[3]) !== want) continue;
    lines[i] = `${m[1]}${m[2]}${to}${m[2]}${m[4] || ''}`;
    count += 1;
    first ??= i + 1;
  }
  if (!count) {
    return fail(variable
      ? 'the image is set through a variable (`${...}`); change it where the variable is defined'
      : `no \`image: ${from}\` line in this file`);
  }
  return { ok: true, content: lines.join(eol), count, line: first };
}
