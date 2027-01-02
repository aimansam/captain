import { useEffect, useRef, useState } from 'react';
import { ago, api } from '../../api.js';
import { useSecurity } from '../../hooks/useSecurity.js';
import { ImagePage } from './ImagePage.jsx';
import { ImageRow } from './ImageRow.jsx';
import { Counts, Exposure, imageName } from './ImageBits.jsx';
import RebuildModal from '../containers/RebuildModal.jsx';
import { SeverityTally } from './SeverityTally.jsx';
import { href } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';

// Re-exported for Changes.jsx and Updates.jsx.
export { Counts, Exposure, imageName };

const SORTS = {
  priority: ['Fix first', (a, b) => (b.priority || 0) - (a.priority || 0) || (b.total || 0) - (a.total || 0)],
  findings: ['Most findings', (a, b) => (b.total || 0) - (a.total || 0)],
  name: ['Name', (a, b) => (a.tags[0] || '').localeCompare(b.tags[0] || '')],
};

export default function Vulnerabilities({ demo, readOnly, openId, onOpen }) {
  const { images, status, error, setError, load, mergeProgress, scanning, checking, patching } = useSecurity();
  const { scan: mayScan } = useAccess();
  const [notice, setNotice] = useState('');
  const [rebuild, setRebuild] = useState(null); // { project, pull, jobId, title }
  const [sort, setSort] = useState('priority');

  const wasBusy = useRef(false);
  useEffect(() => {
    if (!scanning && !checking && !patching) {
      // Load the full data once a scan, update check or patch finishes (priority, counts, sort).
      if (wasBusy.current) { wasBusy.current = false; setNotice(''); load(); }
      return undefined;
    }
    wasBusy.current = true;
    const t = setInterval(mergeProgress, 1500);
    return () => clearInterval(t);
  }, [scanning, checking, patching, mergeProgress, load, setNotice]);

  const act = (call) => async (body) => {
    setNotice('');
    try {
      const r = await call(body);
      await load();
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    }
  };
  const scan = act(api.securityScan);
  const checkUpdates = act(api.securityUpdates);

  if (!images && !error) return <p className="muted">Loading…</p>;

  const available = status?.available !== false;
  const page = openId && images?.find((i) => i.imageId === openId);
  const rebuildModal = rebuild && (
    <RebuildModal project={rebuild.project} initialPull={rebuild.pull} existingJob={rebuild.jobId || null} title={rebuild.title}
      onClose={() => { setRebuild(null); load(); }} />
  );

  if (page) {
    return (
      <>
        {error && <p className="banner">{error}</p>}
        <ImagePage
          image={page}
          available={available}
          readOnly={readOnly}
          onBack={() => onOpen(null)}
          onScan={() => scan({ imageId: page.imageId })}
          onCheck={() => checkUpdates({ imageId: page.imageId })}
          onRebuild={(project, pull) => setRebuild({ project, pull })}
          onLog={(jobId, title) => setRebuild({ jobId, title })}
        />
        {rebuildModal}
      </>
    );
  }

  return (
    <>
      {demo && <p className="demo-hint wide">Demo data. These are illustrative results, not real findings.</p>}
      {error && <p className="banner">{error}</p>}
      {!available && (
        <p className="banner">The vulnerability scanner (trivy) isn't available in this image, so scanning is disabled.</p>
      )}

      <SeverityTally images={images} />

      <section className="panel">
        <div className="panel-head">
          <h2>Images in use</h2>
          <span className="muted small">
            {status?.version && `Trivy ${status.version}`}
            {status?.dbUpdatedAt && ` · database ${ago(Date.parse(status.dbUpdatedAt))}`}
          </span>
          <label className="inline small sort-by">
            Sort{' '}
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              {Object.entries(SORTS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <a className="btn" href={href('patch')}>Patch images</a>
          {mayScan && (
            <button className="btn btn-main" disabled={!available || scanning} onClick={async () => {
              const r = await scan({ all: true });
              if (r) setNotice(r.queued ? `Queued ${r.queued} ${r.queued === 1 ? 'image' : 'images'} to scan.` : 'Every image in use was scanned in the last day. Rescan on an image scans it anyway.');
            }}>
              {scanning ? 'Scanning…' : 'Scan all'}
            </button>
          )}
        </div>
        {sort === 'priority' && (
          <p className="muted small sort-note">Fixable critical and high findings first, weighted by how reachable each image's containers are.</p>
        )}
        {notice && <p className="muted small" role="status">{notice}</p>}

        <div className="irow irow-head" aria-hidden="true">
          <span>Image</span><span>Findings</span><span>Fixable</span><span>Best fix</span><span>Scanned</span><span />
        </div>
        {[...(images || [])].sort(SORTS[sort][1]).map((i) => (
          <ImageRow
            key={i.imageId}
            image={i}
            available={available}
            onOpen={onOpen}
            onScan={(id) => scan({ imageId: id })}
          />
        ))}
      </section>
      {rebuildModal}
    </>
  );
}
