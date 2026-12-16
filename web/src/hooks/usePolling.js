import { useEffect } from 'react';

// Run `fn` now and on an interval, plus when the tab regains focus/visibility. Pauses while hidden.
// `refreshKey` re-subscribes the poll (and calls `fn` again) when it changes.
export function usePolling(fn, ms, refreshKey) {
  useEffect(() => {
    fn();
    const refresh = () => { if (!document.hidden) fn(); };
    const t = setInterval(refresh, ms);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [fn, ms, refreshKey]);
}
