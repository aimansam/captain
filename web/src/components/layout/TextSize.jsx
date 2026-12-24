import { useState } from 'react';

const KEY = 'captain-text';
// [key, label]; 'default' is 16px text, the others scale everything from it.
export const TEXT_SIZES = [['compact', 'Compact'], ['default', 'Default'], ['large', 'Large'], ['larger', 'Larger']];
const KEYS = TEXT_SIZES.map(([k]) => k);

function read() {
  try {
    const v = localStorage.getItem(KEY);
    return KEYS.includes(v) ? v : 'default';
  } catch {
    return 'default';
  }
}

function apply(size) {
  const root = document.documentElement;
  if (size === 'default') root.removeAttribute('data-text');
  else root.setAttribute('data-text', size);
  try {
    if (size === 'default') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, size);
  } catch { /* storage unavailable: the choice just won't persist */ }
}

/** Cycles the interface's text size (Compact, Default, Large, Larger); remembered per browser. */
export default function TextSize() {
  const [size, setSize] = useState(read);
  const at = KEYS.indexOf(size);
  const next = KEYS[(at + 1) % KEYS.length];
  const label = `Text size: ${TEXT_SIZES[at][1]}. Click for ${TEXT_SIZES[KEYS.indexOf(next)][1]}.`;
  return (
    <button className="ghost icon text-size" title={label} aria-label={label} onClick={() => { apply(next); setSize(next); }}>
      <span aria-hidden="true" className="text-size-glyph">A<small>A</small></span>
    </button>
  );
}
