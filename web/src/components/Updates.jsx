import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api } from '../api.js';
import { AutoUpdatePanel, BatchPanel, UpdateAllConfirm } from './AutoUpdate.jsx';
import { Chevron } from './Icons.jsx';
import { UpdateSection, useImageDetail } from './ImageFix.jsx';
import RebuildModal from './RebuildModal.jsx';
import { CopyButton } from './Remedy.jsx';
import { Counts, imageName } from './Vulnerabilities.jsx';

// Which group an image falls in, from its update check.
function groupOf(i) {
  const u = i.update;
  if (!i.ref) return 'local';
  if (!u || u.status === 'never') return 'unchecked';
  if (u.status === 'checking') return 'checking';
  if (u.status === 'error') return 'error';
  if (u.inRegistry === false) return 'local';
  if (u.newerBuild) return 'build';
  const c = u.candidates || {};
  if (c.patch || c.minor) return 'version';
  if (c.major) return 'major';
  return 'current';
}

const GROUPS = [
  ['build', 'Newer build', 'Same tag, rebuilt upstream: usually just security and bug fixes. Safe to update.'],
  ['version', 'Newer version', 'A newer patch or minor release of the same tag line. Change the image line to switch.'],
  ['major', 'New major version only', 'Read the release notes before switching: major versions can need migrations.'],
  ['checking', 'Checking', null],
  ['error', "Couldn't check", null],
];
const QUIET = [
  ['current', 'Up to date'],
  ['local', 'Not in a public registry (built here or private)'],
  ['unchecked', 'Not checked yet'],
];

function whatsNew(u) {
  if (!u || u.status !== 'done') return null;
  const c = u.candidates || {};
  const parts = [];
  if (u.newerBuild) parts.push(`newer build of ${u.tag}`);
  for (const k of ['patch', 'minor', 'major']) if (c[k]) parts.push(`${c[k]} (${k})`);
  return parts.join(' · ');
}

function UpdateDetail({ image, available, readOnly, onCheck, onRebuild }) {
  const { detail, error, compare } = useImageDetail(image.imageId, `${image.status}|${image.update?.checkedAt}`);
  if (error) return <p className="banner">{error}</p>;
  if (!detail) return <p className="muted small">Loading…</p>;
  return (
    <div className="upd-detail">
      {!detail.scanned && (
        <p className="muted small">Scan the image in use first (Vulnerabilities tab) to see what each update would fix.</p>
      )}
      <UpdateSection image={image} detail={detail} available={available} readOnly={readOnly}
        onCheck={onCheck} onCompare={compare} onRebuild={onRebuild} />
    </div>
  );
}

function UpdateRow({ image, open, onToggle, onOpenImage, ...rest }) {
  const u = image.update;
  return (
    <div className="img">
      <div className="img-row upd-list-row">
        <button className="ghost icon" aria-label="Show update" onClick={onToggle}><Chevron open={open} /></button>
        <div className="img-name">
          <button className="link img-link" title={image.imageId} onClick={onToggle}>{imageName(image)}</button>
          <div className="sub">used by {image.containers.slice(0, 3).join(', ')}{image.containers.length > 3 && ` +${image.containers.length - 3}`}</div>
        </div>
        <div className="img-result">
          {u?.status === 'checking' && <span className="status-line small"><span className="spinner" />Asking the registry…</span>}
          {u?.status === 'error' && <span className="err-text" title={u.error}>{u.error}</span>}
          {whatsNew(u) && <span className="small upd-new">{whatsNew(u)}</span>}
        </div>
        <div className="img-result">
          {image.status === 'done'
            ? <button className="link small" onClick={() => onOpenImage(image.imageId)} title="Open its findings"><Counts counts={image.counts} /></button>
            : <span className="muted small">not scanned</span>}
        </div>
      </div>
      {open && <UpdateDetail image={image} {...rest} />}
    </div>
  );
}

export default function Updates({ readOnly, onOpenImage }) {
  const [images, setImages] = useState(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [rebuild, setRebuild] = useState(null); // { project, pull, jobId }
  const [auto, setAuto] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [shownBatch, setShownBatch] = useState(null); // id of the batch whose result stays on screen
  const [actions, setActions] = useState({ items: [], deploys: [], retention: { max: 200, maxAgeDays: 90 } });
  const [catalog, setCatalog] = useState({ projects: [], policies: {} });
  const [templates, setTemplates] = useState([]);
  const [rolling, setRolling] = useState('');
  const rollback = async (project) => {
    setRolling(project);
    setError('');
    try {
      const r = await api.rollbackProject(project);
      if (r.jobId) setRebuild({ project, jobId: r.jobId, title: `Rollback ${project}` });
      await load();
    } catch (e) { setError(e.message); }
    setRolling('');
  };
  const promote = async (project, to) => {
    setRolling(`${project}->${to}`);
    setError('');
    try {
      const r = await api.promoteProject(project, to);
      if (r.jobId) setRebuild({ project: to, jobId: r.jobId, title: `Promote ${project} → ${to}` });
      await load();
    } catch (e) { setError(e.message); }
    setRolling('');
  };

  const load = useCallback(async () => {
    try {
      const [i, s, a, act, cat, tpl] = await Promise.all([
        api.securityImages(), api.securityStatus(), api.autoUpdate(), api.securityActions(), api.securityCatalog(), api.templates(),
      ]);
      setImages(i);
      setAvailable(s.available !== false);
      setAuto(a);
      setActions(act);
      setCatalog(cat);
      setTemplates(tpl.templates || []);
      if (a.batch) setShownBatch(a.batch.id);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const mergeProgress = useCallback(async () => {
    try {
      const p = await api.securityProgress();
      setImages((prev) => prev && prev.map((i) => {
        const x = p.images[i.imageId];
        return x ? { ...i, ...x, update: x.update ?? i.update } : i;
      }));
    } catch { /* keep the last view */ }
  }, []);

  const checking = images?.some((i) => i.update?.status === 'checking');
  const updating = Boolean(auto?.batch);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (!checking && !updating) {
      if (wasBusy.current) { wasBusy.current = false; load(); }
      return undefined;
    }
    wasBusy.current = true;
    const tick = async () => {
      await mergeProgress();
      if (updating) {
        try {
          const a = await api.autoUpdate();
          setAuto(a);
          if (a.batch) setShownBatch(a.batch.id);
        } catch { /* keep the last view */ }
      }
    };
    const t = setInterval(tick, 1500);
    return () => clearInterval(t);
  }, [checking, updating, mergeProgress, load]);

  const check = async (body) => {
    try {
      await api.securityUpdates(body);
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  if (!images && !error) return <p className="muted">Loading…</p>;

  const all = images || [];
  const by = (g) => all.filter((i) => groupOf(i) === g);
  const checked = all.filter((i) => i.update?.status === 'done');
  const lastChecked = Math.max(0, ...checked.map((i) => i.update.checkedAt || 0));
  const builds = by('build').length;
  const versions = by('version').length;
  const waiting = builds + versions;
  const ready = (auto?.projects || []).filter((p) => p.eligible && p.updates.length);
  const blocked = (auto?.projects || []).filter((p) => !p.eligible && p.updates.length);
  const batch = auto?.batch || (shownBatch && auto?.history[0]?.id === shownBatch ? auto.history[0] : null);
  const canApply = !readOnly && auto?.allowed;

  return (
    <>
      {error && <p className="banner">{error}</p>}
      <section className="panel">
        <div className="panel-head">
          <h2>Image updates</h2>
          <span className="muted small">{checking ? 'asking the registries…' : checked.length ? `checked ${ago(lastChecked)}` : 'not checked yet'}</span>
          <button className={ready.length && canApply ? 'ghost' : ''} disabled={checking} onClick={() => check({ all: true })}>
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
          {canApply && (ready.length > 0 || waiting > 0) && (
            <button disabled={updating || confirm || ready.length === 0} onClick={() => setConfirm(true)}
              title={ready.length
                ? 'Pull newer builds and recreate the compose projects that use them'
                : 'No eligible updates: patched projects must be reverted first, and Captain cannot update itself'}>
              Update all ({ready.length})
            </button>
          )}
        </div>
        <p className="small upd-lead">
          {checked.length === 0 && checking
            ? <span className="muted">Asking each image's registry for newer builds and versions…</span>
            : checked.length === 0
            ? <span className="muted">Captain asks each image's registry whether its tag has a newer build or a newer version. It reads public information only, anonymously, and pulls nothing.</span>
            : waiting === 0
              ? <span className="ok-text">Every image is on its newest build and version line.</span>
              : (
                <>
                  <b>{waiting}</b> {waiting === 1 ? 'image has' : 'images have'} an update:{' '}
                  {builds} newer build{builds === 1 ? '' : 's'} in {ready.length} eligible {ready.length === 1 ? 'project' : 'projects'}
                  {blocked.length > 0 ? ` (${blocked.length} blocked project${blocked.length === 1 ? '' : 's'})` : ''}
                  {versions > 0 ? `, plus ${versions} newer version${versions === 1 ? '' : 's'} that need a compose tag change` : ''}.
                  {' '}Open one to see what it fixes before you switch.
                </>
              )}
        </p>
        {confirm && auto && (
          <UpdateAllConfirm
            projects={auto.projects}
            onCancel={() => setConfirm(false)}
            onStarted={async () => { setConfirm(false); await load(); }}
          />
        )}
      </section>

      {batch && (
        <BatchPanel
          batch={batch}
          onLog={(i) => setRebuild({ project: i.project, jobId: i.jobId })}
          onDismiss={() => setShownBatch(null)}
        />
      )}

      {auto && <AutoUpdatePanel overview={auto} readOnly={readOnly} onChange={load} />}

      <section className="panel">
        <div className="panel-head">
          <h2>Deploy catalog</h2>
          <span className="muted small">
            {catalog.projects.length} compose {catalog.projects.length === 1 ? 'project' : 'projects'}
            {catalog.policies.maintenanceWindow ? ` · window ${catalog.policies.maintenanceWindow} UTC` : ''}
            {catalog.policies.rolloutOneByOne ? ' · one service at a time' : ''}
          </span>
        </div>
        {!catalog.projects.length ? (
          <p className="muted small">No compose projects found.</p>
        ) : (
          <div className="action-list">
            {catalog.projects.map((p) => (
              <div key={p.project} className="action-row">
                <b>{p.project}</b>
                <span className="muted small">{p.images.join(', ')}</span>
                {p.environment && <span className="tag">{p.environment}</span>}
                <span className={`tag ${p.auto ? 'ok' : ''}`}>{p.auto ? 'auto-update' : 'manual'}</span>
                {p.patched && <span className="tag">patched</span>}
                {p.rolling && <span className="tag">one-by-one</span>}
                {p.deploy?.status && <span className={`small ${p.deploy.status === 'healthy' ? 'ok-text' : p.deploy.status === 'rolled-back' ? 'err-text' : 'muted'}`}>deploy: {p.deploy.status}</span>}
                <span className="muted small">
                  {p.services.map((s) => `${s.service || s.container}: ${s.ref || s.imageId.slice(7, 19)}`).join(' · ')}
                </span>
                {p.environment === 'staging' && p.deploy?.status === 'healthy' && catalog.projects
                  .filter((t) => t.environment && t.environment !== p.environment)
                  .map((t) => (
                    <button key={t.project} className="ghost small-btn" disabled={!!rolling || readOnly}
                      title={`Promote ${p.project} to ${t.project} using the normal update/health/rollback pipeline`}
                      onClick={() => promote(p.project, t.project)}>
                      {rolling === `${p.project}->${t.project}` ? 'Promoting…' : `Promote → ${t.project}`}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Recent actions</h2>
          <span className="muted small">
            last {actions.retention?.max ?? 200} / {actions.retention?.maxAgeDays ?? 90} days
          </span>
          <a className="ghost small-btn" href="/api/security/audit" target="_blank" rel="noreferrer">Export JSON</a>
          <a className="ghost small-btn" href="/api/security/audit.csv" download>Export CSV</a>
        </div>
        {!actions.items?.length ? (
          <p className="muted small">No actions recorded yet.</p>
        ) : (
          <div className="action-list">
            {actions.items.map((a) => {
              const deploy = (actions.deploys || []).find((d) => d.project === a.project);
              const canRollback = a.project && ['update', 'rebuild'].includes(a.kind) && a.status === 'done'
                && deploy?.status === 'healthy' && deploy.previous?.length > 0;
              return (
                <div key={a.id} className="action-row">
                  <span className="tag">{a.kind}</span>
                  <span className="small">
                    <b>{a.target}</b>{a.detail ? ` · ${a.detail}` : ''}
                  </span>
                  <span className={`small ${a.status === 'done' ? 'ok-text' : a.status === 'running' ? 'muted' : 'err-text'}`}>
                    {a.status}
                  </span>
                  <span className="muted small">
                    {ago(a.at)}{a.endedAt && a.endedAt > a.at ? ` · ${Math.max(1, Math.round((a.endedAt - a.at) / 1000))}s` : ''}
                  </span>
                  {a.error && <span className="err-text small" title={a.error}>{a.error}</span>}
                  {deploy?.changes?.length > 0 && ['update', 'rebuild'].includes(a.kind) && (
                    <span className="muted small">
                      {deploy.changes.map((c) => `${c.ref}: ${c.previousDigest ? String(c.previousDigest).slice(0, 12) : 'new'} → ${c.digest ? String(c.digest).slice(0, 12) : 'removed'}${c.scanDelta != null ? ` (findings ${c.scanBefore} → ${c.scanAfter})` : ''}`).join('; ')}
                    </span>
                  )}
                  {a.jobId && a.jobAvailable && (
                    <button className="link small" onClick={() => setRebuild({
                      project: a.project || a.target, jobId: a.jobId, title: `${a.kind}: ${a.target}`,
                    })}>
                      log
                    </button>
                  )}
                  {canRollback && (
                    <button className="ghost small-btn" disabled={!!rolling || readOnly}
                      title="Restore the image tags from before this deploy and recreate the project"
                      onClick={() => rollback(a.project)}>
                      {rolling === a.project ? 'Rolling back…' : 'Rollback'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Starter templates</h2>
          <span className="muted small">safe compose defaults · localhost bindings · healthchecks</span>
        </div>
        <div className="action-list">
          {templates.map((t) => (
            <details key={t.id} className="debug-box">
              <summary className="small"><b>{t.name}</b> — {t.description}</summary>
              <pre className="small">{t.compose}</pre>
              <CopyButton text={t.compose} label={`Copy ${t.name} compose`} />
            </details>
          ))}
        </div>
      </section>

      {GROUPS.map(([g, title, hint]) => {
        const items = by(g);
        if (!items.length) return null;
        return (
          <section key={g} className="panel">
            <div className="panel-head">
              <h2>{title}</h2>
              <span className="muted small">{items.length}</span>
            </div>
            {hint && <p className="muted small upd-hint">{hint}</p>}
            {items.map((i) => (
              <UpdateRow
                key={i.imageId}
                image={i}
                open={open === i.imageId}
                onToggle={() => setOpen(open === i.imageId ? null : i.imageId)}
                onOpenImage={onOpenImage}
                available={available}
                readOnly={readOnly}
                onCheck={() => check({ imageId: i.imageId })}
                onRebuild={(project, pull) => setRebuild({ project, pull })}
              />
            ))}
          </section>
        );
      })}

      {QUIET.some(([g]) => by(g).length > 0) && (
        <section className="panel">
          {QUIET.map(([g, title]) => {
            const items = by(g);
            if (!items.length) return null;
            return (
              <div key={g} className="quiet-group">
                <h3>{title} <span className="muted small">{items.length}</span></h3>
                <div className="chips">
                  {items.map((i) => <span key={i.imageId} className="chip" title={`used by ${i.containers.join(', ')}`}>{imageName(i)}</span>)}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {rebuild && (
        <RebuildModal project={rebuild.project} initialPull={rebuild.pull} existingJob={rebuild.jobId || null}
          title={rebuild.title || null} onClose={() => { setRebuild(null); load(); }} />
      )}
    </>
  );
}
