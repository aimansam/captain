import { ago, fmtBytes } from '../../api.js';
import { busy, patchBusy } from '../../hooks/useSecurity.js';
import { Chevron } from '../layout/Icons.jsx';
import { Counts, Exposure, imageName } from './ImageBits.jsx';

/** One row in the in-use images list. */
export function ImageRow({ image: i, available, onOpen, onScan }) {
  return (
    <div className="img">
      <div className="img-row">
        <button className="ghost icon" aria-label="Open image" onClick={() => onOpen(i.imageId)}>
          <Chevron open={false} />
        </button>
        <div className="img-name">
          <button className="link img-link" title={i.imageId} onClick={() => onOpen(i.imageId)}>{imageName(i)}</button>
          {i.tags.length > 1 && <span className="tag">+{i.tags.length - 1}</span>}
          {i.backup && (
            <span className="tag" title="Original image kept for Revert; these running containers still use it until recreated">
              original backup · still running
            </span>
          )}
          {i.pendingRecreate?.length > 0 && (
            <span className="tag" title={`Old image layers still running in: ${i.pendingRecreate.join(', ')}`}>
              recreate pending
            </span>
          )}
          {i.patchState && (i.patchState.upstreamNewer || i.patchState.expired) && (
            <span className="tag" title="Applied patch is stale; update/re-patch or revert">
              {i.patchState.expired ? `patch older than ${i.patchState.maxAgeDays}d` : 'patch stale'}
            </span>
          )}
          <div className="sub">
            used by {i.containers.slice(0, 3).join(', ')}{i.containers.length > 3 && ` +${i.containers.length - 3}`} · {fmtBytes(i.size)}
          </div>
          <Exposure e={i.exposure} />
        </div>
        <div className="img-result">
          {i.status === 'done' && (
            <>
              <Counts counts={i.counts} />
              <span className="muted small">{i.fixable} fixable · {ago(i.scannedAt)}</span>
            </>
          )}
          {i.status === 'never' && <span className="muted">Not scanned</span>}
          {i.status === 'queued' && <span className="muted">Queued…</span>}
          {i.status === 'scanning' && (
            <span className="status-line"><span className="spinner" />
              {i.phase === 'updating-db' ? 'Updating vulnerability database…' : 'Scanning…'}
            </span>
          )}
          {i.status === 'error' && <span className="err-text" title={i.error}>Scan failed: {i.error}</span>}
          {i.patch?.result?.status === 'queued' && <span className="muted small">patch queued</span>}
          {i.patch?.result?.status === 'running' && (
            <span className="status-line small"><span className="spinner" />Patching…</span>
          )}
          {i.patch?.result?.status === 'done' && patchBusy(i) && (
            <span className="status-line small">
              <span className="spinner" />{i.patch.result.appPatch?.status === 'running' ? 'Building app patch…' : 'Switching…'}
            </span>
          )}
          {i.patch?.result?.status === 'done' && !patchBusy(i) && i.patch.result.applyError && (
            <span className="err-text small" title={i.patch.result.applyError}>Switch failed</span>
          )}
          {i.patch?.result?.status === 'done' && !patchBusy(i) && i.patch.result.appPatchError && (
            <span className="err-text small" title={i.patch.result.appPatchError}>app patch failed</span>
          )}
          {i.patch?.result?.status === 'done' && !patchBusy(i) && !i.patch.result.applyError && (
            <span className="muted small" title={i.patch.result.output}>
              {i.patch.result.applyDone
                ? ((i.patch.result.applyManual?.length || i.patch.result.applyStandalone?.length)
                  ? 'patched · recreate manually'
                  : 'patched and switched')
                : 'patched'}
            </span>
          )}
        </div>
        <button className="ghost" disabled={!available || busy(i)} onClick={() => onScan(i.imageId)}>
          {i.status === 'done' ? 'Rescan' : 'Scan'}
        </button>
      </div>
    </div>
  );
}
