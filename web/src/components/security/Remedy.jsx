import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { composeHref } from '../../router.js';

// Render `inline code` in catalog and fix text.
export const Text = ({ children }) => String(children).split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

// navigator.clipboard only exists on HTTPS and localhost; Captain is often opened over plain HTTP on a LAN.
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

export function CopyButton({ text, label = 'Copy' }) {
  const [state, setState] = useState('');
  const copy = async () => {
    try { await copyText(text); setState('Copied'); } catch { setState('Select and copy it'); }
    setTimeout(() => setState(''), 1600);
  };
  return <button className="ghost small-btn" onClick={copy}>{state || label}</button>;
}

/** A code block with removed (−) and added (+) lines and an optional Copy button. */
export function Diff({ title, lines, copy, copyLabel, wrap = false }) {
  return (
    <div className={`diff${wrap ? ' wrap' : ''}`}>
      {(title || copy) && (
        <div className="diff-head">
          <span className="muted small">{title}</span>
          {copy && <CopyButton text={copy} label={copyLabel} />}
        </div>
      )}
      <pre>
        {lines.map((l, i) => (
          <div key={i} className={`dl ${l.t}`}><span className="gut">{l.t === 'add' ? '+' : l.t === 'rem' ? '−' : ' '}</span>{l.s}</div>
        ))}
      </pre>
    </div>
  );
}

const IND = '    '; // a service's keys sit four spaces in, in the usual compose layout

/** Diff lines for changes under one service, and the text to paste (the added lines). */
export function composeDiff(service, changes) {
  const lines = [{ t: 'ctx', s: 'services:' }, { t: 'ctx', s: `  ${service}:` }];
  const paste = [];
  for (const c of changes) {
    if (c.key) {
      lines.push({ t: c.remove.length ? 'ctx' : 'add', s: `${IND}${c.key}:` });
      const item = (x) => `${IND}  ${c.list ? '- ' : ''}${x}`;
      for (const x of c.remove) lines.push({ t: 'rem', s: item(x) });
      for (const x of c.add) lines.push({ t: 'add', s: item(x) });
      if (c.add.length) {
        // If the key is already there (we are changing entries in it), only the + items are new,
        // so don't copy a second `<key>:` line into the existing block.
        if (c.remove.length) paste.push(...c.add.map(item));
        else paste.push(`${IND}${c.key}:`, ...c.add.map(item));
      }
    } else {
      for (const x of c.remove) lines.push({ t: 'rem', s: `${IND}${x}` });
      for (const x of c.add) lines.push({ t: 'add', s: `${IND}${x}` });
      paste.push(...c.add.map((x) => `${IND}${x}`));
    }
  }
  return { lines, paste: paste.join('\n') };
}

export const runDiff = (run) => ({
  lines: [...run.remove.map((s) => ({ t: 'rem', s })), ...run.add.map((s) => ({ t: 'add', s }))],
  paste: run.add.join(' '),
});

const dirOf = (file = '') => file.replace(/\/[^/]+$/, '') || '/';
const baseName = (file = '') => file.split('/').pop();

/** The exact change that fixes one finding on one container, fetched when opened. */
export function FixBlock({ id, check }) {
  const [fix, setFix] = useState(null);
  const [error, setError] = useState('');
  const [accept, setAccept] = useState(false);

  useEffect(() => {
    api.securityFix(id, check).then(setFix).catch((e) => setError(e.message));
  }, [id, check]);

  if (error) return <p className="err-text wrap">{error}</p>;
  if (!fix) return <p className="muted small">Working out the fix…</p>;

  const c = fix.compose;
  const main = c ? composeDiff(c.service, fix.changes) : fix.run && runDiff(fix.run);
  const where = c
    ? <>In <code title={c.files.join(', ')}>{baseName(c.files[0]) || 'docker-compose.yml'}</code> of project <b>{c.project}</b></>
    : <>Started with <code>docker run</code>: recreate it with these flags</>;
  const acceptDiff = c ? composeDiff(c.service, [fix.accept.change]) : { lines: [{ t: 'add', s: fix.accept.run }], paste: fix.accept.run };
  const hasChange = main && main.lines.some((l) => l.t !== 'ctx');
  const hasRemovals = main && main.lines.some((l) => l.t === 'rem');
  const hasAdditions = main && main.lines.some((l) => l.t === 'add');
  const addOnlyKeys = c && hasChange
    ? (fix.changes || []).filter((x) => x.key && x.add.length && !x.remove.length).map((x) => x.key)
    : [];
  const acceptRemoves = acceptDiff.lines.some((l) => l.t === 'rem');

  return (
    <div className="fix">
      {fix.note && <p className="small"><Text>{fix.note}</Text></p>}
      {hasChange && (
        <Diff
          title={where}
          lines={main.lines}
          copy={main.paste || undefined}
          copyLabel={hasRemovals ? 'Copy added lines' : undefined}
        />
      )}
      {hasChange && hasRemovals && (
        <p className="muted small">
          {hasAdditions ? 'Remove the lines marked −, then add the lines marked +.' : 'Delete the lines marked −.'}
        </p>
      )}
      {addOnlyKeys.length > 0 && (
        <p className="muted small">
          If your service already has {addOnlyKeys.map((k, i) => (
            <span key={k}>{i > 0 && ', '}<code>{k}:</code></span>
          ))}, add the + line under it instead of adding a second entry.
        </p>
      )}
      {fix.extra && (
        <Diff
          title={fix.extra.title}
          lines={fix.extra.lines.map((s) => ({ t: 'add', s: `  ${s}` }))}
          copy={fix.extra.lines.map((s) => `  ${s}`).join('\n')}
        />
      )}
      {hasChange && c && (
        <p className="muted small">
          <a className="btn-link small-btn" href={composeHref(c.project, { fix: { container: id, check } })}>Edit in compose</a>{' '}
          Captain makes this change in the file for you to review and save, or copy it and apply it yourself:{' '}
          <code>docker compose up -d {c.service}</code> in <code>{dirOf(c.files[0])}</code>, or Rebuild the project.
        </p>
      )}
      <button className="link small" onClick={() => setAccept(!accept)}>
        {accept ? 'Hide' : 'Or accept the risk'}
      </button>
      {accept && (
        <>
          <p className="muted small">Captain then counts it as accepted instead of open. This needs the container recreated too.</p>
          <Diff
            lines={acceptDiff.lines}
            copy={acceptDiff.paste}
            copyLabel={acceptRemoves ? 'Copy added lines' : undefined}
          />
          {acceptRemoves && <p className="muted small">Remove the lines marked −, then add the lines marked +.</p>}
          {c && (
            <p className="muted small">
              <a className="btn-link ghost small-btn" href={composeHref(c.project, { fix: { container: id, check, accept: true } })}>Edit in compose</a>{' '}
              to add the label in the file.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** "12 fixed · 2 new" since the previous scan. */
export function ScanChangeChips({ changes }) {
  if (!changes || (!changes.fixed.total && !changes.added.total)) return null;
  const when = new Date(changes.since).toLocaleString();
  return (
    <span className="delta" title={`Compared with the scan of ${when}${changes.sameImage ? ' (same image)' : ' (the image these containers ran before)'}`}>
      {changes.fixed.total > 0 && <span className="delta-chip ok">−{changes.fixed.total} fixed</span>}
      {changes.added.total > 0 && <span className="delta-chip bad">+{changes.added.total} new</span>}
    </span>
  );
}
