import { useRef, useState } from 'react';
import { api } from '../../api.js';
import ThemeToggle from './ThemeToggle.jsx';
import { Anchor, ArrowRight, Eye, EyeOff } from './Icons.jsx';

// The first visit of an install without a password: the setup code from Captain's log, then the
// password to use from now on.
function SetupForm({ onDone }) {
  const [code, setCode] = useState('');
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
      await api.setup(code, password);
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
          Enter the setup code from Captain’s log, then pick your password. On the host:{' '}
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
        <label htmlFor="captain-new-password">Your password <span className="muted small">at least 8 characters</span></label>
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
        <button type="submit" className="auth-submit" disabled={loading || password.length < 8 || !code.trim()}>
          {loading ? 'Setting up...' : 'Set password and sign in'}
          {!loading && <ArrowRight />}
        </button>
      </form>
    </>
  );
}

// Signed in, but the next request wasn't: the browser didn't keep the session cookie.
const NOT_KEPT = 'Your browser didn’t keep the sign-in. Allow cookies for this address, and open it over HTTPS if SECURE_COOKIE is on.';

/**
 * The sign-in page. `accounts`: people have names of their own, so ask for one; the main password
 * needs none. `onDone` resolves to whether the browser is signed in now.
 */
export default function Login({ onDone, demo, accounts = false, setup = false }) {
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
      <aside className="auth-side">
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
          {setup ? <SetupForm onDone={onDone} /> : <>
          <div className="auth-form-head">
            <h2>Sign in to Captain</h2>
            <p className="muted">{accounts ? 'Enter your name and password to continue.' : 'Enter your admin password to continue.'}</p>
          </div>

          {demo && (
            <p className="demo-hint auth-demo">
              Demo mode with fake data. Password: <b>demo</b>. Add the name <b>sam</b> to look around as an operator, or <b>kim</b> as a viewer.
            </p>
          )}

          <form onSubmit={submit}>
            {accounts && (
              <>
                <label htmlFor="captain-name">Name <span className="muted small">leave empty for the main password</span></label>
                <div className="auth-field auth-name">
                  <input id="captain-name" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={64}
                    value={name} onChange={(e) => { setName(e.target.value); if (error) setError(''); }} />
                </div>
              </>
            )}
            <label htmlFor="captain-password">Password</label>
            <div className={`auth-field${error ? ' has-error' : ''}`}>
              <input
                id="captain-password"
                type={show ? 'text' : 'password'}
                placeholder="Enter your password"
                autoFocus={!accounts}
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

            <button type="submit" className="auth-submit" disabled={loading}>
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
