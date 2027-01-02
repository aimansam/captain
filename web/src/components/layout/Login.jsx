import { useRef, useState } from 'react';
import { api } from '../../api.js';
import ThemeToggle from './ThemeToggle.jsx';
import { Anchor, ArrowRight, Eye, EyeOff } from './Icons.jsx';

// The first visit of a new install: the setup code from Captain's log, then the username and
// password of its first admin.
function SetupForm({ onDone }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Which field the error is about: the code (wrong or replaced) or the passwords.
  const [errorOn, setErrorOn] = useState('again');
  const codeRef = useRef(null);
  const fail = (message, on) => { setError(message); setErrorOn(on); };
  const submit = async (e) => {
    e.preventDefault();
    if (loading) return;
    if (password !== again) { fail('The passwords don’t match.', 'again'); return; }
    setError('');
    setLoading(true);
    try {
      await api.setup({ code, name, password });
      onDone();
    } catch (err) {
      const onCode = err.status === 403;
      fail(err.message, onCode ? 'code' : 'again');
      // The old code is gone: clear it so the new one from the log goes in.
      if (err.renewed) setCode('');
      setLoading(false);
      if (onCode) setTimeout(() => codeRef.current?.focus(), 0);
    }
  };
  return (
    <>
      <div className="auth-form-head">
        <h2>Set up Captain</h2>
        <p className="muted">
          Enter the setup code from Captain’s log, then make your account. On the host:{' '}
          <code>docker logs captain</code>
        </p>
      </div>
      <form onSubmit={submit}>
        <label htmlFor="captain-code">Setup code</label>
        <div className={`auth-field${error && errorOn === 'code' ? ' has-error' : ''}`}>
          <input id="captain-code" ref={codeRef} placeholder="ABCD-EFGH-JKMN" autoFocus autoComplete="one-time-code" required
            aria-invalid={error && errorOn === 'code' ? 'true' : undefined}
            aria-describedby={error && errorOn === 'code' ? 'captain-login-error' : undefined}
            spellCheck={false} value={code} onChange={(e) => { setCode(e.target.value); setError(''); }} />
        </div>
        <label htmlFor="captain-new-name">Username <span className="muted small">letters and digits, for example sam</span></label>
        <div className="auth-field">
          <input id="captain-new-name" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} required
            value={name} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </div>
        <label htmlFor="captain-new-password">Password <span className="muted small">at least 8 characters</span></label>
        <div className="auth-field">
          <input id="captain-new-password" type="password" autoComplete="new-password" minLength={8} required
            value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} />
        </div>
        <label htmlFor="captain-new-password2">Password again</label>
        <div className={`auth-field${error && errorOn === 'again' ? ' has-error' : ''}`}>
          <input id="captain-new-password2" type="password" autoComplete="new-password" required
            value={again} aria-invalid={error && errorOn === 'again' ? 'true' : undefined}
            aria-describedby={error && errorOn === 'again' ? 'captain-login-error' : undefined}
            onChange={(e) => { setAgain(e.target.value); setError(''); }} />
        </div>
        {error && <p className="error auth-error" id="captain-login-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-main auth-submit" disabled={loading || password.length < 8 || !code.trim() || !name.trim()}>
          {loading ? 'Setting up...' : 'Create account and sign in'}
          {!loading && <ArrowRight />}
        </button>
      </form>
    </>
  );
}

// The first visit after updating from before accounts: whoever knows the password picks a username for
// it, and is the first admin.
function ChooseName({ onDone }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [errorOn, setErrorOn] = useState('password');
  const nameRef = useRef(null);
  const passwordRef = useRef(null);
  const submit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      await api.setup({ name, password });
      await onDone();
    } catch (err) {
      const on = err.status === 400 ? 'name' : 'password';
      setError(err.message);
      setErrorOn(on);
      setLoading(false);
      setTimeout(() => (on === 'name' ? nameRef : passwordRef).current?.focus(), 0);
    }
  };
  const field = (on) => ({
    'aria-invalid': error && errorOn === on ? 'true' : undefined,
    'aria-describedby': error && errorOn === on ? 'captain-login-error' : undefined,
  });
  return (
    <>
      <div className="auth-form-head">
        <h2>Choose your username</h2>
        <p className="muted">
          Captain has usernames now. Pick yours and enter the password you already use. From then on you sign in with both.
        </p>
      </div>
      <form onSubmit={submit}>
        <label htmlFor="captain-new-name">Username <span className="muted small">letters and digits, for example sam</span></label>
        <div className={`auth-field${error && errorOn === 'name' ? ' has-error' : ''}`}>
          <input id="captain-new-name" ref={nameRef} autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} required
            value={name} {...field('name')} onChange={(e) => { setName(e.target.value); setError(''); }} />
        </div>
        <label htmlFor="captain-old-password">Current password</label>
        <div className={`auth-field${error && errorOn === 'password' ? ' has-error' : ''}`}>
          <input id="captain-old-password" ref={passwordRef} type="password" autoComplete="current-password" required
            value={password} {...field('password')} onChange={(e) => { setPassword(e.target.value); setError(''); }} />
        </div>
        {error && <p className="error auth-error" id="captain-login-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-main auth-submit" disabled={loading || !name.trim() || !password}>
          {loading ? 'Saving...' : 'Save and sign in'}
          {!loading && <ArrowRight />}
        </button>
      </form>
    </>
  );
}

// Signed in, but the next request wasn't: the browser didn't keep the session cookie.
const NOT_KEPT = 'Your browser didn’t keep the sign-in. Allow cookies for this address, and open it over HTTPS if SECURE_COOKIE is on.';

/**
 * The sign-in page. `setup`: there is no admin yet, so it makes the first one, with the setup code
 * ('code') or the password from before accounts ('password'). `onDone` resolves to whether the browser
 * is signed in now.
 */
export default function Login({ onDone, demo, setup = null }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      await api.login(name, password);
      if (!(await onDone())) throw new Error(NOT_KEPT);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  };

  return (
    <div className="auth">
      <aside className="auth-side ink">
        <div className="auth-brand">
          <span className="auth-mark"><Anchor /></span>
          <span>Captain</span>
        </div>
        <div className="auth-intro">
          <h1>Containers and security, in one place.</h1>
          <p>Inspect images, review findings, and apply safe patches from a single panel.</p>
        </div>
      </aside>

      <main className="auth-main">
        <div className="auth-corner"><ThemeToggle /></div>
        <div className="auth-card">
          {setup === 'password' && <ChooseName onDone={onDone} />}
          {setup === 'code' && <SetupForm onDone={onDone} />}
          {!setup && <>
          <div className="auth-form-head">
            <h2>Sign in to Captain</h2>
            <p className="muted">Enter your username and password to continue.</p>
          </div>

          {demo && (
            <p className="demo-hint auth-demo">
              Demo mode with fake data. Sign in as <b>admin</b>, <b>sam</b> (operator) or <b>kim</b> (viewer), password <b>demo</b>.
            </p>
          )}

          <form onSubmit={submit}>
            <label htmlFor="captain-name">Username</label>
            <div className="auth-field auth-name">
              <input id="captain-name" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={64} required
                placeholder="Enter your username" value={name} onChange={(e) => { setName(e.target.value); if (error) setError(''); }} />
            </div>
            <label htmlFor="captain-password">Password</label>
            <div className={`auth-field${error ? ' has-error' : ''}`}>
              <input
                id="captain-password"
                type={show ? 'text' : 'password'}
                placeholder="Enter your password"
                autoComplete="current-password"
                required
                value={password}
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={error ? 'captain-login-error' : undefined}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError('');
                }}
              />
              <button
                type="button"
                className="auth-reveal"
                aria-label={show ? 'Hide password' : 'Show password'}
                aria-pressed={show}
                title={show ? 'Hide password' : 'Show password'}
                onClick={() => setShow((v) => !v)}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>

            {error && <p className="error auth-error" id="captain-login-error" role="alert">{error}</p>}

            <button type="submit" className="btn btn-main auth-submit" disabled={loading}>
              {loading ? 'Signing in...' : 'Sign in'}
              {!loading && <ArrowRight />}
            </button>
          </form>
          </>}
        </div>
      </main>
    </div>
  );
}
