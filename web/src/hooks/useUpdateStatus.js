import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { usePolling } from './usePolling.js';

const EVERY_MS = 30 * 60_000;

/**
 * Captain's own update status for the System icon's badge: read on load and every half hour, and
 * whenever the System page's Updates panel learns something newer.
 */
export function useUpdateStatus() {
  const [status, setStatus] = useState(null);
  const load = useCallback(() => api.updateStatus().then(setStatus, () => {}), []);
  usePolling(load, EVERY_MS);
  useEffect(() => {
    const heard = (e) => setStatus(e.detail);
    window.addEventListener('captain:update-status', heard);
    return () => window.removeEventListener('captain:update-status', heard);
  }, []);
  return status;
}
