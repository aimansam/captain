import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, UnauthorizedError } from '../../api.js';
import { dirtyTabs, draftChanges, groupItems, groupsOnTab } from '../../settings.js';
import { LiveGroups, SaveBar } from './LiveSettings.jsx';
import PasswordPanel from './PasswordPanel.jsx';
import ContainerPanel from './ContainerPanel.jsx';
import HttpsPanel from './HttpsPanel.jsx';
import UsersPanel from './UsersPanel.jsx';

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

function FirstSetup({ onboarding, readOnly, onSetup }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>First setup</h2>
        <span className="muted small">{onboarding.done ? `done${onboarding.at ? ` ${new Date(onboarding.at).toLocaleDateString()}` : ''}` : 'not done yet'}</span>
        <button className="ghost small-btn" disabled={readOnly} onClick={onSetup}>Run setup again</button>
      </div>
      <p className="muted small">The guided setup: password, projects, scans and updates, and how Captain is reached.</p>
    </section>
  );
}

/**
 * Settings, as tabs: General, Patching, Access, Users, Notifications and Container. Settings Captain
 * applies while running share one draft across the tabs and one save bar; the tabs with unsaved
 * changes are reported through onDirty, for their dots in the header.
 */
export default function SettingsPage({ tab = 'general', readOnly, demo, onUnauthorized, onSetup, onChanged, onDirty }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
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

  const groups = useMemo(() => (data ? groupItems(data.items, data.groups) : []), [data]);
  const changes = useMemo(() => (data ? draftChanges(data.items, draft) : {}), [data, draft]);
  const dirty = useMemo(() => dirtyTabs(data?.items, changes), [data, changes]);
  const dirtyKey = [...dirty].sort().join(',');
  useEffect(() => { onDirty?.(new Set(dirtyKey ? dirtyKey.split(',') : [])); }, [dirtyKey, onDirty]);
  useEffect(() => () => onDirty?.(new Set()), [onDirty]);

  if (error && !data) return <p className="banner">{error}{error.includes('admin') ? ' Settings need an admin.' : ''}</p>;
  if (!data) return <p className="muted">Loading…</p>;

  const count = Object.keys(changes).length;
  const here = groupsOnTab(groups, tab);
  const onTab = here.reduce((n, g) => n + g.items.filter((i) => i.key in changes).length, 0);
  const disabled = readOnly || busy;
  const save = async (c = changes) => {
    setBusy(true);
    setSaveError('');
    try {
      const r = await api.saveSettings(c);
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in c))));
      setSaved(r.changed.length ? `Saved: ${r.changed.length} ${r.changed.length === 1 ? 'setting' : 'settings'}, in use now.` : 'Nothing changed.');
      setData(r);
      onChanged?.();
    } catch (e) {
      setSaveError(e.message);
    }
    setBusy(false);
  };
  const live = here.length > 0 && (
    <LiveGroups groups={here} data={data} draft={draft} changes={changes} disabled={disabled}
      onChange={(key, v) => { setSaved(''); setDraft((d) => ({ ...d, [key]: v })); }}
      onReset={(key) => save({ [key]: null })} />
  );

  const bar = (
    <SaveBar count={count} elsewhere={count - onTab} error={saveError} saved={saved} busy={busy} disabled={disabled}
      onDiscard={() => { setDraft({}); setSaveError(''); }} onSave={() => save()} />
  );

  return (
    <div className="settings-page">
      {readOnly && <p className="note">Captain is in read-only mode: settings can be looked at, not changed.</p>}
      {tab === 'access' && <PasswordPanel data={data} readOnly={readOnly} onChanged={load} />}
      {tab === 'access' && <HttpsPanel tls={data.tls} https={data.https} />}
      {tab === 'users' && <UsersPanel readOnly={readOnly} onUnauthorized={onUnauthorized} />}
      {live}
      {here.length > 0 && bar}
      {tab === 'general' && <FirstSetup onboarding={data.onboarding} readOnly={readOnly} onSetup={onSetup} />}
      {tab === 'container' && (
        <>
          <ContainerPanel readOnly={readOnly} demo={demo} onUnauthorized={onUnauthorized} onApplied={onChanged} />
          <HostOnly host={data.host} />
        </>
      )}
      {/* A tab without settings of its own still shows unsaved changes made on the others. */}
      {!here.length && count > 0 && bar}
    </div>
  );
}
