import { useEffect } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

// Traps Tab focus inside the container and restores focus to the opener when it unmounts.
// The field marked data-autofocus gets the focus, else the first control.
// `focusContainer` focuses the container itself first (it needs tabIndex={-1}), so a screen reader
// announces the dialog's name before its first control.
export function useFocusTrap(ref, active = true, { focusContainer = false } = {}) {
  useEffect(() => {
    if (!active) return undefined;
    const node = ref.current;
    if (!node) return undefined;

    const previouslyFocused = document.activeElement;
    const focusables = () => [...node.querySelectorAll(FOCUSABLE)];
    const first = () => focusables()[0];
    const last = () => focusables().at(-1);

    if (focusContainer) node.focus?.();
    else (node.querySelector('[data-autofocus]') || first() || node).focus?.();

    const onKeyDown = (e) => {
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (!els.length) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      if (e.shiftKey && (active === els[0] || active === node || !node.contains(active))) {
        e.preventDefault();
        last().focus();
      } else if (!e.shiftKey && (active === last() || !node.contains(active))) {
        e.preventDefault();
        first().focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function')
        previouslyFocused.focus();
    };
  }, [ref, active, focusContainer]);
}
