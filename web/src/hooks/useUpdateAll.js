import { useState } from 'react';
import { api } from '../api.js';

// Start an Update all batch, with the busy/error state the confirm step needs.
export function useUpdateAll(onStarted) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = async () => {
    setBusy(true);
    setError('');
    try {
      await api.updateAll();
      await onStarted?.();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return { busy, error, start };
}
