// Release notes as the Updates panel shows them: the little Markdown Captain's own notes use (lists,
// bold, code, links), read into plain data. It's drawn as text, so nothing in it can become HTML.

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** A line -> [{ type: 'text'|'bold'|'code'|'link', text, href?, parts? }]; bold can hold code and links. */
export function inlineParts(line) {
  const out = [];
  let at = 0;
  for (const m of String(line).matchAll(INLINE)) {
    if (m.index > at) out.push({ type: 'text', text: line.slice(at, m.index) });
    if (m[1] != null) out.push({ type: 'bold', text: m[1], parts: inlineParts(m[1]) });
    else if (m[2] != null) out.push({ type: 'code', text: m[2] });
    else out.push({ type: 'link', text: m[3], href: m[4] });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ type: 'text', text: line.slice(at) });
  return out;
}

/** The notes' text -> [{ type: 'list', items: [line] } | { type: 'text'|'head', text }]. */
export function noteBlocks(text) {
  const out = [];
  let open = false; // whether the next plain line continues the last block
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const last = out.at(-1);
    const item = /^[-*]\s+(.*)$/.exec(line);
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (!line) open = false;
    else if (item) {
      if (last?.type === 'list') last.items.push(item[1]);
      else out.push({ type: 'list', items: [item[1]] });
      open = true;
    } else if (head) {
      out.push({ type: 'head', text: head[1] });
      open = false;
    } else if (open && last?.type === 'list') last.items[last.items.length - 1] += ` ${line}`;
    else if (open && last) last.text += ` ${line}`;
    else {
      out.push({ type: 'text', text: line });
      open = true;
    }
  }
  return out;
}
