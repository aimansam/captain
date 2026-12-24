import { useState } from 'react';
import { api } from '../../api.js';
import { imageName } from './ImageBits.jsx';
import { RevertButton } from './PatchBox.jsx';

/** Retag an image's tags onto its patched copy and recreate the containers, with a status line. */
export function useApplyPatch(image, reload, onLog) {
  const [switching, setSwitching] = useState(false);
  const [switchMsg, setSwitchMsg] = useState('');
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
  return { switching, switchMsg, applyPatch };
}

/** What a patched copy replaced, whether it is stale, and Retry recreate / Revert. */
export function AppliedNote({ imageId, detail, readOnly, onLog, onRetry, switching, switchMsg }) {
  const a = detail?.applied;
  if (!a) return switchMsg ? <p className="banner inline-banner" role="status">{switchMsg}</p> : null;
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
    <div className="muted small applied-note">
      {a.isBackup ? '' : `This image is a patched copy applied to ${a.tags.join(', ')}; `}{note}{policyNote}
      {!readOnly && !a.isBackup && still.length > 0 && (
        <button className="link small" disabled={switching} onClick={onRetry}>
          {switching ? 'Recreating…' : 'Retry recreate'}
        </button>
      )}
      {switchMsg && <span className="banner inline-banner" role="status">{switchMsg}</span>}
      {!readOnly && !a.isBackup && <RevertButton imageId={imageId} onLog={onLog} />}
    </div>
  );
}
