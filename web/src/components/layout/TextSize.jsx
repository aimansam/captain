import { useState } from 'react';
import Choice from './Choice.jsx';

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

/** The interface's text size (Compact, Default, Large, Larger), for the account menu; remembered per browser. */
export default function TextSize() {
  const [size, setSize] = useState(read);
  return (
    <Choice label="Text size" value={size} onChange={(k) => { apply(k); setSize(k); }}
      options={TEXT_SIZES.map(([k, label], i) => [k, <span key={k} style={{ fontSize: `${12 + i * 2}px` }}>A</span>, label])} />
  );
}
