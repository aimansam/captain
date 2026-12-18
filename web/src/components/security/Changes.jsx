import { useCallback, useEffect, useState } from 'react';
import { ago, api } from '../../api.js';
import { SEVERITY_LABEL } from './ConfigChecks.jsx';
import { Chevron } from '../layout/Icons.jsx';
import { ScanChanges } from './ImageFix.jsx';
import { ScanChangeChips } from './Remedy.jsx';
import { imageName } from './Vulnerabilities.jsx';
import { RecentActions } from '../deploy/UpdateHistory.jsx';
import RebuildModal from '../containers/RebuildModal.jsx';

function FindingList({ title, items, tone }) {
  if (!items.length) return null;
  return (
    <div className="review-col">
      <h3 className={tone}>{items.length} {title}</h3>
      <ul>
        {items.map((f) => (
          <li key={`${f.name}|${f.check}`}>
            <span className={`sev ${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span> <b>{f.name}</b> <span className="muted">{f.title}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReviewPanel({ changes, onReviewed }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const none = !changes.added.length && !changes.fixed.length;
  const review = async () => {
    setBusy(true);
    try { await api.securityReview(); await onReviewed(); setError(''); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <section className="panel review">
      <div className="panel-head">
        <h2>Since your last review</h2>
        <span className="muted small" title={new Date(changes.since).toLocaleString()}>{ago(changes.since)}</span>
        <button className="ghost" disabled={busy || none} onClick={review}>Mark as reviewed</button>
      </div>
      {error && <p className="banner">{error}</p>}
      {none ? (
        <p className="muted small review-none">No findings have appeared or been fixed.</p>
      ) : (
        <div className="review-cols">
          <FindingList title="new" items={changes.added} tone="bad-text" />
          <FindingList title="fixed" items={changes.fixed} tone="ok-text" />
        </div>
      )}
    </section>
  );
}

function ImageChange({ image, onOpenImage }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="img">
      <div className="img-row change-row">
        <button className="ghost icon" aria-label="Show which" onClick={() => setOpen(!open)}><Chevron open={open} /></button>
        <div className="img-name">
          <button className="link img-link" onClick={() => onOpenImage(image.imageId)} title="Open its findings">{imageName(image)}</button>
          <div className="sub">used by {image.containers.slice(0, 3).join(', ')}{image.containers.length > 3 && ` +${image.containers.length - 3}`}</div>
        </div>
        <div className="img-result">
          <ScanChangeChips changes={image.changes} />
          <span className="muted small">
            {image.changes.sameImage ? 'same image, rescanned' : 'new image'} · {ago(image.scannedAt)}
          </span>
        </div>
      </div>
      {open && <div className="change-detail"><ScanChanges changes={image.changes} /></div>}
    </div>
  );
}

export default function Changes({ onOpenImage, readOnly }) {
  const [checks, setChecks] = useState(null);
  const [images, setImages] = useState(null);
  const [error, setError] = useState('');
  const [actions, setActions] = useState(null);
  const [actionsLoading, setActionsLoading] = useState(true);
  const [actionsError, setActionsError] = useState('');
  const [rolling, setRolling] = useState('');
  const [rebuild, setRebuild] = useState(null);

  const load = useCallback(async () => {
    try {
      const [c, i] = await Promise.all([api.securityChecks(), api.securityImages()]);
      setChecks(c);
      setImages(i);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  const loadActions = useCallback(async () => {
    setActionsLoading(true);
    try {
      setActions(await api.securityActions());
      setActionsError('');
    } catch (e) {
      setActionsError(e.message);
    } finally {
      setActionsLoading(false);
    }
  }, []);

  useEffect(() => { load(); loadActions(); }, [load, loadActions]);

  const actionsBusy = (actions?.items || []).some((a) => a.status === 'running' || a.status === 'queued');
  useEffect(() => {
    if (!actionsBusy) return undefined;
    const t = setInterval(loadActions, 3000);
    return () => clearInterval(t);
  }, [actionsBusy, loadActions]);

  const rollback = async (project) => {
    setRolling(project);
    setError('');
    try {
      const r = await api.rollbackProject(project);
      if (r.jobId) setRebuild({ project, jobId: r.jobId, title: `Rollback ${project}` });
      await Promise.all([load(), loadActions()]);
    } catch (e) { setError(e.message); }
    setRolling('');
  };

  if (error && !checks && !images) return <p className="banner">{error}</p>;
  if (!checks || !images) return <p className="muted">Loading…</p>;

  const changed = images.filter((i) => i.changes && (i.changes.fixed.total || i.changes.added.total));
  const sum = changed.reduce((t, i) => ({ fixed: t.fixed + i.changes.fixed.total, added: t.added + i.changes.added.total }), { fixed: 0, added: 0 });

  return (
    <>
      {error && <p className="banner">{error}</p>}
      {checks.changes && <ReviewPanel changes={checks.changes} onReviewed={load} />}

      <RecentActions actions={actions} loading={actionsLoading} error={actionsError} onRetry={loadActions}
        rolling={rolling} readOnly={readOnly} onRollback={rollback} onLog={setRebuild} />

      <section className="panel">
        <div className="panel-head">
          <h2>Image scans</h2>
          {changed.length > 0 && (
            <span className="small">
              <b className="ok-text">{sum.fixed} fixed</b>, <b className="bad-text">{sum.added} new</b>
              <span className="muted"> since each image's previous scan</span>
            </span>
          )}
        </div>
        {changed.length === 0 ? (
          <p className="muted small review-none">
            No image has changed since its previous scan. After an update or a rescan, what was fixed and what is new shows here.
          </p>
        ) : changed.map((i) => <ImageChange key={i.imageId} image={i} onOpenImage={onOpenImage} />)}
      </section>

      {rebuild && (
        <RebuildModal project={rebuild.project} existingJob={rebuild.jobId || null}
          title={rebuild.title || null} onClose={() => { setRebuild(null); Promise.all([load(), loadActions()]); }} />
      )}
    </>
  );
}
