import { useEffect } from 'react';

// Every table-like list in the app: containers, images, patch rows, compose projects, ports.
export const ROW = '.crow:not(.crow-head), .prow:not(.ptable-head), .irow:not(.irow-head), .cprow:not(.cprow-head), tr.pt-row';
const SCOPE = '.ctable, table, .panel';
// The control that stands for a row: its name, or else its first link or button.
const TARGET = '.name-btn, .pt-name, .cp-name a';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled])';

/** The row index Up/Down/Home/End moves to from `i` in a list of `n` rows (null for other keys). */
export function nextRow(key, i, n) {
  if (!n) return null;
  if (key === 'ArrowDown') return Math.min(n - 1, i + 1);
  if (key === 'ArrowUp') return Math.max(0, i - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return null;
}

/**
 * Up and Down (and Home/End) move between the rows of whichever list has focus, landing on each
 * row's name. Typing in a field, an open ⋯ menu and modifier keys are left alone.
 */
export function useRowNav() {
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target;
      if (!(t instanceof Element) || t.closest('input[type="text"], input:not([type]), textarea, select, [role="menu"]')) return;
      const row = t.closest(ROW);
      if (!row) return;
      const scope = row.closest(SCOPE) || row.parentElement;
      const rows = [...scope.querySelectorAll(ROW)].filter((r) => r.offsetParent !== null);
      const to = nextRow(e.key, rows.indexOf(row), rows.length);
      if (to == null) return;
      const el = rows[to].querySelector(TARGET) || rows[to].querySelector(FOCUSABLE);
      if (!el) return;
      e.preventDefault();
      el.focus();
      el.scrollIntoView?.({ block: 'nearest' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
