import { ago, fmtBytes } from '../../api.js';
import { busy } from '../../hooks/useSecurity.js';
import { bestFix, patchBusy, patchStage } from '../../patching.js';
import { href } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import { Counts, Exposure, imageName } from './ImageBits.jsx';

const TONE = { patch: 'on', update: 'on', stale: 'warn', patched: 'ok', none: 'ok' };

/** What to do about the image, in one chip that leads there. */
function BestFix({ i }) {
  if (patchBusy(i)) return <span className="status-line small"><span className="spinner" />{patchStage(i)}…</span>;
  const f = bestFix(i);
  const chip = <span className={`fix-chip ${TONE[f.key] || ''}`}>{f.label}</span>;
  return f.to ? <a className="fix-link" href={href(...f.to)}>{chip}</a> : chip;
}

/** One row in the Images in use table. */
export function ImageRow({ image: i, available, onOpen, onScan }) {
  const { scan } = useAccess();
  const open = (e) => { if (!e.target.closest('a, button')) onOpen(i.imageId); };
  return (
    <div className="irow" onClick={open}>
      <div className="cell img-name">
        <div className="title">
          <button className="link img-link name-btn" title={i.imageId} onClick={() => onOpen(i.imageId)}>{imageName(i)}</button>
          {i.tags.length > 1 && <span className="tag" title={i.tags.slice(1).join(', ')}>+{i.tags.length - 1}</span>}
          <Exposure e={i.exposure} />
        </div>
        <div className="sub">
          {i.containers.slice(0, 3).join(', ')}{i.containers.length > 3 && ` +${i.containers.length - 3}`} · {fmtBytes(i.size)}
        </div>
      </div>
      <div className="cell" data-label="Findings">
        {i.status === 'done' && <Counts counts={i.counts} />}
        {i.status === 'never' && <span className="muted small">Not scanned</span>}
        {i.status === 'queued' && <span className="muted small">Queued…</span>}
        {i.status === 'scanning' && (
          <span className="status-line small"><span className="spinner" />
            {i.phase === 'updating-db' ? 'Updating database…' : 'Scanning…'}
          </span>
        )}
        {i.status === 'error' && <span className="err-text" title={i.error}>Scan failed</span>}
      </div>
      <div className="cell num" data-label="Fixable">{i.status === 'done' ? i.fixable : '—'}</div>
      <div className="cell" data-label="Best fix"><BestFix i={i} /></div>
      <div className="cell muted small" data-label="Scanned">{i.status === 'done' ? ago(i.scannedAt) : '—'}</div>
      <div className="cell actions">
        {scan && (
          <button className="ghost small-btn" disabled={!available || busy(i)} onClick={() => onScan(i.imageId)}>
            {i.status === 'done' ? 'Rescan' : 'Scan'}
          </button>
        )}
      </div>
    </div>
  );
}
