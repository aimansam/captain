import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, UnauthorizedError } from '../../api.js';
import { dirtyTabs, draftChanges, groupItems, groupsOnTab } from '../../settings.js';
import { LiveGroups, SaveBar } from './LiveSettings.jsx';
import ContainerPanel from './ContainerPanel.jsx';
import HttpsPanel from './HttpsPanel.jsx';
import UsersPanel from './UsersPanel.jsx';
import Field from './Field.jsx';
import Section from '../layout/Section.jsx';

function HostOnly({ host }) {
  return (
    <Section title="Set on the host" className="set-sec"
      hint={<>In Captain’s <code>.env</code>, then run <code>install.sh</code> again or recreate Captain. Turning these off from this page would undo their point.</>}>
      {host.map((i) => (
        <Field key={i.key} label={i.label} help={i.help} code={i.key} flip>
          {i.secret ? <span className={i.set ? '' : 'muted'}>{i.set ? 'Set' : 'Not set'}</span>
            : <span className={i.default ? 'muted' : ''}>{i.value || '—'}{i.default && ' (default)'}</span>}
        </Field>
      ))}
    </Section>
  );
}

function FirstSetup({ onboarding, readOnly, onSetup }) {
  const when = onboarding.at ? ` on ${new Date(onboarding.at).toLocaleDateString()}` : '';
  return (
    <Section title="First setup" className="set-sec set-alone"
      hint={`Projects, scans and updates, and how Captain is reached, step by step. ${onboarding.done ? `Done${when}.` : 'Not done yet.'}`}
      actions={<button className="btn" disabled={readOnly} onClick={onSetup}>Run setup again</button>} />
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
  useEffect(() => {
    if (!saved) return undefined;
    const t = setTimeout(() => setSaved(''), 6000);
    return () => clearTimeout(t);
  }, [saved]);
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
      {tab === 'access' && <HttpsPanel tls={data.tls} https={data.https} />}
      {tab === 'users' && <UsersPanel readOnly={readOnly} demo={demo} onUnauthorized={onUnauthorized} />}
      {live}
      {tab === 'general' && <FirstSetup onboarding={data.onboarding} readOnly={readOnly} onSetup={onSetup} />}
      {tab === 'container' && (
        <>
          <ContainerPanel readOnly={readOnly} demo={demo} onUnauthorized={onUnauthorized} onApplied={onChanged} />
          <HostOnly host={data.host} />
        </>
      )}
      {bar}
    </div>
  );
}
