import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtBytes, UnauthorizedError } from '../../api.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { activityCounts, ACTIVITY_GROUPS, backupSummary, diskParts, filterActivity } from '../../system.js';
import { StatStrip } from '../layout/TopBar.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import { Broom } from '../layout/Icons.jsx';
import CleanupModal from '../cleanup/CleanupModal.jsx';
import RebuildModal from '../containers/RebuildModal.jsx';
import { RecentActions } from '../deploy/UpdateHistory.jsx';
import UpdatePanel from './UpdatePanel.jsx';

const RELEASES = 'https://github.com/aimansam/captain/releases';
const today = () => new Date().toISOString().slice(0, 10);

function Disk({ disk, readOnly, onCleanup }) {
  const parts = diskParts(disk);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Disk</h2>
        <span className="muted small">what Docker uses{disk?.free != null && `, and free space where Captain keeps its data`}</span>
        {!readOnly && <button className="ghost" onClick={onCleanup}><Broom /> Cleanup</button>}
      </div>
      {!disk ? <p className="muted small">Docker didn’t report disk use.</p> : (
        <>
          <div className="disk-bar" role="img" aria-label={parts.map((p) => `${p.label} ${fmtBytes(p.bytes)}`).join(', ')}>
            {parts.map((p) => <span key={p.key} className={`seg-${p.key}`} style={{ flexGrow: p.share }} title={`${p.label}: ${fmtBytes(p.bytes)}`} />)}
          </div>
          <ul className="disk-legend">
            {parts.map((p) => (
              <li key={p.key}><i className={`seg-${p.key}`} />{p.label} <b>{fmtBytes(p.bytes)}</b></li>
            ))}
          </ul>
          {disk.low && (
            <p className="banner">
              Only {fmtBytes(disk.free)} free: patching and rebuilds need {fmtBytes(disk.minFree)} (<code>MIN_FREE_DISK_MB</code>). Cleanup can free unused images and build cache.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Docker({ d }) {
  return (
    <section className="panel">
      <div className="panel-head"><h2>Docker</h2><span className="muted small">{d.os}</span></div>
      <div className="daemon-chips">
        <span className={`chip ${d.seccomp ? 'good' : 'bad'}`}>seccomp {d.seccomp ? 'on' : 'off'}</span>
        <span className={`chip ${d.apparmor ? 'good' : ''}`}>AppArmor {d.apparmor ? 'on' : 'off'}</span>
        <span className={`chip ${d.rootless ? 'good' : ''}`}>{d.rootless ? 'rootless' : 'runs as root'}</span>
        {d.userns && <span className="chip good">user namespaces</span>}
        {d.liveRestore && <span className="chip good">live restore</span>}
      </div>
      <dl className="facts">
        <dt>Version</dt><dd>{d.version}</dd>
        <dt>Kernel</dt><dd>{d.kernel || '—'} <span className="muted">{d.arch}</span></dd>
        <dt>Hardware</dt><dd>{d.cpus} cores · {fmtBytes(d.memTotal)} memory</dd>
        <dt>Storage</dt><dd>{d.storageDriver}{d.cgroup && <span className="muted"> · cgroup {d.cgroup}</span>}</dd>
        <dt>Data root</dt><dd><code>{d.rootDir || '—'}</code></dd>
      </dl>
      {d.findings.map((f) => <p key={f.title} className="banner">{f.title}. {f.fix}</p>)}
    </section>
  );
}

function Captain({ c }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Captain</h2>
        <span className="muted small">{c.version ? `version ${c.version}` : 'a development build'}</span>
        <a className="ghost small-btn" href={RELEASES} target="_blank" rel="noreferrer">Releases</a>
      </div>
      <dl className="facts">
        <dt>Scanner</dt><dd>Trivy {c.trivy || <span className="muted">version unknown</span>}</dd>
        <dt>Patcher</dt><dd>copa {c.copa || <span className="muted">version unknown</span>}</dd>
        <dt>Runtime</dt><dd>Node {c.node}</dd>
        <dt>Data</dt><dd><code>{c.dataDir}</code></dd>
      </dl>
    </section>
  );
}

function Settings({ settings }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Settings</h2>
        <span className="muted small">change them in Captain’s <code>.env</code> or compose file, then recreate it; secrets show only whether they are set</span>
      </div>
      <div className="settings">
        {settings.map((s) => (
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

function RestoreDialog({ summary, onRestore, onClose, busy, error }) {
  const ref = useRef(null);
  useFocusTrap(ref);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy, onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Restore a backup" ref={ref}>
        <div className="modal-head">
          <h2>Restore a backup</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div className="modal-body">
          {!summary.ok ? <p className="banner" role="alert">{summary.error}</p> : (
            <>
              <p>
                From {summary.createdAt ? new Date(summary.createdAt).toLocaleString() : 'an unknown date'}. It replaces Captain’s own records with the backup’s:
              </p>
              <ul className="restore-files">
                {summary.files.map((f) => (
                  <li key={f.name}><b>{f.label}</b> <span className="muted small">{f.items} {f.items === 1 ? 'entry' : 'entries'} · <code>{f.name}</code></span></li>
                ))}
              </ul>
              {summary.ignored.length > 0 && <p className="muted small">Ignored, not Captain state: {summary.ignored.join(', ')}.</p>}
              <p className="muted small">
                Containers, images and compose files are not touched. Records missing from the backup stay as they are.
                Captain needs a restart afterwards to load them. <a href="/api/system/backup" download={`captain-backup-${today()}.json`}>Download the current state first</a>.
              </p>
            </>
          )}
          {error && <p className="banner" role="alert">{error}</p>}
        </div>
        <div className="modal-foot">
          <span />
          <div className="confirm-actions">
            <button className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="danger-btn" disabled={!summary.ok || busy} onClick={onRestore}>{busy ? 'Restoring…' : 'Replace Captain’s records'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Backup({ readOnly }) {
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const input = useRef(null);

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setDone(null);
    setSummary(backupSummary(await file.text()));
  };
  const restore = async () => {
    setBusy(true);
    try {
      const r = await api.systemRestore(summary.data);
      setDone(r);
      setSummary(null);
    } catch (e) {
      setError(e.status === 403 ? `${e.message}. Restoring needs an admin and read-only mode off.` : e.message);
    }
    setBusy(false);
  };

  return (
    <section className="panel">
      <div className="panel-head"><h2>Backup</h2><span className="muted small">Captain’s own records, as one JSON file</span></div>
      <p className="small">
        Scan results, patch records, deploy records, the security score history, review notes and actions.
        Passwords, tokens and the Trivy database are never included.
      </p>
      <div className="backup-actions">
        <a className="btn-link" href="/api/system/backup" download={`captain-backup-${today()}.json`}>Download backup</a>
        <button className="ghost" disabled={readOnly} title={readOnly ? 'Captain is read-only' : undefined} onClick={() => input.current?.click()}>Restore…</button>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={pick} />
      </div>
      {done && (
        <p className="small ok-text" role="status">
          Restored {done.restored.length} {done.restored.length === 1 ? 'file' : 'files'}. Restart Captain to load them, for example <code>docker restart captain</code>.
        </p>
      )}
      <p className="muted small">To move Captain to another host with everything, copy its data volume while it is stopped: see <code>docs/backup.md</code>.</p>
      {summary && <RestoreDialog summary={summary} busy={busy} error={error} onRestore={restore} onClose={() => { setSummary(null); setError(''); }} />}
    </section>
  );
}

function Activity({ readOnly, onUnauthorized, group: linkedGroup }) {
  const [actions, setActions] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [group, setGroup] = useState(linkedGroup || 'all');
  useEffect(() => { if (linkedGroup) setGroup(linkedGroup); }, [linkedGroup]);
  const [rolling, setRolling] = useState('');
  const [log, setLog] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setActions(await api.securityActions());
      setError('');
    } catch (e) {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => { load(); }, [load]);
  const busy = (actions?.items || []).some((a) => a.status === 'running' || a.status === 'queued');
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy, load]);

  const rollback = async (project) => {
    setRolling(project);
    try {
      const r = await api.rollbackProject(project);
      if (r.jobId) setLog({ project, jobId: r.jobId, title: `Rollback ${project}` });
      await load();
    } catch (e) { setError(e.message); }
    setRolling('');
  };

  const items = actions?.items || [];
  const counts = activityCounts(items);
  return (
    <>
      <RecentActions
        title="Activity"
        actions={actions}
        items={filterActivity(items, group)}
        toolbar={items.length > 0 && (
          <FilterChips label="Show" value={group} onChange={setGroup}
            items={ACTIVITY_GROUPS.map(([k, label]) => [k, label, k === 'all' ? null : counts[k], k === 'failed' && counts.failed ? 'bad' : undefined])
              .filter(([k, , n]) => k === 'all' || n > 0 || k === group)} />
        )}
        loading={loading} error={error} onRetry={load}
        rolling={rolling} readOnly={readOnly} onRollback={rollback} onLog={setLog}
      />
      {log && (
        <RebuildModal project={log.project} existingJob={log.jobId || null} title={log.title || null}
          onClose={() => { setLog(null); load(); }} />
      )}
    </>
  );
}

/** Host things: disk and cleanup, Docker, Captain and its settings, backup, and every action. */
export default function SystemPage({ readOnly, onUnauthorized, focus, group }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [cleanup, setCleanup] = useState(false);

  const load = useCallback(async () => {
    try {
      setInfo(await api.systemInfo());
      setError('');
    } catch (e) {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError(e.message);
    }
  }, [onUnauthorized]);
  useEffect(() => { load(); }, [load]);
  // A link such as #/system/updates or #/system/activity/failed scrolls to that panel once it's there.
  useEffect(() => {
    if (info && focus) document.getElementById(`sys-${focus}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [info, focus, group]);

  if (error && !info) return <p className="banner">{error}</p>;
  if (!info) return <p className="muted">Loading…</p>;
  const { docker: d, disk, captain } = info;

  return (
    <>
      <section className="panel strip-panel">
        <StatStrip items={[
          { label: 'Docker', value: d.version, hint: d.storageDriver },
          { label: 'Containers', value: <>{d.running}<small> / {d.containers}</small></>, hint: 'running' },
          { label: 'Images', value: d.images },
          disk && { label: 'Docker disk', value: fmtBytes(disk.used) },
          disk?.free != null && { label: 'Free', value: fmtBytes(disk.free), tone: disk.low ? 'bad' : undefined, hint: disk.low ? 'below MIN_FREE_DISK_MB' : 'for Captain’s data' },
          { label: 'Captain', value: captain.version || 'dev' },
        ]} />
      </section>
      <div className="sys-grid">
        <div className="sys-col">
          <Disk disk={disk} readOnly={readOnly} onCleanup={() => setCleanup(true)} />
          <Docker d={d} />
        </div>
        <div className="sys-col">
          <Captain c={captain} />
          <div id="sys-updates" className="sys-anchor"><UpdatePanel readOnly={readOnly} onUnauthorized={onUnauthorized} /></div>
          <Backup readOnly={readOnly} />
        </div>
      </div>
      <Settings settings={info.settings} />
      <div id="sys-activity" className="sys-anchor"><Activity readOnly={readOnly} onUnauthorized={onUnauthorized} group={group} /></div>
      {cleanup && <CleanupModal onClose={() => { setCleanup(false); load(); }} />}
    </>
  );
}
