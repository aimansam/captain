import { alwaysOn, fieldValue, randomToken, sourceLabel } from '../../settings.js';
import CopyButton from '../layout/CopyButton.jsx';
import Section from '../layout/Section.jsx';
import Switch from '../layout/Switch.jsx';
import Field from './Field.jsx';

/** Says where a value comes from when it isn't the default, with the way back for one set here. */
function Source({ item, onReset, disabled }) {
  const from = sourceLabel(item);
  const inEnv = item.envValue != null || item.envSet;
  if (!from) return null;
  return (
    <span className="set-source">
      {from}
      {item.source === 'captain' && (
        <button className="link-btn" disabled={disabled} onClick={onReset} title={inEnv ? 'Use the value from .env again' : 'Use the default again'}>
          {inEnv ? 'use .env' : 'use default'}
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
      <span className="switch-row">
        <Switch id={id} checked={value} disabled={disabled || blocked} onChange={onChange} />
        {blocked && <span className="muted small">Open Captain over HTTPS to turn this on.</span>}
      </span>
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
          <button className="btn" disabled={disabled} onClick={() => onChange(randomToken())}>Generate</button>
        )}
        {newToken && <CopyButton text={value} />}
        {item.set && !cleared && (
          <button className="btn" disabled={disabled} onClick={() => onChange(null)}>Clear</button>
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
 * Settings Captain applies while running, a panel for each group the tab shows. The draft lives in
 * the Settings page, so edits on one tab are kept while another is open, and saved together.
 */
export function LiveGroups({ groups, data, draft, changes, disabled, onChange, onReset }) {
  return (
    <div className="settings-live">
      {groups.map((g) => (
        <Section key={g.key} title={g.label} className="set-sec">
          {g.items.map((item) => {
            const on = alwaysOn(item, data.tls);
            return (
              <Field key={item.key} id={`set-${item.key}`} label={item.label} help={item.help} code={item.key}
                dirty={item.key in changes} flip={item.type === 'bool'}>
                {on ? (
                  <span className="switch-row">
                    <Switch id={`set-${item.key}`} checked disabled onChange={() => {}} />
                    <span className="muted small">On with Captain’s own HTTPS.</span>
                  </span>
                ) : (
                  <>
                    <Input item={item} value={item.key in draft ? draft[item.key] : fieldValue(item)} disabled={disabled} https={data.https} onChange={(v) => onChange(item.key, v)} />
                    <Source item={item} disabled={disabled} onReset={() => onReset(item.key)} />
                  </>
                )}
              </Field>
            );
          })}
        </Section>
      ))}
      <p className="set-note">These are used straight away, without a restart. A value set here replaces the one in Captain’s <code>.env</code>.</p>
    </div>
  );
}

/**
 * Save or discard every unsaved change, on any tab; there only when there is something to save or to
 * say. `elsewhere` counts the changes not on this tab.
 */
export function SaveBar({ count, elsewhere, error, saved, busy, disabled, onDiscard, onSave }) {
  const note = error ? <span className="bad-text" role="alert">{error}</span>
    : saved ? <span className="ok-text">{saved}</span>
      : count ? <span>{`${count} unsaved ${count === 1 ? 'change' : 'changes'}${elsewhere ? ` (${elsewhere} on other tabs)` : ''}`}</span> : null;
  return (
    <div className="save-dock" aria-live="polite">
      {note && (
        <div className="save-bar">
          {note}
          {count > 0 && (
            <span className="save-do">
              <button className="btn" disabled={busy} onClick={onDiscard}>Discard</button>
              <button className="btn btn-main" disabled={disabled} onClick={onSave}>{busy ? 'Saving…' : 'Save'}</button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
