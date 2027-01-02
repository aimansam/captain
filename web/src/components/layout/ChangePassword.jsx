import { useState } from 'react';
import { api } from '../../api.js';
import Dialog from './Dialog.jsx';

/** The signed-in person's own password: the current one, then the new one twice. */
export default function ChangePassword({ user, onClose }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const mismatch = again && next !== again;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.changePassword(current, next);
      setDone(true);
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  if (done) {
    return (
      <Dialog label="Change your password" onClose={onClose} foot={<button className="btn btn-main" onClick={onClose}>Done</button>}>
        <p className="ok-text" role="status">Password changed. Your other browsers have to sign in again.</p>
      </Dialog>
    );
  }
  return (
    <Dialog label="Change your password" busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" type="submit" form="change-password" disabled={busy || !current || next.length < 8 || next !== again}>{busy ? 'Saving…' : 'Change password'}</button>
    </>}>
      <form id="change-password" className="user-form" onSubmit={submit}>
        <p className="small">You’re signed in as <b>{user}</b>. Changing the password signs you out everywhere else.</p>
        {/* For password managers: which account this is. */}
        <input type="text" autoComplete="username" value={user} readOnly hidden />
        <div className="user-field">
          <label htmlFor="pw-current">Current password</label>
          <input id="pw-current" data-autofocus type="password" autoComplete="current-password" required value={current} disabled={busy} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="user-field">
          <label htmlFor="pw-next">New password <span className="muted small">at least 8 characters</span></label>
          <input id="pw-next" type="password" autoComplete="new-password" minLength={8} required value={next} disabled={busy} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div className="user-field">
          <label htmlFor="pw-again">New password again</label>
          <input id="pw-again" type="password" autoComplete="new-password" required value={again} disabled={busy}
            aria-invalid={mismatch || undefined} onChange={(e) => setAgain(e.target.value)} />
          {mismatch && <span className="warn-text small">They don’t match yet.</span>}
        </div>
        {error && <p className="banner" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}
