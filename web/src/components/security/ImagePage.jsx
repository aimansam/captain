import { useEffect, useRef, useState } from 'react';
import { ago, api, fmtBytes } from '../../api.js';
import { busy } from '../../hooks/useSecurity.js';
import { CveTable } from './CveTable.jsx';
import { Counts, Exposure, imageName } from './ImageBits.jsx';
import { Packages, RevertButton, ScanChanges, UpdateBadge, UpdateSection, useImageDetail } from './ImageFix.jsx';
import { CopyButton, ScanChangeChips } from './Remedy.jsx';

// One image on its own page: findings, packages to upgrade and updates, one at a time.
export function ImagePage({ image, available, readOnly, onBack, onScan, onCheck, onRebuild, onLog }) {
  const [view, setView] = useState('findings');
  const [switching, setSwitching] = useState(false);
  const [switchMsg, setSwitchMsg] = useState('');
  const { detail, error, compare, patch, reload } = useImageDetail(
    image.imageId, `${image.status}|${image.scannedAt}|${image.update?.status}|${image.update?.checkedAt}`,
  );
  const autoApplied = useRef('');
  const applyPatch = async (source, auto = false) => {
    setSwitching(true);
    setSwitchMsg(auto ? 'Patched copy detected — switching automatically…' : '');
    try {
      const r = await api.securityApply(image.imageId, source);
      const reasons = new Map((r.blocked || []).map((b) => [b.project, b.reason]));
      const manual = [
        ...(r.manual || []).map((p) => (reasons.has(p) ? `${p}: ${reasons.get(p)}` : p)),
        ...(r.standalone || []).map((c) => `${c} (standalone container)`),
      ];
      setSwitchMsg(manual.length ? `${auto ? 'Patched copy applied; ' : 'Retagged; '}recreate manually: ${manual.join('; ')}` : `${auto ? 'Patched copy applied; ' : 'Retagged; '}recreating containers…`);
      await reload();
      if (!auto && r.jobId) onLog(r.jobId, `Switch to ${imageName(image)}`);
    } catch (e) {
      setSwitchMsg(e.message);
    }
    setSwitching(false);
  };
  const retryRecreate = () => applyPatch(detail.applied?.source || 'os');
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
      <button className="link back" onClick={onBack}>← All images</button>
      <section className="panel">
        <div className="panel-head">
          <h2 className="img-title" title={image.imageId}>{imageName(image)}</h2>
          {image.tags.length > 1 && <span className="tag" title={image.tags.slice(1).join(', ')}>+{image.tags.length - 1}</span>}
          <Exposure e={image.exposure} />
          <UpdateBadge u={image.update} />
          <button className="ghost" disabled={!available || busy(image)} onClick={onScan}>{scanned ? 'Rescan' : 'Scan'}</button>
        </div>
        <p className="muted small img-meta">
          Used by {image.containers.join(', ')} · {fmtBytes(image.size)}
          {scanned && ` · scanned ${ago(image.scannedAt)}`}
          {detail?.os && ` · ${detail.os.family} ${detail.os.name}`}
          {detail?.os?.eosl && <span className="bad-text"> (end of life)</span>}
        </p>
        {detail?.applied && (() => {
          const a = detail.applied;
          const orig = a.original;
          const still = a.unrecreated || [];
          const n = orig?.total != null ? `${orig.total} ${orig.total === 1 ? 'finding' : 'findings'}` : null;
          let note;
          if (a.isBackup) {
            note = `this is the original image kept for revert${still.length ? `; it is still used by ${still.join(', ')} (recreate to use the patched copy).` : '.'}`;
          } else if (still.length) {
            note = `the original backup${n ? ` has ${n}` : ''} (not counted); the old layers are still running in ${still.join(', ')} — recreate them to finish switching.`;
          } else if (n) {
            note = `the original backup has ${n} (not counted) and is kept so it can be reverted.`;
          } else if (['queued', 'scanning'].includes(orig?.status)) {
            note = 'counting findings on the original backup (not counted) for the revert note.';
          } else {
            note = 'the original backup is kept for revert and not counted.';
          }
          const policyNote = !a.isBackup && a.upstreamNewer
            ? ' A newer upstream image is available: update/re-patch or revert.'
            : !a.isBackup && a.expired
              ? ` This patch is older than ${a.maxAgeDays} days: re-patch or revert.`
              : '';
          return (
            <div className="muted small">
              {a.isBackup ? '' : `This image is a patched copy applied to ${a.tags.join(', ')}; `}{note}{policyNote}
              {!readOnly && !a.isBackup && still.length > 0 && (
                <button className="link small" disabled={switching} onClick={retryRecreate}>
                  {switching ? 'Recreating…' : 'Retry recreate'}
                </button>
              )}
              {switchMsg && <span className="banner inline-banner" role="status">{switchMsg}</span>}
              {!readOnly && !a.isBackup && <RevertButton imageId={image.imageId} onLog={onLog} />}
            </div>
          );
        })()}
        {debugText && (
          <details className="debug-box">
            <summary className="small">Debug details</summary>
            <pre className="small">{debugText}</pre>
            <CopyButton text={debugText} label="Copy debug info" />
          </details>
        )}
        {scanned && (
          <div className="img-result">
            <Counts counts={image.counts} />
            <span className="muted small">{image.fixable} fixable</span>
            <ScanChangeChips changes={image.changes} />
          </div>
        )}

        <div className="seg plain sub-tabs img-tabs">
          {views.map(([k, label, n]) => (
            <button key={k} className={view === k ? 'active' : ''} onClick={() => setView(k)}>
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
            onScan={onScan}
            onCheck={onCheck}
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
