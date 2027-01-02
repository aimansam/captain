import { useState } from 'react';
import { api } from '../../api.js';
import { countdown } from '../../settings.js';

/** A container settings change with a new address, waiting for someone to say it's reachable. */
export default function ConfirmBanner({ confirm, onDone }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const act = async (what) => {
    setBusy(what);
    setError('');
    try {
      if (what === 'keep') await api.containerSettingsConfirm();
      else await api.containerSettingsUndo();
      onDone?.(what);
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  const back = `port ${confirm.from.port}${confirm.from.bind ? ` on ${confirm.from.bind}` : ''}`;
  return (
    <div className="confirm-banner" role="alert">
      <p>
        <b>You reached Captain at its new address.</b> Keep the new settings? Without an answer it goes back to {back} in <b>{countdown(confirm.secondsLeft)}</b>.
      </p>
      {error && <span className="bad-text small">{error}</span>}
      <div className="confirm-actions">
        <button className="btn" disabled={Boolean(busy)} onClick={() => act('undo')}>{busy === 'undo' ? 'Going back…' : 'Go back now'}</button>
        <button className="btn btn-main" disabled={Boolean(busy)} onClick={() => act('keep')}>{busy === 'keep' ? 'Keeping…' : 'Keep'}</button>
      </div>
    </div>
  );
}
