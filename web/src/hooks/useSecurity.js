import { useCallback, useState } from 'react';
import { api } from '../api.js';
import { usePolling } from './usePolling.js';

export const busy = (i) => i.status === 'scanning' || i.status === 'queued';
export const patchBusy = (i) => {
  const r = i.patch?.result;
  return ['queued', 'running'].includes(r?.status)
    || (r?.status === 'done' && r.autoApply && !r.applyDone && !r.applyError)
    || (r?.status === 'done' && r.appPatch?.status === 'running');
};

// Images + scanner status with the shared 5s poll, plus the light progress merge used while scans,
// update checks or patches are running.
export function useSecurity() {
  const [images, setImages] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [i, s] = await Promise.all([api.securityImages(), api.securityStatus()]);
      setImages(i);
      setStatus(s);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  usePolling(load, 5000);

  // Merge the light progress poll instead of re-listing Docker while scans/patches are running.
  const mergeProgress = useCallback(async () => {
    try {
      const p = await api.securityProgress();
      setImages((prev) => prev && prev.map((i) => {
        const x = p.images[i.imageId];
        if (!x) return i;
        const merged = { ...i, ...x, update: x.update ?? i.update };
        if (x.patch) merged.patch = { ...(i.patch || {}), result: { ...(i.patch?.result || {}), ...x.patch } };
        return merged;
      }));
    } catch { /* keep the last view */ }
  }, []);

  const scanning = images?.some(busy);
  const checking = images?.some((i) => i.update?.status === 'checking');
  const patching = images?.some(patchBusy);

  return { images, status, error, setError, load, mergeProgress, scanning, checking, patching };
}
