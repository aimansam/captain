import { useState } from 'react';
import { api } from '../api.js';

// Patch all: calls the endpoint, reloads, and formats the notice for the status line.
export function usePatchAll(load, setError) {
  const [notice, setNotice] = useState('');
  const patchAll = async (apply = false) => {
    setNotice('');
    try {
      const r = await api.securityPatchAll(apply);
      await load();
      if (r) {
        const n = r.queued || 0;
        setNotice(n
          ? `Queued ${n} ${n === 1 ? 'image' : 'images'} to patch${apply ? ' and switch' : ''}.`
          : (apply ? 'Nothing left to patch or switch.' : 'Nothing left to patch.'));
      }
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    }
  };
  return { notice, setNotice, patchAll };
}
