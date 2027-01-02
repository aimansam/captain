import { useCallback, useEffect, useState } from 'react';
import { ago, api } from '../../api.js';
import { SEVERITY_LABEL } from './ConfigChecks.jsx';
import { Chevron } from '../layout/Icons.jsx';
import { ScanChanges } from './ImageFix.jsx';
import { ScanChangeChips } from './Remedy.jsx';
import { ImageName } from './ImageBits.jsx';
import Section from '../layout/Section.jsx';
import { href } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import { groupByDay } from '../../days.js';

function FindingList({ title, items, tone }) {
  if (!items.length) return null;
  return (
    <div className="review-col">
      <h3 className={tone}>{items.length} {title}</h3>
      <ul>
        {items.map((f) => (
          <li key={`${f.name}|${f.check}|${f.detail || ''}`}>
            <span className={`sev ${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span>
            <span className="min-w-0"><b>{f.name}</b><span className="muted">{f.title}{f.detail && ` · ${f.detail}`}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReviewPanel({ changes, onReviewed }) {
  const { scan } = useAccess();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const none = !changes.added.length && !changes.fixed.length;
  const review = async () => {
    setBusy(true);
    try { await api.securityReview(); await onReviewed(); setError(''); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <Section
      title="Since your last review"
      hint={<span title={new Date(changes.since).toLocaleString()}>Container settings that got worse or better. Last reviewed {ago(changes.since)}.</span>}
      actions={scan && <button className="btn" disabled={busy || none} onClick={review}>Mark as reviewed</button>}
    >
      {error && <p className="banner">{error}</p>}
      {none ? (
        <p className="muted small review-none">No findings have appeared or been fixed.</p>
      ) : (
        <div className="review-cols">
          <FindingList title="new" items={changes.added} tone="bad-text" />
          <FindingList title="fixed" items={changes.fixed} tone="ok-text" />
        </div>
      )}
    </Section>
  );
}

function ImageChange({ image, onOpenImage }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="change">
      <div className="change-row">
        <button className="btn btn-icon" aria-label={`Show what changed in ${image.tags[0] || 'this image'}`} aria-expanded={open} onClick={() => setOpen(!open)}><Chevron open={open} /></button>
        <ImageName image={image} onOpen={() => onOpenImage(image.imageId)} />
        <ScanChangeChips changes={image.changes} />
        <span className="muted small">
          {image.changes.sameImage ? 'same image, rescanned' : 'new image'} · {ago(image.scannedAt)}
        </span>
      </div>
      {open && <div className="change-detail"><ScanChanges changes={image.changes} /></div>}
    </div>
  );
}

export default function Changes({ onOpenImage }) {
  const [checks, setChecks] = useState(null);
  const [images, setImages] = useState(null);
  const [error, setError] = useState('');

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

  useEffect(() => { load(); }, [load]);

  if (error && !checks && !images) return <p className="banner">{error}</p>;
  if (!checks || !images) return <p className="muted">Loading…</p>;

  const changed = images.filter((i) => i.changes && (i.changes.fixed.total || i.changes.added.total));
  const sum = changed.reduce((t, i) => ({ fixed: t.fixed + i.changes.fixed.total, added: t.added + i.changes.added.total }), { fixed: 0, added: 0 });

  return (
    <>
      {error && <p className="banner">{error}</p>}
      {checks.changes && <ReviewPanel changes={checks.changes} onReviewed={load} />}

      <Section
        title="Image scans"
        hint={changed.length > 0 && <><b className="ok-text">{sum.fixed} fixed</b> and <b className="bad-text">{sum.added} new</b> since each image's previous scan.</>}
      >
        {changed.length === 0 ? (
          <p className="muted small review-none">
            No image has changed since its previous scan. After an update or a rescan, what was fixed and what is new shows here.
          </p>
        ) : groupByDay(changed, (i) => i.scannedAt).map((g) => (
          <div key={g.key} className="day-group">
            <h3 className="day-head">{g.label}</h3>
            {g.items.map((i) => <ImageChange key={i.imageId} image={i} onOpenImage={onOpenImage} />)}
          </div>
        ))}
      </Section>

      <p className="muted small">Updates, rebuilds, patches and rollbacks are listed under <a href={href('system', 'activity')}>System → Activity</a>.</p>
    </>
  );
}
