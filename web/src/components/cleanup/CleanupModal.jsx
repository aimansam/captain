import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtBytes } from '../../api.js';
import { danglingPick } from '../../cleanup.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { groupBy, plural, sum } from './CleanupBits.jsx';
import { CleanupRows } from './CleanupRows.jsx';
import { CleanupFoot, CleanupResult } from './CleanupSummary.jsx';

export default function CleanupModal({ onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [sel, setSel] = useState({
    containers: new Set(), unusedImages: new Set(), images: false, networks: new Set(), volumes: new Set(), buildCache: false,
  });
  const dialogRef = useRef(null);
  useFocusTrap(dialogRef);

  const load = useCallback(async () => {
    try {
      const d = await api.cleanupPreview();
      setData(d);
      setSel({
        containers: new Set(d.containers.filter((c) => c.preselect).map((c) => c.id)),
        unusedImages: new Set(),
        images: true,
        networks: new Set(d.networks),
        volumes: new Set(),
        buildCache: d.buildCache.size > 0,
      });
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (key, value) => setSel((s) => {
    const next = new Set(s[key]);
    next.has(value) ? next.delete(value) : next.add(value);
    return { ...s, [key]: next };
  });
  const setMany = (key, ids, on) => setSel((s) => {
    const next = new Set(s[key]);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    return { ...s, [key]: next };
  });

  const containerGroups = useMemo(() => (data ? groupBy(data.containers, (c) => c.project) : []), [data]);
  const volumeGroups = useMemo(() => (data
    ? groupBy(data.volumes, (v) => (v.anonymous ? '__anonymous' : v.project)) : []), [data]);

  const picked = useMemo(() => {
    if (!data) return null;
    const containers = data.containers.filter((c) => sel.containers.has(c.id));
    const images = data.unusedImages.filter((i) => sel.unusedImages.has(i.id));
    const volumes = data.volumes.filter((v) => sel.volumes.has(v.name));
    const dangling = danglingPick(data.images, sel.containers);
    // Ticked, and there is something it can remove.
    const prune = sel.images && dangling.count > 0;
    return {
      containers, images, volumes, dangling, prune,
      withData: containers.filter((c) => c.hasData),
      size: sum(containers) + sum(images) + sum(volumes)
        + (prune ? dangling.size : 0) + (sel.buildCache ? data.buildCache.size : 0),
      count: containers.length + images.length + volumes.length + sel.networks.size
        + (prune ? 1 : 0) + (sel.buildCache ? 1 : 0),
    };
  }, [data, sel]);

  const run = async () => {
    const lines = [];
    if (picked.containers.length) lines.push(`${plural(picked.containers.length, 'stopped container')} (${fmtBytes(sum(picked.containers))})`);
    if (picked.withData.length) lines.push(`  of which ${plural(picked.withData.length, 'holds', 'hold')} data that is NOT in a volume and will be lost: ${picked.withData.map((c) => c.name).join(', ')}`);
    if (picked.images.length) lines.push(`${plural(picked.images.length, 'unused image')} (${fmtBytes(sum(picked.images))})`);
    if (picked.prune) lines.push(`${plural(picked.dangling.count, 'dangling image')} (${fmtBytes(picked.dangling.size)})`);
    if (sel.networks.size) lines.push(plural(sel.networks.size, 'network'));
    if (sel.buildCache) lines.push('build cache');
    if (picked.volumes.length) lines.push(`${plural(picked.volumes.length, 'volume')} (${fmtBytes(sum(picked.volumes))}), PERMANENTLY deleting their data`);
    if (!window.confirm(`Remove:\n• ${lines.join('\n• ')}\n\nThis cannot be undone.`)) return;

    setBusy(true);
    try {
      setResult(await api.cleanup({
        containers: [...sel.containers],
        unusedImages: [...sel.unusedImages],
        images: picked.prune,
        networks: [...sel.networks],
        volumes: [...sel.volumes],
        buildCache: sel.buildCache,
      }));
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const nothing = data && !data.containers.length && !data.unusedImages.length && !data.images.count && !data.images.inUse?.length
    && !data.networks.length && !data.volumes.length && !data.buildCache.size;
  const anonymous = data ? data.volumes.filter((v) => v.anonymous).map((v) => v.name) : [];

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-label="Cleanup" ref={dialogRef}>
        <div className="modal-head">
          <h2>Clean up Docker</h2>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>

        <div className="modal-body">
          {error && <p className="banner" role="alert">{error}</p>}
          {result && <CleanupResult result={result} />}
          {!data && !error && (
            <p className="status-line muted"><span className="spinner" /> Scanning containers, images and volumes… this can take a few seconds.</p>
          )}
          {nothing && <p className="empty">Everything is clean.</p>}

          {data && (
            <CleanupRows
              data={data}
              sel={sel}
              dangling={picked.dangling}
              toggle={toggle}
              setMany={setMany}
              setSel={setSel}
              containerGroups={containerGroups}
              volumeGroups={volumeGroups}
              anonymous={anonymous}
            />
          )}
        </div>

        <CleanupFoot picked={picked} busy={busy} onRun={run} />
      </div>
    </div>
  );
}
