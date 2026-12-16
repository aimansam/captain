import { fmtBytes } from '../../api.js';
import { plural } from './CleanupBits.jsx';

/** Result banner after a cleanup run. */
export function CleanupResult({ result }) {
  return (
    <div className="banner ok-banner">
      Freed about <b>{fmtBytes(result.reclaimed)}</b>:{' '}
      {[
        result.removed.containers && `${plural(result.removed.containers, 'container')} (${fmtBytes(result.freed.containers)})`,
        (result.removed.unusedImages || result.removed.images)
          && `${plural(result.removed.unusedImages + result.removed.images, 'image')} (${fmtBytes(result.freed.images)})`,
        result.removed.volumes && `${plural(result.removed.volumes, 'volume')} (${fmtBytes(result.freed.volumes)})`,
        result.removed.networks && plural(result.removed.networks, 'network'),
        result.removed.buildCache && `build cache (${fmtBytes(result.freed.buildCache)})`,
      ].filter(Boolean).join(', ') || 'nothing removed'}.
      {result.failed.length > 0 && (
        <ul className="cl-failed">{result.failed.map((f) => <li key={f}>{f}</li>)}</ul>
      )}
    </div>
  );
}

/** Modal footer: selection summary and the Clean up button. */
export function CleanupFoot({ picked, busy, onRun }) {
  return (
    <div className="modal-foot">
      <span className="muted">
        {picked?.count ? `${picked.count} selected · about ${fmtBytes(picked.size)}` : 'Nothing selected'}
        {picked?.withData.length > 0 && <span className="cl-danger"> · {plural(picked.withData.length, 'container')} with data selected</span>}
      </span>
      <button className="danger-btn" disabled={busy || !picked?.count} onClick={onRun}>
        {busy ? 'Cleaning…' : 'Clean up'}
      </button>
    </div>
  );
}
