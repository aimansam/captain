import { useState } from 'react';
import { ago, api } from '../api.js';

const EVERY = { 6: 'Every 6 hours', 12: 'Every 12 hours', 24: 'Every day', 168: 'Every week' };

const inTime = (ms) => {
  const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
  if (s < 60) return 'in under a minute';
  if (s < 3600) return `in ${Math.round(s / 60)} min`;
  if (s < 86400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86400)} d`;
};

const why = (p) => {
  if (p.self) return 'Captain itself: update it with the install script';
  if (p.patched) return 'an app patch is applied: revert it before updating';
  if (p.digestPinned === false) return 'image is not pinned by digest (policy requires digest pinning)';
  return 'its compose files are not reachable from Captain';
};

function ItemStatus({ item, onLog }) {
  if (item.status === 'queued') return <span className="muted small">waiting</span>;
  if (item.status === 'running') return <span className="status-line small"><span className="spinner" />updating…</span>;
  return (
    <span className="small">
      {item.status === 'done' ? <span className="ok-text">updated</span> : <span className="bad-text">failed{item.error ? `: ${item.error}` : ''}</span>}
      {item.jobId && <> · <button className="link small" onClick={() => onLog(item)}>log</button></>}
    </span>
  );
}

/** The running (or just finished) Update all / automatic run, one line per project. */
export function BatchPanel({ batch, onLog, onDismiss }) {
  const current = batch.items.findIndex((i) => i.status === 'running' || i.status === 'queued') + 1;
  const finished = Boolean(batch.finishedAt);
  return (
    <section className="panel batch">
      <div className="panel-head">
        <h2>{finished ? 'Update finished' : `Updating ${current || batch.items.length} of ${batch.items.length}`}</h2>
        <span className="muted small">{batch.source === 'auto' ? 'automatic' : 'Update all'} · started {ago(batch.startedAt)}</span>
        {finished && <button className="ghost" onClick={onDismiss}>Dismiss</button>}
      </div>
      <ul className="batch-list">
        {batch.items.map((i) => (
          <li key={i.project}>
            <b>{i.project}</b>
            <span className="muted small">{i.images.join(', ')}</span>
            <ItemStatus item={i} onLog={onLog} />
          </li>
        ))}
      </ul>
      {!finished && <p className="muted small">Projects are updated one at a time; you can leave this page.</p>}
    </section>
  );
}

/** Confirm step for Update all: what will be recreated, and what is left out. */
export function UpdateAllConfirm({ projects, onCancel, onStarted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = projects.filter((p) => p.eligible && p.updates.length);
  const left = projects.filter((p) => !p.eligible && p.updates.length);
  const start = async () => {
    setBusy(true);
    try {
      await api.updateAll();
      await onStarted();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="confirm-box">
      <p className="small">
        Pulls the newer builds and recreates {go.length === 1 ? 'this project' : `these ${go.length} projects`}, one at a time.
        Their containers restart briefly; volumes are kept. Containers started without compose aren't included.
      </p>
      <ul className="batch-list">
        {go.map((p) => <li key={p.project}><b>{p.project}</b><span className="muted small">{p.updates.join(', ')}{p.repatch ? ' · OS patch will be re-applied' : ''}</span></li>)}
      </ul>
      {go.some((p) => p.repatch) && (
        <p className="muted small">OS-patched projects are pulled and recreated, then patched again with copa and switched automatically.</p>
      )}
      <p className="muted small">
        To preview what a build fixes before switching, open the image's Updates tab and use <b>Scan to compare</b>:
        Captain scans the candidate tag/digest from the registry and shows fixed, remaining and new findings.
      </p>
      {left.length > 0 && (
        <p className="muted small">
          Not included: {left.map((p) => `${p.project} (${why(p)})`).join('; ')}.
        </p>
      )}
      {error && <p className="banner">{error}</p>}
      <div className="confirm-actions">
        <button disabled={busy} onClick={start}>Update {go.length} {go.length === 1 ? 'project' : 'projects'}</button>
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function RunLine({ run }) {
  const ok = run.items.filter((i) => i.status === 'done').map((i) => i.project);
  const bad = run.items.filter((i) => i.status === 'failed').map((i) => i.project);
  return (
    <li>
      <span className="muted small" title={new Date(run.startedAt).toLocaleString()}>{ago(run.startedAt)}</span>
      <span className="small">{run.source === 'auto' ? 'Automatic' : 'Update all'}:</span>
      <span className="small">
        {!run.items.length && <span className="muted">nothing to update</span>}
        {ok.length > 0 && <span className="ok-text">updated {ok.join(', ')}</span>}
        {ok.length > 0 && bad.length > 0 && ' · '}
        {bad.length > 0 && <span className="bad-text">failed {bad.join(', ')}</span>}
      </span>
    </li>
  );
}

/** Automatic updates: which projects, how often, and what happened. Off until a project is switched on. */
export function AutoUpdatePanel({ overview, readOnly, onChange }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  // Shown straight away, before the server answers; dropped once the overview is reloaded.
  const [pending, setPending] = useState({});
  const autoOf = (p) => (p.project in pending ? pending[p.project] : p.auto);
  const interval = pending.intervalHours ?? overview.intervalHours;
  const on = overview.projects.filter(autoOf);
  const disabled = readOnly || !overview.allowed;

  const onAction = async (promise) => {
    try { await promise; setError(''); await onChange(); } catch (e) { setError(e.message); }
  };
  const set = async (body, optimistic) => {
    setPending((x) => ({ ...x, ...optimistic }));
    try {
      await api.autoUpdateSet(body);
      setError('');
      await onChange();
    } catch (e) {
      setError(e.message);
    }
    setPending((x) => {
      const rest = { ...x };
      for (const k of Object.keys(optimistic)) delete rest[k];
      return rest;
    });
  };

  return (
    <section className="panel auto-upd">
      <div className="panel-head">
        <h2>Automatic updates</h2>
        <span className={`pill ${on.length && !disabled ? 'ok' : ''}`}>{on.length && !disabled ? 'On' : 'Off'}</span>
        <span className="muted small auto-sum">
          {disabled ? 'Read-only mode: nothing is updated automatically.'
            : on.length ? <>{on.map((p) => p.project).join(', ')} · {EVERY[interval].toLowerCase()}{overview.nextRun && <> · next {inTime(overview.nextRun)}</>}</>
              : 'Switch on the projects that should take newer builds by themselves.'}
          {overview.maintenanceWindow && <span className="muted small"> · window {overview.maintenanceWindow} UTC</span>}
          {overview.policy?.requireApproval && <span className="muted small"> · approval required (scheduled updates paused)</span>}
        </span>
        <button className="ghost" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Settings'}</button>
      </div>
      {open && (
        <div className="auto-body">
          <p className="muted small">
            On a schedule, Captain checks the registries and, for the projects switched on here, pulls newer builds of the
            tags they already use and recreates them. New versions are never applied automatically. Switching a project
            on doesn't update it straight away: the first run comes one interval later.
          </p>
          {error && <p className="banner">{error}</p>}
          <label className="inline small">
            How often{' '}
            <select value={interval} disabled={disabled}
              onChange={(e) => { const h = Number(e.target.value); set({ intervalHours: h }, { intervalHours: h }); }}>
              {overview.intervals.map((h) => <option key={h} value={h}>{EVERY[h] || `Every ${h} hours`}</option>)}
            </select>
          </label>
          <ul className="auto-list">
            {overview.projects.map((p) => (
              <li key={p.project} className={p.eligible ? '' : 'muted'}>
                <label className="opt inline">
                  <input type="checkbox" checked={autoOf(p)} disabled={disabled || (!p.eligible && !p.auto)}
                    onChange={() => set({ project: p.project, auto: !autoOf(p) }, { [p.project]: !autoOf(p) })} />
                  <b>{p.project}</b>
                </label>
                <span className="muted small">{p.eligible ? p.images.join(', ') : why(p)}</span>
                {p.eligible && p.updates.length > 0 && <span className="upd-badge on">newer build waiting</span>}
              </li>
            ))}
          </ul>
          {overview.pendingApprovals?.length > 0 && (
            <>
              <h3>Pending approvals</h3>
              <ul className="run-list">
                {overview.pendingApprovals.map((a) => (
                  <li key={a.id}>
                    <span className="small"><b>{a.projects.map((p) => p.project).join(', ')}</b> · requested {ago(a.createdAt)}</span>
                    {!disabled && (
                      <>
                        {' '}<button className="small-btn" onClick={() => onAction(api.autoUpdateApprove(a.id))}>Approve</button>
                        {' '}<button className="ghost small-btn" onClick={() => onAction(api.autoUpdateDismiss(a.id))}>Dismiss</button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {overview.history.length > 0 && (
            <>
              <h3>Recent runs</h3>
              <ul className="run-list">{overview.history.map((r) => <RunLine key={r.id} run={r} />)}</ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
