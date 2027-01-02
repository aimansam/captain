import { useCallback, useEffect, useRef, useState } from 'react';
import Dialog from '../layout/Dialog.jsx';
import { api, fmtBytes, UnauthorizedError } from '../../api.js';
import { useAccess } from '../../hooks/useAccess.js';
import { activityCounts, ACTIVITY_GROUPS, backupSummary, diskParts, filterActivity } from '../../system.js';
import Section from '../layout/Section.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import { Broom } from '../layout/Icons.jsx';
import CleanupModal from '../cleanup/CleanupModal.jsx';
import RebuildModal from '../containers/RebuildModal.jsx';
import { RecentActions } from '../deploy/UpdateHistory.jsx';
import UpdatePanel from './UpdatePanel.jsx';
import { href } from '../../router.js';

const RELEASES = 'https://github.com/aimansam/captain/releases';
const today = () => new Date().toISOString().slice(0, 10);

function Disk({ disk, readOnly, onCleanup }) {
  const parts = diskParts(disk);
  return (
    <Section title="Disk" hint={`What Docker uses${disk?.free != null ? ', and the free space where Captain keeps its data' : ''}.`}
      actions={!readOnly && <button className="btn" onClick={onCleanup}><Broom /> Cleanup</button>}>
      {!disk ? <p className="muted">Docker didn’t report disk use.</p> : (
        <>
          {disk.low && (
            <p className="banner">
              Only {fmtBytes(disk.free)} free: patching and rebuilds need {fmtBytes(disk.minFree)} (<code>MIN_FREE_DISK_MB</code>). Cleanup can free unused images and build cache.
            </p>
          )}
          <p className="disk-sums">
            <span><b>{fmtBytes(disk.used)}</b> used by Docker</span>
            {disk.free != null && <span className={disk.low ? 'bad-text' : ''}><b>{fmtBytes(disk.free)}</b> free</span>}
          </p>
          <div className="disk-bar" role="img" aria-label={parts.map((p) => `${p.label} ${fmtBytes(p.bytes)}`).join(', ')}>
            {parts.map((p) => <span key={p.key} style={{ flexGrow: p.share }} title={`${p.label}: ${fmtBytes(p.bytes)}`} />)}
          </div>
          <ul className="disk-parts">
            {parts.map((p) => (
              <li key={p.key}><i />{p.label}<span className="muted">{p.share >= 0.01 ? `${Math.round(p.share * 100)}%` : 'under 1%'}</span><b>{fmtBytes(p.bytes)}</b></li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

const Protection = ({ on, bad = false, yes = 'On', no = 'Off' }) => <dd className={on ? 'ok-text' : bad ? 'bad-text' : ''}>{on ? yes : no}</dd>;

function Docker({ d }) {
  return (
    <Section title="Docker" hint={d.os}>
      {d.findings.map((f) => <p key={f.title} className="banner">{f.title}. {f.fix}</p>)}
      <dl className="facts">
        <dt>Version</dt><dd>{d.version}</dd>
        <dt>Containers</dt><dd>{d.running} of {d.containers} running</dd>
        <dt>Images</dt><dd>{d.images}</dd>
        <dt>Hardware</dt><dd>{d.cpus} cores, {fmtBytes(d.memTotal)} memory</dd>
        <dt>Kernel</dt><dd>{d.kernel || '—'} <span className="muted">{d.arch}</span></dd>
        <dt>Storage</dt><dd>{d.storageDriver}{d.cgroup && <span className="muted"> · cgroup {d.cgroup}</span>}</dd>
        <dt>Data root</dt><dd><code>{d.rootDir || '—'}</code></dd>
      </dl>
      <div className="group-head"><h3>Protection</h3></div>
      <dl className="facts">
        <dt>Seccomp</dt><Protection on={d.seccomp} bad />
        <dt>AppArmor</dt><Protection on={d.apparmor} />
        <dt>Runs as</dt><Protection on={d.rootless} yes="A normal user (rootless)" no="Root" />
        {d.userns && <><dt>User namespaces</dt><Protection on /></>}
        {d.liveRestore && <><dt>Live restore</dt><Protection on /></>}
      </dl>
    </Section>
  );
}

function Captain({ c }) {
  const { admin } = useAccess();
  return (
    <Section title="Captain" hint={c.version ? `Version ${c.version}` : 'A development build'}
      actions={<>
        {admin && <a className="btn btn-sm" href={href('settings')}>Settings</a>}
        <a className="btn btn-sm" href={RELEASES} target="_blank" rel="noreferrer">Releases</a>
      </>}>
      <dl className="facts">
        <dt>Scanner</dt><dd>Trivy {c.trivy || <span className="muted">version unknown</span>}</dd>
        <dt>Patcher</dt><dd>copa {c.copa || <span className="muted">version unknown</span>}</dd>
        <dt>Runtime</dt><dd>Node {c.node}</dd>
        <dt>Data</dt><dd><code>{c.dataDir}</code></dd>
      </dl>
    </Section>
  );
}

function RestoreDialog({ summary, onRestore, onClose, busy, error }) {
  return (
    <Dialog label="Restore a backup" busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-danger" disabled={!summary.ok || busy} onClick={onRestore}>{busy ? 'Restoring…' : 'Replace Captain’s records'}</button>
    </>}>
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
    </Dialog>
  );
}

function Backup() {
  const { blocked } = useAccess();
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
    <Section title="Backup" hint="Captain’s own records, as one JSON file.">
      <p>
        Scan results, patch records, deploy records, the security score history, review notes and actions.
        Passwords, tokens and the Trivy database are never included.
      </p>
      <div className="backup-actions">
        <a className="btn" href="/api/system/backup" download={`captain-backup-${today()}.json`}>Download backup</a>
        <button className="btn" disabled={Boolean(blocked)} title={blocked} onClick={() => input.current?.click()}>Restore…</button>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={pick} />
      </div>
      {done && (
        <p className="small ok-text" role="status">
          Restored {done.restored.length} {done.restored.length === 1 ? 'file' : 'files'}. Restart Captain to load them, for example <code>docker restart captain</code>.
        </p>
      )}
      <p className="muted small">To move Captain to another host with everything, copy its data volume while it is stopped: see <code>docs/backup.md</code>.</p>
      {summary && <RestoreDialog summary={summary} busy={busy} error={error} onRestore={restore} onClose={() => { setSummary(null); setError(''); }} />}
    </Section>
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

/**
 * Host things, a tab each: Overview (disk and cleanup, Docker), Captain (its version, updating it,
 * backup) and Activity (every action). Settings have their own page.
 */
export default function SystemPage({ tab, readOnly, onUnauthorized, focus, group }) {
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
  const needsInfo = tab !== 'activity';
  useEffect(() => { if (needsInfo) load(); }, [load, needsInfo]);
  // #/system/updates scrolls to that panel once it's there: on a phone it's below the others.
  useEffect(() => {
    if (info && focus) document.getElementById(`sys-${focus}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [info, focus]);

  if (tab === 'activity') return <Activity readOnly={readOnly} onUnauthorized={onUnauthorized} group={group} />;
  if (error && !info) return <p className="banner">{error}</p>;
  if (!info) return <p className="muted">Loading…</p>;
  const { docker: d, disk, captain } = info;

  if (tab === 'captain') {
    return (
      <div className="sys-grid">
        <div className="sys-col">
          <div id="sys-updates" className="sys-anchor"><UpdatePanel onUnauthorized={onUnauthorized} /></div>
        </div>
        <div className="sys-col">
          <Captain c={captain} />
          <Backup />
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="sys-grid">
        <div className="sys-col"><Disk disk={disk} readOnly={readOnly} onCleanup={() => setCleanup(true)} /></div>
        <div className="sys-col"><Docker d={d} /></div>
      </div>
      {cleanup && <CleanupModal onClose={() => { setCleanup(false); load(); }} />}
    </>
  );
}
