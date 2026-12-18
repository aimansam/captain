import { useState } from 'react';
import { api } from '../../api.js';
import ThemeToggle from './ThemeToggle.jsx';
import { Anchor, ArrowRight, Eye, EyeOff } from './Icons.jsx';

export default function Login({ onDone, demo }) {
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
      await api.login(password);
      onDone();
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
          <div className="auth-form-head">
            <h2>Sign in to Captain</h2>
            <p className="muted">Enter your admin password to continue.</p>
          </div>

          {demo && (
            <p className="demo-hint auth-demo">
              Demo mode with fake data. Password: <b>demo</b>
            </p>
          )}

          <form onSubmit={submit}>
            <label htmlFor="captain-password">Password</label>
            <div className={`auth-field${error ? ' has-error' : ''}`}>
              <input
                id="captain-password"
                type={show ? 'text' : 'password'}
                placeholder="Enter your password"
                autoFocus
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
        </div>
      </main>
    </div>
  );
}
