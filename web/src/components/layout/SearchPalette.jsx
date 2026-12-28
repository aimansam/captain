import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useAccess } from '../../hooks/useAccess.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { buildIndex, search } from '../../search.js';
import { Search } from './Icons.jsx';

const KIND_LABEL = { page: 'Page', container: 'Container', project: 'Compose', image: 'Image' };
const isTyping = (el) => el instanceof Element && (el.closest('input, textarea, select, [contenteditable="true"]'));

/** Opens the palette on ⌘K / Ctrl+K anywhere, or / when not typing in a field. */
export function useSearchShortcut(open) {
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); return; }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target) && !document.querySelector('[aria-modal="true"]')) {
        e.preventDefault();
        open();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
}

/**
 * Search pages, containers (by name, image, project or port number), compose projects and images,
 * then jump to one. Projects and images load when it opens.
 */
export default function SearchPalette({ containers, onClose }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const [extra, setExtra] = useState({ projects: [], images: [] });
  const box = useRef(null);
  const { admin } = useAccess();
  useFocusTrap(box);

  useEffect(() => {
    let live = true;
    Promise.allSettled([admin ? api.composeProjects() : { projects: [] }, api.securityImages()]).then(([p, i]) => {
      if (!live) return;
      setExtra({
        projects: p.status === 'fulfilled' ? p.value.projects || [] : [],
        images: i.status === 'fulfilled' && Array.isArray(i.value) ? i.value : [],
      });
    });
    return () => { live = false; };
  }, [admin]);

  const index = useMemo(() => buildIndex({ containers, ...extra, admin }), [containers, extra, admin]);
  const results = useMemo(() => search(index, query), [index, query]);
  const pick = (item) => { onClose(); window.location.hash = item.to; };

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(results.length - 1, n + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
    else if (e.key === 'Enter' && results[at]) { e.preventDefault(); pick(results[at]); }
  };
  useEffect(() => {
    box.current?.querySelector(`#sr-${at}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  return (
    <div className="modal-back search-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="search-box" role="dialog" aria-modal="true" aria-label="Search" ref={box}>
        <label className="search search-input">
          <Search />
          <input
            role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list"
            aria-activedescendant={results[at] ? `sr-${at}` : undefined}
            placeholder={admin ? 'Containers, ports, projects, images or pages' : 'Containers, ports, images or pages'}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setAt(0); }}
            onKeyDown={onKey}
          />
          <kbd>Esc</kbd>
        </label>
        <ul id="search-results" role="listbox" aria-label="Results" className="search-results">
          {results.map((r, i) => (
            <li key={`${r.kind}|${r.to}`} id={`sr-${i}`} role="option" aria-selected={i === at}
              className={i === at ? 'active' : ''} onMouseEnter={() => setAt(i)} onMouseDown={(e) => { e.preventDefault(); pick(r); }}>
              <span className={`search-kind k-${r.kind}`}>{KIND_LABEL[r.kind]}</span>
              <span className="search-label">{r.label}</span>
              <span className="search-sub muted small">{r.kind === 'page' ? '' : r.sub}</span>
            </li>
          ))}
          {results.length === 0 && <li className="muted small search-none" role="presentation">Nothing matches “{query}”.</li>}
        </ul>
        <p className="search-foot muted small"><kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open. A port number like <code>8080</code> finds who publishes it.</p>
      </div>
    </div>
  );
}
