import { useCallback, useEffect, useState } from 'react';
import { api, UnauthorizedError } from '../../api.js';
import LiveSettings from './LiveSettings.jsx';
import PasswordPanel from './PasswordPanel.jsx';
import ContainerPanel from './ContainerPanel.jsx';

function HostOnly({ host }) {
  return (
    <section className="panel" id="settings-host">
      <div className="panel-head">
        <h2>Set on the host</h2>
        <span className="muted small">in Captain’s <code>.env</code>, then <code>install.sh</code> again or recreate it: turning these off from this page would undo their point</span>
      </div>
      <div className="settings">
        {host.map((s) => (
          <div key={s.key} className="set-row">
            <span>{s.label}<span className="muted small set-key"> <code>{s.key}</code></span></span>
            <span>
              {s.secret
                ? <span className={s.set ? '' : 'muted'}>{s.set ? 'set' : 'not set'}</span>
                : <><code>{s.value || '—'}</code>{s.default && <span className="muted small"> default</span>}</>}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Settings: what Captain applies while running, the password, its container, and the setup wizard. */
export default function SettingsPage({ readOnly, demo, onUnauthorized, onSetup, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api.settings());
      setError('');
    } catch (e) {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError(e.message);
    }
  }, [onUnauthorized]);
  useEffect(() => { load(); }, [load]);

  if (error && !data) return <p className="banner">{error}{error.includes('admin') ? ' Settings need an admin.' : ''}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <>
      {readOnly && <p className="note">Captain is in read-only mode: settings can be looked at, not changed.</p>}
      <div className="sys-grid">
        <div className="sys-col">
          <LiveSettings data={data} readOnly={readOnly} onSaved={(r) => { setData(r); onChanged?.(); }} />
        </div>
        <div className="sys-col">
          <PasswordPanel data={data} readOnly={readOnly} onChanged={load} />
          <ContainerPanel readOnly={readOnly} demo={demo} onUnauthorized={onUnauthorized} onApplied={onChanged} />
          <section className="panel">
            <div className="panel-head">
              <h2>First setup</h2>
              <span className="muted small">{data.onboarding.done ? `done${data.onboarding.at ? ` ${new Date(data.onboarding.at).toLocaleDateString()}` : ''}` : 'not done yet'}</span>
              <button className="ghost small-btn" disabled={readOnly} onClick={onSetup}>Run setup again</button>
            </div>
            <p className="muted small">The guided setup: password, projects, scans and updates, and how Captain is reached.</p>
          </section>
          <HostOnly host={data.host} />
        </div>
      </div>
    </>
  );
}
