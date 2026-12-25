import { useMemo, useState } from 'react';
import { api } from '../../api.js';
import { draftChanges, fieldValue, groupItems, randomToken, sourceLabel } from '../../settings.js';

function Source({ item, onReset, disabled }) {
  const s = sourceLabel(item);
  return (
    <span className="set-source">
      <span className={`chip ${s.tone === 'on' ? 'good' : ''} ${s.tone === 'muted' ? 'muted' : ''}`}>{s.text}</span>
      {item.source === 'captain' && (
        <button className="link-btn small" disabled={disabled} onClick={onReset}
          title={item.envValue != null || item.envSet ? 'Use the value from .env again' : 'Use the default again'}>
          {item.envValue != null || item.envSet ? 'use .env' : 'use default'}
        </button>
      )}
    </span>
  );
}

function Input({ item, value, onChange, disabled, https }) {
  const id = `set-${item.key}`;
  if (item.type === 'bool') {
    // Turning the secure cookie on over plain HTTP would lock everyone out.
    const blocked = item.https && !https && !value;
    return (
      <label className="switch-row" htmlFor={id}>
        <input id={id} type="checkbox" checked={Boolean(value)} disabled={disabled || blocked}
          onChange={(e) => onChange(e.target.checked)} />
        <span>{value ? 'On' : 'Off'}</span>
        {blocked && <span className="muted small">open Captain over HTTPS to turn this on</span>}
      </label>
    );
  }
  if (item.type === 'secret') {
    const typed = typeof value === 'string' && value !== '';
    const cleared = value === null;
    return (
      <span className="secret-row">
        <input id={id} type="password" autoComplete="off" value={typeof value === 'string' ? value : ''} disabled={disabled}
          placeholder={cleared ? 'will be cleared' : item.set ? 'set: type to replace' : 'not set'}
          onChange={(e) => onChange(e.target.value)} aria-label={item.label} />
        {item.kind === 'token' && (
          <button className="ghost small-btn" disabled={disabled} onClick={() => onChange(randomToken())}>Generate</button>
        )}
        {typed && item.kind === 'token' && (
          <button className="ghost small-btn" onClick={() => navigator.clipboard?.writeText(value)}>Copy</button>
        )}
        {item.set && !cleared && (
          <button className="ghost small-btn" disabled={disabled} onClick={() => onChange(null)}>Clear</button>
        )}
      </span>
    );
  }
  return (
    <span className="num-row">
      <input id={id} type={item.type === 'int' ? 'number' : 'text'} value={value} disabled={disabled}
        min={item.min ?? undefined} max={item.max ?? undefined}
        placeholder={item.type === 'text' ? (item.fallback || 'empty') : undefined}
        className={item.type === 'int' ? 'num' : 'wide'}
        onChange={(e) => onChange(e.target.value)} aria-label={item.label} />
      {item.unit && <span className="muted">{item.unit}</span>}
    </span>
  );
}

/** The settings Captain applies while running, in their groups, saved together. */
export default function LiveSettings({ data, onSaved, readOnly }) {
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const groups = useMemo(() => groupItems(data.items, data.groups), [data]);
  const changes = draftChanges(data.items, draft);
  const count = Object.keys(changes).length;
  const disabled = readOnly || busy;

  const save = async (c = changes) => {
    setBusy(true);
    setError('');
    try {
      const r = await api.saveSettings(c);
      setDraft({});
      setSaved(r.changed.length ? `Saved: ${r.changed.length} ${r.changed.length === 1 ? 'setting' : 'settings'}, in use now.` : 'Nothing changed.');
      onSaved(r);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <section className="panel" id="settings-live">
      <div className="panel-head">
        <h2>Captain</h2>
        <span className="muted small">used straight away, no restart; a value set here replaces the one in <code>.env</code></span>
      </div>
      {groups.map((g) => (
        <div key={g.key} className="set-group">
          <h3>{g.label}</h3>
          {g.items.map((item) => {
            const value = item.key in draft ? draft[item.key] : fieldValue(item);
            return (
              <div key={item.key} className={`set-field ${item.key in changes ? 'dirty' : ''}`}>
                <div className="set-label">
                  <label htmlFor={`set-${item.key}`}>{item.label}</label>
                  {item.help && <span className="muted small">{item.help}</span>}
                  <code className="muted set-key">{item.key}</code>
                </div>
                <div className="set-input">
                  <Input item={item} value={value} disabled={disabled} https={data.https}
                    onChange={(v) => { setSaved(''); setDraft((d) => ({ ...d, [item.key]: v })); }} />
                  <Source item={item} disabled={disabled} onReset={() => save({ [item.key]: null })} />
                </div>
              </div>
            );
          })}
        </div>
      ))}
      <div className={`save-bar ${count ? 'on' : ''}`} aria-live="polite">
        {error && <span className="bad-text small" role="alert">{error}</span>}
        {!error && saved && <span className="ok-text small">{saved}</span>}
        {!error && !saved && <span className="muted small">{count ? `${count} unsaved ${count === 1 ? 'change' : 'changes'}` : 'No unsaved changes'}</span>}
        <span className="grow" />
        <button className="ghost" disabled={!count || busy} onClick={() => { setDraft({}); setError(''); }}>Discard</button>
        <button disabled={!count || disabled} onClick={() => save()}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </section>
  );
}
