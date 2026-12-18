import { useState } from 'react';
import { api } from '../../api.js';
import ThemeToggle from './ThemeToggle.jsx';
import { Anchor, ArrowRight, Box, Eye, EyeOff, Lock, ShieldNav } from './Icons.jsx';

const POINTS = [
  { icon: <Box />, title: 'Every container in view', text: 'Live status, resource use, logs, and ports across your stack.' },
  { icon: <ShieldNav />, title: 'Security you can act on', text: 'Prioritized findings with clear, practical fixes.' },
];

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
      <div className="auth-corner"><ThemeToggle /></div>
      <div className="auth-shell">
        <section className="auth-showcase" aria-label="About Captain">
          <div className="auth-brand">
            <span className="auth-mark"><Anchor /></span>
            <span>Captain</span>
          </div>
          <div className="auth-copy">
            <span className="auth-kicker">Docker control plane</span>
            <h1>Your stack,<br /> at the helm.</h1>
            <p>Keep containers healthy, ports organized, and vulnerabilities under control from one focused workspace.</p>
          </div>
          <ul className="auth-points">
            {POINTS.map((point) => (
              <li key={point.title}>
                <span className="auth-point-icon">{point.icon}</span>
                <div>
                  <strong>{point.title}</strong>
                  <span>{point.text}</span>
                </div>
              </li>
            ))}
          </ul>
          <span className="auth-orbit" aria-hidden="true" />
        </section>

        <main className="auth-panel">
          <div className="auth-form">
            <div className="auth-form-head">
              <span className="auth-eyebrow">Welcome back</span>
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
                <span className="auth-field-icon"><Lock /></span>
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

            <p className="auth-foot">Session access is protected by your Captain admin password.</p>
          </div>
        </main>
      </div>
    </div>
  );
}
