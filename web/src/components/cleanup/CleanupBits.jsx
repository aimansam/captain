import { useEffect, useRef } from 'react';
import { fmtBytes } from '../../api.js';

export const ageLabel = (d) => (d === null ? 'never ran' : d < 1 ? 'stopped today' : `stopped ${Math.floor(d)} d ago`);
export const sum = (list) => list.reduce((n, x) => n + (x.size || 0), 0);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Groups items by key, biggest group first; the catch-all group (key null) goes last.
export function groupBy(items, keyOf) {
  const map = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  }
  return [...map.entries()]
    .map(([key, list]) => ({ key, list, size: sum(list) }))
    .sort((a, b) => (a.key === null) - (b.key === null) || b.size - a.size);
}

export function GroupCheck({ ids, selected, onChange, label }) {
  const ref = useRef(null);
  const count = ids.filter((id) => selected.has(id)).length;
  useEffect(() => { if (ref.current) ref.current.indeterminate = count > 0 && count < ids.length; }, [count, ids.length]);
  return (
    <input ref={ref} type="checkbox" aria-label={label} checked={ids.length > 0 && count === ids.length}
      onChange={() => onChange(ids, count !== ids.length)} />
  );
}

/** One kind of thing to clean: what it is and how much, then its rows. Without any it isn't shown. */
export function Section({ title, hint, size, empty, actions, children, danger }) {
  if (empty) return null;
  return (
    <section className="cl-section">
      <div className="cl-title">
        <h3>{title}{size > 0 && <span className="sec-count">{fmtBytes(size)}</span>}</h3>
        {actions && <span className="cl-actions">{actions}</span>}
      </div>
      {hint && <p className={danger ? 'cl-danger' : 'muted'}>{hint}</p>}
      {children}
    </section>
  );
}

/** One thing to tick: its name, what to know about it under the name, when, and how big. */
export function Item({ checked, onChange, name, title, note, when, size, big }) {
  return (
    <label className="cl-item">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="cl-name" title={title}><span>{name}</span>{note && <span className="cl-note">{note}</span>}</span>
      <span className="cl-meta">{when}</span>
      <span className={`cl-size ${big ? 'cl-big' : ''}`}>{size > 0 ? fmtBytes(size) : ''}</span>
    </label>
  );
}

export const SelectButtons = ({ onAll, onNone, extra }) => (
  <>
    {extra}
    <button className="link small" onClick={onAll}>Select all</button>
    <button className="link small" onClick={onNone}>None</button>
  </>
);
