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

export function Section({ title, hint, size, empty, actions, children, danger }) {
  return (
    <section className="cl-section">
      <div className="cl-title">
        <b>{title}</b>
        {size > 0 && <span className="pill">{fmtBytes(size)}</span>}
        {!empty && actions && <span className="cl-actions">{actions}</span>}
      </div>
      {hint && <p className={`small ${danger ? 'cl-danger' : 'muted'}`}>{hint}</p>}
      {empty ? <p className="muted small">Nothing to clean.</p> : children}
    </section>
  );
}

export const SelectButtons = ({ onAll, onNone, extra }) => (
  <>
    {extra}
    <button className="link small" onClick={onAll}>Select all</button>
    <button className="link small" onClick={onNone}>None</button>
  </>
);
