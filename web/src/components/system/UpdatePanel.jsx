import { useCallback, useEffect, useRef, useState } from 'react';
import { useAccess } from '../../hooks/useAccess.js';
import { usePolling } from '../../hooks/usePolling.js';
import { ago, api, UnauthorizedError } from '../../api.js';
import CopyButton from '../layout/CopyButton.jsx';
import Dialog from '../layout/Dialog.jsx';
import ReleaseNotes from './ReleaseNotes.jsx';
import { href } from '../../router.js';
import { HOURS, notesTitle, resultLine, serverClock, updatePhase, updateSummary } from '../../selfUpdate.js';

// How long the page waits for Captain to answer again before saying something looks wrong.
const GIVE_UP_MS = 5 * 60_000;
const POLL_MS = 2000;

/** Lets the System icon's badge follow what this panel learns. */
export const announceUpdate = (status) => window.dispatchEvent(new CustomEvent('captain:update-status', { detail: status }));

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

/**
 * Asks GitHub and the registry again when an update's preview opens, so it shows what would be
 * installed now rather than at the last check, up to 12 hours ago.
 */
function useFreshCheck(onStatus) {
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let on = true;
    api.updateCheck().then((next) => { if (on) onStatus(next); }, () => {}).finally(() => { if (on) setChecking(false); });
    return () => { on = false; };
  }, [onStatus]);
  return checking;
}

/** What an update brings: the notes of each version it includes, or what a rebuild is. */
function WhatShips({ s, checking }) {
  if (checking) return <p className="muted" role="status"><span className="spinner" aria-hidden="true" /> Checking what this update brings…</p>;
  return (
    <div className="upd-notes">
      {s.newVersion ? (
        <>
          <p>Captain {s.current} → <b>{s.newVersion}</b> · <a href={s.releaseUrl} target="_blank" rel="noreferrer">on GitHub</a></p>
          {s.notes?.length > 0
            ? <><p className="small muted">{notesTitle(s)}</p><ReleaseNotes notes={s.notes} /></>
            : <p className="small muted">Captain has no release notes for this version. They are on GitHub.</p>}
        </>
      ) : (
        <>
          <p>A newer build of <code>{s.ref}</code>{s.checkError || !s.latest ? ', usually' : `. It’s still Captain ${s.current}:`} the daily rebuild with the newest system packages, mostly security fixes. Nothing in Captain itself changes.</p>
          {s.imageId && <p className="small"><a href={href('security', 'updates', s.imageId)}>See which vulnerabilities it fixes</a></p>}
        </>
      )}
      {s.checkError && <p className="small muted">Couldn’t ask GitHub just now ({s.checkError}), so something newer may be out.</p>}
    </div>
  );
}

function ConfirmUpdate({ s, onStatus, onStart, onClose }) {
  const checking = useFreshCheck(onStatus);
  const { action, button } = updateSummary(s);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    try { await onStart(); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Dialog label={button || 'Update Captain'} busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" onClick={go} disabled={busy || checking || action !== 'update'}>{busy ? 'Starting…' : 'Update now'}</button>
    </>}>
      {!checking && action !== 'update' ? <p>What can be installed changed since the last check. Close this to see it.</p> : (
        <>
          <WhatShips s={s} checking={checking} />
          <h3 className="upd-sub">How it’s installed</h3>
          <HowItWorks s={s} />
        </>
      )}
      {error && <p className="banner" role="alert">{error}</p>}
    </Dialog>
  );
}

function ReviewEdit({ s, onStatus, onStarted, onClose }) {
  const checking = useFreshCheck(onStatus);
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!checking) api.updateEditPreview().then(setEdit, (e) => setError(e.message));
  }, [checking]);
  const go = async () => {
    setBusy(true);
    try {
      onStarted(await api.updateEditApply({ file: edit.file, hash: edit.hash }));
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Dialog label={s.newVersion ? `Update to ${s.newVersion}` : 'Update Captain'} busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" onClick={go} disabled={busy || !edit}>{busy ? 'Starting…' : 'Change it and update'}</button>
    </>}>
      <p>
        Captain is pinned to <code>{s.ref}</code>, so pulling it again won’t get {s.newVersion}.
      </p>
      <WhatShips s={s} checking={checking} />
      {!checking && !edit && !error && <p className="muted">Reading Captain’s compose setup…</p>}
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
  const text = s.commands.join('\n');
  return (
    <div className="upd-manual">
      <p className="small">{s.reason} On the host, run:</p>
      <div className="diff">
        <div className="diff-head"><span className="muted small">commands</span><CopyButton text={text} /></div>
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
          {' '}<button className="btn btn-sm" onClick={onDone}>Stop waiting</button>
        </p>
      )}
    </div>
  );
}

function AutoUpdate({ s, blocked, onChange }) {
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
          className={`switch ${auto ? 'on' : ''}`} disabled={busy || Boolean(blocked)} title={blocked} onClick={() => save({ auto: !auto })} />
        <span>Update automatically, daily at</span>
        <select aria-label="Hour of the automatic update" value={hour} disabled={busy || Boolean(blocked)} title={blocked}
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
export default function UpdatePanel({ onUnauthorized }) {
  const { scan, blocked } = useAccess();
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
  return (
    <section className="panel upd">
      <div className="panel-head">
        <h2>Updates</h2>
        <span className="muted small">
          {s.checkedAt ? `checked ${ago(s.checkedAt)}` : 'not checked yet'}
          {!s.checkEnabled && ' · the automatic check is off'}
        </span>
        {scan && <button className="btn btn-sm" onClick={check} disabled={checking || Boolean(follow)}>{checking ? 'Checking…' : 'Check now'}</button>}
      </div>
      {follow ? <Progress s={s} startedAt={follow} phase={phase} onDone={() => { setFollow(null); load(); }} /> : (
        <>
          <p className={`upd-head ${sum.tone}`}>
            {sum.headline.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
            {s.newVersion && <> · <a href={s.releaseUrl} target="_blank" rel="noreferrer">{s.notes?.length ? 'on GitHub' : 'what’s new'}</a></>}
          </p>
          {s.newVersion && s.notes?.length > 0 && (
            <div className="upd-notes">
              <p className="small muted">{notesTitle(s)}</p>
              <ReleaseNotes notes={s.notes} />
            </div>
          )}
          {s.checkError && <p className="muted small">Couldn’t ask GitHub: {s.checkError}.</p>}
          {sum.action === 'update' && (
            <button className="btn btn-main" onClick={() => setDialog('update')} disabled={Boolean(blocked)} title={blocked}>{sum.button}</button>
          )}
          {sum.action === 'review' && (
            <button className="btn btn-main" onClick={() => setDialog('review')} disabled={Boolean(blocked)} title={blocked}>{sum.button}</button>
          )}
          {sum.action === 'manual' && <Manual s={s} />}
          {!s.available && s.reason && <p className="muted small">{s.reason}</p>}
          {s.lastResult && (
            <div className="upd-last">
              <p className={`small ${['updated', 'current'].includes(s.lastResult.status) ? 'ok-text' : 'bad-text'}`}>
                {resultLine(s.lastResult)} <span className="muted">· {ago(s.lastResult.at)}</span>
              </p>
              {s.lastResult.notes?.length > 0 && (
                <details className="small upd-changed"><summary>What changed</summary><ReleaseNotes notes={s.lastResult.notes} /></details>
              )}
              {s.lastResult.log && !['updated', 'current'].includes(s.lastResult.status) && (
                <details className="small"><summary>Helper log</summary><pre className="log-text upd-log">{s.lastResult.log}</pre></details>
              )}
            </div>
          )}
          {error && <p className="banner" role="alert">{error}</p>}
        </>
      )}
      <AutoUpdate s={s} blocked={blocked} onChange={take} />
      {dialog === 'update' && (
        <ConfirmUpdate s={s} onStatus={take} onClose={() => setDialog(null)}
          onStart={async () => { await api.updateStart(); started(); }} />
      )}
      {dialog === 'review' && <ReviewEdit s={s} onStatus={take} onClose={() => setDialog(null)} onStarted={started} />}
    </section>
  );
}
