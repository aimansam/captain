import { useEffect, useRef } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';

/** A modal dialog: focus stays inside, Escape and a click outside close it unless it's busy. */
export default function Dialog({ label, busy, onClose, children, foot, wide = false }) {
  const ref = useRef(null);
  useFocusTrap(ref);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy, onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={label} ref={ref}>
        <div className="modal-head">
          <h2>{label}</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div className="modal-body">{children}</div>
        {foot && <div className="modal-foot"><span /><div className="confirm-actions">{foot}</div></div>}
      </div>
    </div>
  );
}
