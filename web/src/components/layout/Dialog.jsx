import { useEffect, useRef } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { Close } from './Icons.jsx';

/**
 * Every window over the page: focus stays inside; the ✕, Escape and a click outside close it
 * unless it's busy. `label` names it, and `title` is the heading when that says something else.
 * `foot` holds its buttons and `note` a line beside them; `head` goes between heading and content.
 * With `leave` ({ label, disabled }) only that button closes it: for a window that shouldn't go by
 * a stray click. `active` is false while another window lies on top.
 */
export default function Dialog({ label, title = label, busy = false, onClose, children, foot, note, head, leave, wide = false, active = true }) {
  const ref = useRef(null);
  const closable = !leave && !busy && active;
  useFocusTrap(ref, active);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && closable) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [closable, onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && closable && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={label} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          {leave
            ? <button className="btn" onClick={onClose} disabled={leave.disabled}>{leave.label}</button>
            : <button className="btn btn-icon" aria-label="Close" title="Close (Esc)" onClick={onClose} disabled={busy}><Close /></button>}
        </div>
        {head}
        <div className="modal-body">{children}</div>
        {(foot || note) && (
          <div className="modal-foot">
            <span className="muted small">{note}</span>
            <div className="modal-actions">{foot}</div>
          </div>
        )}
      </div>
    </div>
  );
}
