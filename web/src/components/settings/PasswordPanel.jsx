import { useState } from 'react';
import { api } from '../../api.js';

/**
 * The fields for a new password: current, new and again. `change` saves it (the main password's
 * by default), then onDone is called.
 */
export function PasswordForm({ onDone, change = api.changePassword, disabled, submitLabel = 'Change password', extra = null }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mismatch = again && next !== again;
  const submit = async (e) => {
    e.preventDefault();
    if (next !== again) { setError('The new passwords don’t match.'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await change(current, next);
      setCurrent(''); setNext(''); setAgain('');
      onDone?.(r);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  return (
    <form className="pw-form" onSubmit={submit}>
      <label>Current password
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} disabled={disabled || busy} required />
      </label>
      <label>New password <span className="muted small">at least 8 characters</span>
        <input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} disabled={disabled || busy} required />
      </label>
      <label>New password again
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} disabled={disabled || busy} required
          aria-invalid={mismatch || undefined} />
      </label>
      {mismatch && <span className="warn-text small">They don’t match yet.</span>}
      {error && <p className="banner" role="alert">{error}</p>}
      <div className="pw-actions">
        {extra}
        <button type="submit" disabled={disabled || busy || !current || next.length < 8 || next !== again}>{busy ? 'Saving…' : submitLabel}</button>
      </div>
    </form>
  );
}

export default function PasswordPanel({ data, readOnly, onChanged }) {
  const [done, setDone] = useState(false);
  const p = data.password || {};
  return (
    <section className="panel" id="settings-password">
      <div className="panel-head">
        <h2>Main password</h2>
        <span className="muted small">
          {p.changedHere ? `set here${p.changedAt ? ` on ${new Date(p.changedAt).toLocaleDateString()}` : ''}` : <>from <code>ADMIN_PASSWORD</code> in <code>.env</code></>}
        </span>
      </div>
      {data.demo ? <p className="muted small">The demo’s password stays <code>demo</code>.</p> : (
        <>
          <p className="small">It signs in without a name, always as an admin; give other people <a href="#/settings/users">a user of their own</a>. Changing it signs out every other browser that used it. It’s stored hashed in Captain’s data; <code>ADMIN_PASSWORD</code> in <code>.env</code> stops working.</p>
          <PasswordForm disabled={readOnly} onDone={() => { setDone(true); onChanged?.(); }} />
          {done && <p className="ok-text small" role="status">Password changed. Other browsers have to sign in again.</p>}
          <p className="muted small">
            Forgot it? On the host run <code>docker exec captain node src/reset-password.js</code> and <code>docker restart captain</code>:
            the password in <code>.env</code> works again.
          </p>
        </>
      )}
    </section>
  );
}
