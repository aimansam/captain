import { fmtBytes } from '../../api.js';
import { href } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import Drawer from '../layout/Drawer.jsx';
import { AppliedNote, useApplyPatch } from '../security/AppliedNote.jsx';
import { Counts, Exposure, imageName } from '../security/ImageBits.jsx';
import { Packages, UpdateBadge, useImageDetail } from '../security/ImageFix.jsx';

/**
 * One image's patch: the packages a patch would upgrade, the Patch button and its options, the last
 * result, how to use the patched copy, and Revert. The same parts as the image page's Fix packages tab.
 */
export default function PatchDrawer({ image, readOnly, onClose, onLog, onScan, onChanged }) {
  const { scan } = useAccess();
  const { detail, error, patch, reload } = useImageDetail(
    image.imageId, `${image.status}|${image.scannedAt}|${image.patch?.result?.status}|${image.patchState?.patchedId}`,
  );
  const reloadAll = async () => { await reload(); onChanged(); };
  const { switching, switchMsg, applyPatch } = useApplyPatch(image, reloadAll, onLog);
  const doPatch = async (apply) => { await patch(apply); onChanged(); };

  return (
    <Drawer
      title={imageName(image)}
      subtitle={`${image.containers.join(', ')} · ${fmtBytes(image.size)}`}
      onClose={onClose}
      actions={<a className="btn-link ghost small-btn" href={href('security', 'vulns', image.imageId)}>Image page</a>}
    >
      <div className="img-result patch-sum">
        {image.status === 'done' && <Counts counts={image.counts} />}
        {image.status === 'done' && <span className="muted small">{image.fixable} fixable</span>}
        <Exposure e={image.exposure} />
        <UpdateBadge u={image.update} />
      </div>
      {error && <p className="banner">{error}</p>}
      {!detail && !error && <p className="muted">Loading…</p>}
      {detail && (
        <>
          <AppliedNote imageId={image.imageId} detail={detail} readOnly={readOnly} onLog={onLog}
            switching={switching} switchMsg={switchMsg} onRetry={() => applyPatch(detail.applied?.source || 'os')} />
          {image.status === 'done'
            ? (
              <Packages image={image} detail={detail} readOnly={readOnly} onPatch={doPatch} onLog={onLog}
                onScan={scan ? () => onScan(image.imageId) : null} onView={() => { window.location.hash = href('security', 'vulns', image.imageId); }} />
            )
            : <p className="muted">Scan this image first: the scan says which packages a patch would upgrade.</p>}
        </>
      )}
    </Drawer>
  );
}
