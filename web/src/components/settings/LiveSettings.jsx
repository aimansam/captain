import { alwaysOn, fieldValue, randomToken, sourceLabel } from '../../settings.js';
import CopyButton from '../layout/CopyButton.jsx';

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

// On because of how Captain runs, so there is nothing to switch here.
function AlwaysOn({ item }) {
  return (
    <>
      <label className="switch-row" htmlFor={`set-${item.key}`}>
        <input id={`set-${item.key}`} type="checkbox" checked disabled readOnly />
        <span>On</span>
      </label>
      <span className="set-source"><span className="chip good">Captain’s own HTTPS</span></span>
    </>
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
    // A new token is readable until it's saved: it has to be copied somewhere, and this is the only chance.
    const newToken = typed && item.kind === 'token';
    return (
      <span className="secret-row">
        <input id={id} type={newToken ? 'text' : 'password'} autoComplete="off" spellCheck={false} className={newToken ? 'mono' : undefined} value={typeof value === 'string' ? value : ''} disabled={disabled}
          placeholder={cleared ? 'will be cleared' : item.set ? 'set: type to replace' : 'not set'}
          onChange={(e) => onChange(e.target.value)} aria-label={item.label} />
        {item.kind === 'token' && (
          <button className="btn btn-sm" disabled={disabled} onClick={() => onChange(randomToken())}>Generate</button>
        )}
        {newToken && <CopyButton text={value} />}
        {item.set && !cleared && (
          <button className="btn btn-sm" disabled={disabled} onClick={() => onChange(null)}>Clear</button>
        )}
        {newToken && <span className="muted small secret-note">Copy it before you save: Captain never shows it again.</span>}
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

/**
 * Settings Captain applies while running, for the groups one tab shows. The draft lives in the
 * Settings page, so edits on one tab are kept while another is open, and saved together.
 */
export function LiveGroups({ groups, data, draft, changes, disabled, onChange, onReset }) {
  return (
    <section className="panel settings-live">
      <p className="muted small settings-note">Used straight away, no restart. A value set here replaces the one in Captain’s <code>.env</code>.</p>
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
                  {alwaysOn(item, data.tls) ? <AlwaysOn item={item} /> : (
                    <>
                      <Input item={item} value={value} disabled={disabled} https={data.https} onChange={(v) => onChange(item.key, v)} />
                      <Source item={item} disabled={disabled} onReset={() => onReset(item.key)} />
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** Save or discard every unsaved change, on any tab. `elsewhere` counts those not on this tab. */
export function SaveBar({ count, elsewhere, error, saved, busy, disabled, onDiscard, onSave }) {
  return (
    <div className={`save-bar panel ${count ? 'on' : ''}`} aria-live="polite">
      {error && <span className="bad-text small" role="alert">{error}</span>}
      {!error && saved && <span className="ok-text small">{saved}</span>}
      {!error && !saved && (
        <span className="muted small">
          {count ? `${count} unsaved ${count === 1 ? 'change' : 'changes'}${elsewhere ? ` (${elsewhere} on other tabs)` : ''}` : 'No unsaved changes'}
        </span>
      )}
      <span className="grow" />
      <button className="btn" disabled={!count || busy} onClick={onDiscard}>Discard</button>
      <button className="btn btn-main" disabled={!count || disabled} onClick={onSave}>{busy ? 'Saving…' : 'Save'}</button>
    </div>
  );
}
