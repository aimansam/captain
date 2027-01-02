import { useEffect, useRef, useState } from 'react';
import { More } from './Icons.jsx';

/**
 * The ⋯ menu at the end of a row. `items` are { label, onSelect, href, danger, disabled, title };
 * falsy entries are skipped, so callers can write `cond && {...}`.
 */
export default function RowMenu({ items, label = 'More actions' }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const list = items.filter(Boolean);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      // preventDefault tells an enclosing drawer this Escape was used to close the menu.
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); box.current?.querySelector('button')?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const els = [...box.current.querySelectorAll('[role="menuitem"]:not([disabled])')];
        const at = els.indexOf(document.activeElement);
        els[(at + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length]?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    box.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!list.length) return null;
  const pick = (item) => (e) => {
    e.stopPropagation();
    setOpen(false);
    item.onSelect?.();
  };

  return (
    <div className="row-menu" ref={box} onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-icon" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <More />
      </button>
      {open && (
        <div className="menu" role="menu">
          {list.map((item) => (item.href ? (
            <a key={item.label} role="menuitem" href={item.href} className={item.danger ? 'danger' : ''}
              onClick={() => setOpen(false)}>{item.label}</a>
          ) : (
            <button key={item.label} role="menuitem" className={item.danger ? 'danger' : ''} disabled={item.disabled}
              title={item.title} onClick={pick(item)}>{item.label}</button>
          )))}
        </div>
      )}
    </div>
  );
}
