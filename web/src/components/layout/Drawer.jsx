import { useEffect, useRef } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { Close } from './Icons.jsx';

/**
 * A panel that slides in from the right over the page, for one item's details. The page behind
 * stays visible; Escape, the close button or a click outside closes it. Tabs are optional:
 * `tabs` is a list of [key, label, count?] and `tab`/`onTab` choose one; `wide` makes room for an
 * editor; `foot` holds its buttons, which stay in view at the bottom.
 */
export default function Drawer({ title, subtitle, head, tabs, tab, onTab, onClose, actions, foot, wide = false, children }) {
  const ref = useRef(null);
  useFocusTrap(ref, true, { focusContainer: true });
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="drawer-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`side-drawer ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1} ref={ref}>
        <header className="sd-head">
          <div className="sd-title">
            {head}
            <div className="sd-text">
              <h2>{title}</h2>
              {subtitle && <div className="sub" title={typeof subtitle === 'string' ? subtitle : undefined}>{subtitle}</div>}
            </div>
          </div>
          {actions && <div className="sd-actions">{actions}</div>}
          <button className="btn btn-icon" aria-label="Close" title="Close (Esc)" onClick={onClose}><Close /></button>
        </header>
        {tabs && (
          <nav className="sd-tabs" aria-label="Sections">
            {tabs.map(([k, label, n]) => (
              <button key={k} className={tab === k ? 'active' : ''} aria-current={tab === k ? 'true' : undefined} onClick={() => onTab(k)}>
                {label}{n != null && <span className="tab-count">{n}</span>}
              </button>
            ))}
          </nav>
        )}
        <div className="sd-body">{children}</div>
        {foot && <footer className="sd-foot">{foot}</footer>}
      </div>
    </div>
  );
}
