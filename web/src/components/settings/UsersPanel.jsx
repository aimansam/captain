import { Fragment, useCallback, useEffect, useState } from 'react';
import { ago, api, UnauthorizedError } from '../../api.js';
import { ROLES } from '../../access.js';
import { randomToken } from '../../settings.js';
import ChangePassword from '../layout/ChangePassword.jsx';
import CopyButton from '../layout/CopyButton.jsx';
import Dialog from '../layout/Dialog.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import Section from '../layout/Section.jsx';

const roleLabel = (key) => ROLES.find((r) => r.key === key)?.label || key;

/** A password for someone else: shown while it's typed, since it has to be passed on. */
function NewPassword({ value, onChange, disabled, autoFocus = false }) {
  return (
    <div className="user-field">
      <label htmlFor="user-password">Password <span className="muted small">at least 8 characters</span></label>
      <div className="secret-row">
        <input id="user-password" data-autofocus={autoFocus || undefined} className="mono" autoComplete="off" spellCheck={false} minLength={8} required
          value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => onChange(randomToken(12))}>Generate</button>
        {value && <CopyButton text={value} />}
      </div>
      <span className="muted small">Copy it before you save: Captain never shows it again. They can change it after signing in.</span>
    </div>
  );
}

// The dialogs save with `onSave`, which throws the server's reason when it says no.
function useSave(onSave) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (...args) => {
    setBusy(true);
    setError('');
    try { await onSave(...args); } catch (e) { setError(e.message); setBusy(false); }
  };
  return { busy, error, save };
}

function AddUser({ onSave, onClose }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState('viewer');
  const [password, setPassword] = useState('');
  const { busy, error, save } = useSave(onSave);
  return (
    <Dialog label="Add a user" busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" type="submit" form="add-user" disabled={busy || !name.trim() || password.length < 8}>{busy ? 'Adding…' : 'Add user'}</button>
    </>}>
      <form id="add-user" className="user-form" onSubmit={(e) => { e.preventDefault(); save({ name, role, password }); }}>
        <div className="user-field">
          <label htmlFor="user-name">Username <span className="muted small">what they sign in with, for example sam</span></label>
          <input id="user-name" data-autofocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} required
            value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </div>
        <fieldset className="user-roles">
          <legend>Role</legend>
          {ROLES.map((r) => (
            <label key={r.key} className={role === r.key ? 'on' : ''}>
              <input type="radio" name="role" value={r.key} checked={role === r.key} disabled={busy} onChange={() => setRole(r.key)} />
              <span><b>{r.label}</b><span className="muted small">{r.does}</span></span>
            </label>
          ))}
        </fieldset>
        <NewPassword value={password} onChange={setPassword} disabled={busy} />
        {error && <p className="banner" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

function SetPassword({ user, onSave, onClose }) {
  const [password, setPassword] = useState('');
  const { busy, error, save } = useSave(onSave);
  return (
    <Dialog label={`New password for ${user.name}`} busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" type="submit" form="set-password" disabled={busy || password.length < 8}>{busy ? 'Saving…' : 'Set password'}</button>
    </>}>
      <form id="set-password" className="user-form" onSubmit={(e) => { e.preventDefault(); save(password); }}>
        <p className="small">Their old password stops working, and they’re signed out everywhere.</p>
        <NewPassword autoFocus value={password} onChange={setPassword} disabled={busy} />
        {error && <p className="banner" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

function RemoveUser({ user, onSave, onClose }) {
  const { busy, error, save } = useSave(onSave);
  return (
    <Dialog label={`Remove ${user.name}?`} busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-danger" onClick={() => save()} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
    </>}>
      <p>They’re signed out and can’t sign in again. What they did stays in Activity under their name.</p>
      {error && <p className="banner" role="alert">{error}</p>}
    </Dialog>
  );
}

/** Settings → Users: who can sign in, and what each may do. Changes apply at once. */
export default function UsersPanel({ readOnly, demo, onUnauthorized }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState(null); // { kind: 'add' | 'password' | 'remove', user }

  const fail = useCallback((e) => {
    if (e instanceof UnauthorizedError) onUnauthorized?.();
    else setError(e.message);
  }, [onUnauthorized]);
  useEffect(() => { api.users().then(setData, fail); }, [fail]);

  const take = (next, said) => { setData(next); setNotice(said); setError(''); setDialog(null); };
  const change = async (user, body, said) => {
    setBusy(user.id);
    setNotice('');
    try { take(await api.updateUser(user.id, body), said); } catch (e) { fail(e); }
    setBusy('');
  };

  if (!data) return error ? <p className="banner" role="alert">{error}</p> : <p className="muted">Loading…</p>;
  return (
    <>
      <Section title="Users" count={data.users.length} hint="Each with their own username, password and role." className="set-sec"
        actions={<button className="btn btn-main" disabled={readOnly} onClick={() => setDialog({ kind: 'add' })}>Add user</button>}>
        {error && <p className="banner" role="alert">{error}</p>}
        {notice && <p className="ok-text" role="status">{notice}</p>}
        <ul className="users">
          {data.users.map((u) => {
            const you = u.id === data.you;
            const locked = readOnly || you || busy === u.id;
            return (
              <li key={u.id} className={`user-row ${u.off ? 'off' : ''}`}>
                <span className="user-name">
                  <b>{u.name}{you && <span className="tag">you</span>}{u.off && <span className="tag">off</span>}</b>
                  <span className="muted small">added {new Date(u.createdAt).toLocaleDateString()}</span>
                </span>
                <span className="user-role">
                  <select aria-label={`Role of ${u.name}`} value={u.role} disabled={locked}
                    title={you ? 'Another admin can change your account' : undefined}
                    onChange={(e) => change(u, { role: e.target.value }, `${u.name} is now: ${roleLabel(e.target.value)}.`)}>
                    {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                  </select>
                </span>
                <span className="user-seen muted small">{u.signedInAt ? `Signed in ${ago(u.signedInAt)}` : 'Never signed in'}</span>
                <span className="user-do">
                  {you && !demo && <button className="btn btn-sm" disabled={readOnly} onClick={() => setDialog({ kind: 'own', user: u })}>Change password</button>}
                  {!you && !readOnly && (
                    <RowMenu label={`More actions for ${u.name}`} items={[
                      { label: 'Set a new password', onSelect: () => setDialog({ kind: 'password', user: u }) },
                      { label: u.off ? 'Turn on' : 'Turn off', onSelect: () => change(u, { off: !u.off }, u.off ? `${u.name} can sign in again.` : `${u.name} is signed out and can’t sign in until you turn the account on.`) },
                      { label: 'Remove', danger: true, onSelect: () => setDialog({ kind: 'remove', user: u }) },
                    ]} />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="What each role can do" className="set-sec"
        hint="A role change works at once, without signing in again. Activity on the System page says who did what. Accounts aren’t in backups.">
        <dl className="facts">
          {ROLES.map((r) => <Fragment key={r.key}><dt>{r.label}</dt><dd>{r.does}</dd></Fragment>)}
        </dl>
      </Section>

      {dialog?.kind === 'add' && (
        <AddUser onClose={() => setDialog(null)}
          onSave={async (body) => take(await api.addUser(body), `Added ${body.name.trim().toLowerCase()}. Give them this address, the username and the password.`)} />
      )}
      {dialog?.kind === 'own' && <ChangePassword user={dialog.user.name} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'password' && (
        <SetPassword user={dialog.user} onClose={() => setDialog(null)}
          onSave={async (password) => take(await api.updateUser(dialog.user.id, { password }), `New password set for ${dialog.user.name}.`)} />
      )}
      {dialog?.kind === 'remove' && (
        <RemoveUser user={dialog.user} onClose={() => setDialog(null)}
          onSave={async () => take(await api.removeUser(dialog.user.id), `Removed ${dialog.user.name}.`)} />
      )}
    </>
  );
}
