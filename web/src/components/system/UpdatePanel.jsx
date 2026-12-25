import { useCallback, useEffect, useRef, useState } from 'react';
import { usePolling } from '../../hooks/usePolling.js';
import { ago, api, UnauthorizedError } from '../../api.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { HOURS, resultLine, serverClock, updatePhase, updateSummary } from '../../selfUpdate.js';

// How long the page waits for Captain to answer again before saying something looks wrong.
const GIVE_UP_MS = 5 * 60_000;
const POLL_MS = 2000;

/** Lets the System icon's badge follow what this panel learns. */
export const announceUpdate = (status) => window.dispatchEvent(new CustomEvent('captain:update-status', { detail: status }));

function Dialog({ label, busy, onClose, children, foot }) {
  const ref = useRef(null);
  useFocusTrap(ref);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy, onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label} ref={ref}>
        <div className="modal-head">
          <h2>{label}</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot"><span /><div className="confirm-actions">{foot}</div></div>
      </div>
    </div>
  );
}

function HowItWorks({ s }) {
  return (
    <ul className="upd-steps small">
      <li>A short-lived helper container, started from the current image, pulls <code>{s.edit?.to || s.ref}</code>.</li>
      <li>It recreates Captain with compose (service <code>{s.compose?.service}</code> in <code>{s.compose?.dir}</code>), with the same settings and data.</li>
      <li>If the new version isn’t healthy within 90 seconds, it puts the previous one back.</li>
      <li>This page stops answering for a moment, then reloads on the new version. The update is recorded in Activity.</li>
    </ul>
  );
}

function ConfirmUpdate({ s, label, onStart, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    try { await onStart(); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Dialog label={label} busy={busy} onClose={onClose} foot={<>
      <button className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button onClick={go} disabled={busy}>{busy ? 'Starting…' : 'Update now'}</button>
    </>}>
      <p>{s.newVersion ? <>Captain {s.current} → <b>{s.newVersion}</b>. <a href={s.releaseUrl} target="_blank" rel="noreferrer">What’s new</a></> : <>The registry has a newer build of <code>{s.ref}</code>, usually with security fixes from the daily rebuild.</>}</p>
      <HowItWorks s={s} />
      {error && <p className="banner" role="alert">{error}</p>}
    </Dialog>
  );
}

function ReviewEdit({ s, onStarted, onClose }) {
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.updateEditPreview().then(setEdit, (e) => setError(e.message));
  }, []);
  const go = async () => {
    setBusy(true);
    try {
      onStarted(await api.updateEditApply({ file: edit.file, hash: edit.hash }));
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Dialog label={`Update to ${s.newVersion}`} busy={busy} onClose={onClose} foot={<>
      <button className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button onClick={go} disabled={busy || !edit}>{busy ? 'Starting…' : 'Change it and update'}</button>
    </>}>
      <p>
        Captain is pinned to <code>{s.ref}</code>, so pulling it again won’t get {s.newVersion}.
        {' '}<a href={s.releaseUrl} target="_blank" rel="noreferrer">What’s new</a>
      </p>
      {!edit && !error && <p className="muted">Reading Captain’s compose setup…</p>}
      {edit && (
        <>
          <p className="small">It changes one line in <code>{edit.file}</code>, and keeps a copy of the file next to it:</p>
          <div className="diff compose-diff wrap">
            <pre>
              {edit.before != null && <div className="dl rem"><span className="ln">{edit.line}</span><span className="gut">-</span>{edit.before}</div>}
              <div className="dl add"><span className="ln">{edit.line}</span><span className="gut">+</span>{edit.after}</div>
            </pre>
          </div>
          <HowItWorks s={s} />
          <p className="muted small">If the new version doesn’t start, the copy is put back too.</p>
        </>
      )}
      {error && <p className="banner" role="alert">{error}</p>}
    </Dialog>
  );
}

function Manual({ s }) {
  const [copied, setCopied] = useState(false);
  const text = s.commands.join('\n');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* not allowed */ }
  };
  return (
    <div className="upd-manual">
      <p className="small">{s.reason} On the host, run:</p>
      <div className="diff">
        <div className="diff-head"><span className="muted small">commands</span><button className="ghost small-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
        <pre className="upd-cmds">{text}</pre>
      </div>
    </div>
  );
}

function Progress({ s, startedAt, phase, onDone }) {
  const slow = phase === 'restarting' && Date.now() - startedAt > GIVE_UP_MS;
  return (
    <div className="upd-progress" role="status">
      <p>
        <span className="spinner" aria-hidden="true" />{' '}
        {phase === 'restarting' ? 'Captain is restarting…' : `Updating to ${s?.running?.to || 'the new version'}…`}
      </p>
      {s?.running?.log && <pre className="log-text upd-log">{s.running.log}</pre>}
      {slow && (
        <p className="banner">
          Captain hasn’t answered for 5 minutes. On the host, <code>docker ps -a</code> and <code>docker logs captain-self-update</code> show what happened.
          {' '}<button className="ghost small-btn" onClick={onDone}>Stop waiting</button>
        </p>
      )}
    </div>
  );
}

function AutoUpdate({ s, readOnly, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (patch) => {
    setBusy(true);
    try {
      onChange(await api.updateSettings(patch));
      setError('');
    } catch (e) { setError(e.status === 403 ? `${e.message}: changing this needs an admin and read-only mode off.` : e.message); }
    setBusy(false);
  };
  const { auto, hour } = s.settings;
  return (
    <div className="upd-auto">
      <div className="upd-auto-row">
        <button role="switch" aria-checked={auto} aria-label="Update Captain automatically"
          className={`switch ${auto ? 'on' : ''}`} disabled={busy || readOnly} onClick={() => save({ auto: !auto })} />
        <span>Update automatically, daily at</span>
        <select aria-label="Hour of the automatic update" value={hour} disabled={busy || readOnly}
          onChange={(e) => save({ hour: Number(e.target.value) })}>
          {HOURS.map(([h, label]) => <option key={h} value={h}>{label}</option>)}
        </select>
        <span className="muted small">server time, now {serverClock(s.serverTime)}</span>
      </div>
      <p className="muted small">
        Only updates that need no file change run on their own; a pinned version is announced instead.
        {s.checkEnabled ? '' : ' Turning this on also asks GitHub at that hour, although the automatic check is off.'}
      </p>
      {error && <p className="banner" role="alert">{error}</p>}
    </div>
  );
}

/** The Updates panel: whether a new Captain is out, updating it in place, and the automatic switch. */
export default function UpdatePanel({ readOnly, onUnauthorized }) {
  const [s, setS] = useState(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [dialog, setDialog] = useState(null);
  // When an update was started from this page (or found running): the page follows it.
  const [follow, setFollow] = useState(null);
  const [phase, setPhase] = useState(null);

  const take = useCallback((next) => {
    setS(next);
    announceUpdate(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api.updateStatus();
      take(next);
      setError('');
      if (next.running) setFollow((f) => f || next.running.since);
    } catch (e) {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError(e.message);
    }
  }, [onUnauthorized, take]);
  useEffect(() => { load(); }, [load]);

  // Follow the update through Captain's restart; reload once the new one answers.
  const following = useRef(null);
  following.current = follow;
  const tick = useCallback(async () => {
    if (!follow) return;
    let next = null;
    try { next = await api.updateStatus(); } catch (e) {
      if (e instanceof UnauthorizedError) { onUnauthorized?.(); return; }
    }
    if (following.current !== follow) return;
    const p = updatePhase(next, follow);
    setPhase(p);
    if (next) take(next);
    if (p === 'done') {
      setFollow(null);
      if (next.lastResult.status === 'updated') window.location.reload();
    }
  }, [follow, onUnauthorized, take]);
  usePolling(tick, POLL_MS);

  const check = async () => {
    setChecking(true);
    try { take(await api.updateCheck()); setError(''); } catch (e) { setError(e.message); }
    setChecking(false);
  };
  const started = () => {
    setDialog(null);
    setPhase('waiting');
    setFollow(Date.now() - 1000);
  };

  if (!s) {
    return (
      <section className="panel">
        <div className="panel-head"><h2>Updates</h2></div>
        {error ? <p className="banner">{error}</p> : <p className="muted small">Loading…</p>}
      </section>
    );
  }
  const sum = updateSummary(s);
  const adminNote = readOnly ? 'Captain is read-only' : undefined;
  return (
    <section className="panel upd">
      <div className="panel-head">
        <h2>Updates</h2>
        <span className="muted small">
          {s.checkedAt ? `checked ${ago(s.checkedAt)}` : 'not checked yet'}
          {!s.checkEnabled && ' · the automatic check is off'}
        </span>
        <button className="ghost small-btn" onClick={check} disabled={checking || Boolean(follow)}>{checking ? 'Checking…' : 'Check now'}</button>
      </div>
      {follow ? <Progress s={s} startedAt={follow} phase={phase} onDone={() => { setFollow(null); load(); }} /> : (
        <>
          <p className={`upd-head ${sum.tone}`}>
            {sum.headline.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
            {s.newVersion && <> · <a href={s.releaseUrl} target="_blank" rel="noreferrer">what’s new</a></>}
          </p>
          {s.checkError && <p className="muted small">Couldn’t ask GitHub: {s.checkError}.</p>}
          {sum.action === 'update' && (
            <button onClick={() => setDialog('update')} disabled={readOnly} title={adminNote}>{sum.button}</button>
          )}
          {sum.action === 'review' && (
            <button onClick={() => setDialog('review')} disabled={readOnly} title={adminNote}>{sum.button}</button>
          )}
          {sum.action === 'manual' && <Manual s={s} />}
          {!s.available && s.reason && <p className="muted small">{s.reason}</p>}
          {s.lastResult && (
            <div className="upd-last">
              <p className={`small ${['updated', 'current'].includes(s.lastResult.status) ? 'ok-text' : 'bad-text'}`}>
                {resultLine(s.lastResult)} <span className="muted">· {ago(s.lastResult.at)}</span>
              </p>
              {s.lastResult.log && !['updated', 'current'].includes(s.lastResult.status) && (
                <details className="small"><summary>Helper log</summary><pre className="log-text upd-log">{s.lastResult.log}</pre></details>
              )}
            </div>
          )}
          {error && <p className="banner" role="alert">{error}</p>}
        </>
      )}
      <AutoUpdate s={s} readOnly={readOnly} onChange={take} />
      {dialog === 'update' && (
        <ConfirmUpdate s={s} label={sum.button} onClose={() => setDialog(null)}
          onStart={async () => { await api.updateStart(); started(); }} />
      )}
      {dialog === 'review' && <ReviewEdit s={s} onClose={() => setDialog(null)} onStarted={started} />}
    </section>
  );
}
