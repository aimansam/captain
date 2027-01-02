import { useEffect, useRef, useState } from 'react';
import { ago, fmtBytes } from '../../api.js';
import { busy } from '../../hooks/useSecurity.js';
import { CveTable } from './CveTable.jsx';
import { Counts, Exposure, imageName } from './ImageBits.jsx';
import { Packages, ScanChanges, UpdateBadge, UpdateSection, useImageDetail } from './ImageFix.jsx';
import { AppliedNote, useApplyPatch } from './AppliedNote.jsx';
import CopyButton from '../layout/CopyButton.jsx';
import { ScanChangeChips } from './Remedy.jsx';
import { href } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';

// One image on its own page: findings, packages to upgrade and updates, one at a time.
export function ImagePage({ image, available, readOnly, onBack, onScan, onCheck, onRebuild, onLog }) {
  const { scan } = useAccess();
  const [view, setView] = useState('findings');
  const { detail, error, compare, patch, reload } = useImageDetail(
    image.imageId, `${image.status}|${image.scannedAt}|${image.update?.status}|${image.update?.checkedAt}`,
  );
  const { switching, switchMsg, applyPatch } = useApplyPatch(image, reload, onLog);
  const autoApplied = useRef('');
  useEffect(() => {
    const a = detail?.applied;
    const ready = detail?.patchedReady;
    if (readOnly || !ready || ready.kind !== 'app' || a?.isBackup) return;
    if (a && ready.imageId === a.patchedId) return;
    const key = `${image.imageId}|${ready.imageId}`;
    if (autoApplied.current === key) return;
    autoApplied.current = key;
    applyPatch('app', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, image.imageId, readOnly]);
  const scanned = image.status === 'done';
  const debugIssues = detail && (detail.applied || detail.patch?.result?.applyError) && (
    detail.applied?.unrecreated?.length
    || detail.patch?.result?.applyError
    || detail.apply?.standalone?.length
    || detail.apply?.projects?.some((p) => p.self || !p.rebuildable)
  );
  const debugText = debugIssues ? [
    `image: ${image.imageId} (${imageName(image)})`,
    `tags: ${(image.tags || []).join(', ') || '(none)'}`,
    ...(detail.applied ? [
      `applied: source=${detail.applied.source} patched=${detail.applied.patchedId} tags=${detail.applied.tags.join(', ')}`,
      `unrecreated: ${(detail.applied.unrecreated || []).join(', ') || 'none'}`,
    ] : []),
    ...(detail.patch?.result ? [
      `patch: status=${detail.patch.result.status} output=${detail.patch.result.output} applyError=${detail.patch.result.applyError || 'none'}`,
    ] : []),
    ...(detail.apply?.projects || []).map((p) => `project ${p.project}: rebuildable=${p.rebuildable} containers=${(p.containers || []).join(', ')} dir=${p.dir || '-'} reason=${p.reason || '-'}`),
    ...(detail.apply?.standalone || []).map((c) => `standalone: ${c}`),
    'fix: mount missing compose directories read-only at the same path inside Captain, then Retry recreate; recreate standalone containers with the same options.',
  ].join('\n') : '';
  const pk = detail?.packages?.length || 0;
  const views = [
    ['findings', 'Findings', scanned ? image.total : null],
    ['packages', 'Fix packages', scanned ? pk : null],
    ['update', 'Update', null],
  ];

  return (
    <>
      <button className="link small back" onClick={onBack}>← All images</button>
      <section className="panel sec img-page">
        <div className="sec-head">
          <div className="sec-text">
            <h2 title={image.imageId}>
              {imageName(image)}
              {image.tags.length > 1 && <span className="tag" title={image.tags.slice(1).join(', ')}>+{image.tags.length - 1}</span>}
            </h2>
            <p>
              Used by {image.containers.join(', ')} · {fmtBytes(image.size)}
              {scanned && ` · scanned ${ago(image.scannedAt)}`}
              {detail?.os && ` · ${detail.os.family} ${detail.os.name}`}
              {detail?.os?.eosl && <span className="bad-text"> (end of life)</span>}
            </p>
          </div>
          <div className="sec-actions">
            {scan && <button className="btn" disabled={!available || busy(image)} onClick={onScan}>{scanned ? 'Rescan' : 'Scan'}</button>}
            <a className="btn btn-main" href={href('patch', image.imageId)}>Patch</a>
          </div>
        </div>
        <div className="img-result">
          {scanned && <Counts counts={image.counts} />}
          {scanned && <span className="muted small">{image.fixable} fixable</span>}
          {scanned && <ScanChangeChips changes={image.changes} />}
          <Exposure e={image.exposure} />
          <UpdateBadge u={image.update} />
        </div>
        <AppliedNote detail={detail} readOnly={readOnly} onLog={onLog} switching={switching} switchMsg={switchMsg}
          onRetry={() => applyPatch(detail.applied?.source || 'os')} imageId={image.imageId} />
        {debugText && (
          <details className="debug-box">
            <summary className="small">Debug details</summary>
            <pre className="small">{debugText}</pre>
            <CopyButton text={debugText} label="Copy debug info" />
          </details>
        )}

        <div className="img-tabs">
          {views.map(([k, label, n]) => (
            <button key={k} className={view === k ? 'active' : ''} aria-pressed={view === k} onClick={() => setView(k)}>
              {label}{n != null && <span className="tab-count">{n}</span>}
            </button>
          ))}
        </div>

        {error && <p className="banner">{error}</p>}
        {!detail && !error && <p className="muted">Loading…</p>}
        {detail && view !== 'update' && !scanned && (
          <p className="muted">
            {busy(image) ? 'Scanning…' : "This image hasn't been scanned yet. Scan it to see its findings and the packages that fix them."}
          </p>
        )}
        {detail && scanned && view === 'findings' && (
          <>
            <ScanChanges changes={detail.changes} />
            <CveTable detail={detail} />
          </>
        )}
        {detail && scanned && view === 'packages' && (
          <Packages
            image={image}
            detail={detail}
            readOnly={readOnly}
            onPatch={patch}
            onLog={onLog}
            onScan={scan ? onScan : null}
            onCheck={scan ? onCheck : null}
            onView={() => setView('update')}
          />
        )}
        {detail && view === 'update' && (
          <UpdateSection image={image} detail={detail} available={available} readOnly={readOnly}
            onCheck={onCheck} onCompare={compare} onRebuild={onRebuild} />
        )}
      </section>
    </>
  );
}
