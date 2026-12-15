import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ago, api, fmtBytes } from '../api.js';
import { Chevron } from './Icons.jsx';
import { Packages, RevertButton, ScanChanges, UpdateBadge, UpdateSection, useImageDetail } from './ImageFix.jsx';
import RebuildModal from './RebuildModal.jsx';
import { ScanChangeChips } from './Remedy.jsx';

const SEV = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const SHORT = { critical: 'C', high: 'H', medium: 'M', low: 'L' };
const busy = (i) => i.status === 'scanning' || i.status === 'queued';

export function Counts({ counts }) {
  if (!counts) return <span className="muted">–</span>;
  return (
    <span className="counts">
      {Object.keys(SHORT).map((k) => (
        <span key={k} className={`cve-chip ${k} ${counts[k] ? '' : 'zero'}`} title={`${counts[k]} ${k}`}>
          {SHORT[k]} {counts[k]}
        </span>
      ))}
    </span>
  );
}

const KIND = { os: ['System', 'A system package (apk, apt or rpm): an update, a patch or a rebuilt base image fixes it'], app: ['App', 'An app library: only whoever builds the app can update it'] };

function CveTable({ detail }) {
  const [fixable, setFixable] = useState(false);
  const [min, setMin] = useState('LOW');
  const [kind, setKind] = useState('');

  const rows = useMemo(() => {
    const limit = SEV.indexOf(min);
    return detail.vulns.filter((v) => SEV.indexOf(v.severity) <= limit && (!fixable || v.fixed) && (!kind || (v.kind || 'os') === kind));
  }, [detail, fixable, min, kind]);
  const app = detail.vulns.some((v) => v.kind === 'app');

  return (
    <>
      <div className="cve-filters">
        <label className="opt inline">
          <input type="checkbox" checked={fixable} onChange={() => setFixable(!fixable)} /> Fixable only
        </label>
        <label className="inline">
          Minimum severity{' '}
          <select value={min} onChange={(e) => setMin(e.target.value)}>
            {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
          </select>
        </label>
        {app && (
          <label className="inline">
            Kind{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">all</option>
              <option value="os">system packages</option>
              <option value="app">app libraries</option>
            </select>
          </label>
        )}
        <span className="muted small">
          {rows.length} shown{detail.total > detail.vulns.length && ` (the ${detail.vulns.length} most severe of ${detail.total} are stored)`}
        </span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th>CVE</th><th>Severity</th><th>Package</th><th>Kind</th><th>Installed</th><th>Fixed in</th><th>Summary</th></tr></thead>
          <tbody>
            {rows.slice(0, 200).map((v) => (
              <tr key={`${v.id}-${v.pkg}-${v.installed}`}>
                <td><a href={`https://avd.aquasec.com/nvd/${v.id.toLowerCase()}`} target="_blank" rel="noreferrer noopener">{v.id}</a></td>
                <td><span className={`sev ${v.severity === 'CRITICAL' ? 'high' : v.severity.toLowerCase()}`}>{v.severity.toLowerCase()}</span></td>
                <td title={v.target || undefined}>{v.pkg}</td>
                <td><span className={`kind ${v.kind || 'os'}`} title={`${KIND[v.kind || 'os'][1]}${v.type ? ` (${v.type})` : ''}`}>{KIND[v.kind || 'os'][0]}</span></td>
                <td className="num">{v.installed}</td>
                <td className="num">{v.fixed || <span className="muted">no fix yet</span>}</td>
                <td className="muted">{v.title}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 200 && <p className="muted small">Showing the first 200 rows. Narrow the filters to see others.</p>}
    </>
  );
}

const EXPO = {
  public: ['network', 'Published on your network: other machines can reach it'],
  host: ['host network', 'Uses the host network: any port it opens is reachable'],
  local: ['this host only', 'Published only on 127.0.0.1: reachable from the Docker host, not the network'],
};

/** How reachable an image's containers are, as a small chip. Internal-only shows nothing. */
export function Exposure({ e }) {
  if (!e || e.level === 'internal') return null;
  const [label, title] = EXPO[e.level];
  return (
    <span className={`expo ${e.level}`} title={`${title}${e.ports.length ? ` (ports ${e.ports.join(', ')})` : ''}`}>
      {label}{e.level === 'public' && e.ports.length > 0 && ` :${e.ports.slice(0, 2).join(', :')}${e.ports.length > 2 ? '…' : ''}`}
    </span>
  );
}

const SORTS = {
  priority: ['Fix first', (a, b) => (b.priority || 0) - (a.priority || 0) || (b.total || 0) - (a.total || 0)],
  findings: ['Most findings', (a, b) => (b.total || 0) - (a.total || 0)],
  name: ['Name', (a, b) => (a.tags[0] || '').localeCompare(b.tags[0] || '')],
};

export const imageName = (i) => i.tags[0] || `${i.imageId.slice(7, 19)} (untagged)`;

// One image on its own page: findings, packages to upgrade and updates, one at a time.
function ImagePage({ image, available, readOnly, onBack, onScan, onCheck, onRebuild, onLog }) {
  const [view, setView] = useState('findings');
  const { detail, error, compare, patch } = useImageDetail(
    image.imageId, `${image.status}|${image.scannedAt}|${image.update?.status}|${image.update?.checkedAt}`,
  );
  const scanned = image.status === 'done';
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
        {detail?.applied && !readOnly && (
          <div className="muted small">
            This image is a patched copy applied to {detail.applied.tags.join(', ')}; the original is kept so it can be reverted.
            <RevertButton imageId={image.imageId} onLog={onLog} />
          </div>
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
            {busy(image) ? 'Scanning…' : 'This image hasn\'t been scanned yet. Scan it to see its findings and the packages that fix them.'}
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

export default function Vulnerabilities({ demo, readOnly, openId, onOpen }) {
  const [images, setImages] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [rebuild, setRebuild] = useState(null); // { project, pull }
  const [sort, setSort] = useState('priority');

  const load = useCallback(async () => {
    try {
      const [i, s] = await Promise.all([api.securityImages(), api.securityStatus()]);
      setImages(i);
      setStatus(s);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // While scanning or checking updates, merge the light progress poll instead of re-listing Docker.
  const mergeProgress = useCallback(async () => {
    try {
      const p = await api.securityProgress();
      setImages((prev) => prev && prev.map((i) => {
        const x = p.images[i.imageId];
        return x ? { ...i, ...x, update: x.update ?? i.update } : i;
      }));
    } catch { /* keep the last view */ }
  }, []);

  const scanning = images?.some(busy);
  const checking = images?.some((i) => i.update?.status === 'checking');
  const wasBusy = useRef(false);
  useEffect(() => {
    if (!scanning && !checking) {
      // Load the full data once a scan or update check finishes (priority, counts, sort).
      if (wasBusy.current) { wasBusy.current = false; setNotice(''); load(); }
      return undefined;
    }
    wasBusy.current = true;
    const t = setInterval(mergeProgress, 1500);
    return () => clearInterval(t);
  }, [scanning, checking, mergeProgress, load]);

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

  const totals = (images || []).reduce((t, i) => {
    if (i.counts) for (const k of Object.keys(t)) t[k] += i.counts[k] || 0;
    return t;
  }, { critical: 0, high: 0, medium: 0, low: 0 });
  const scanned = (images || []).filter((i) => i.status === 'done').length;

  return (
    <>
      {demo && <p className="demo-hint wide">Demo data. These are illustrative results, not real findings.</p>}
      {error && <p className="banner">{error}</p>}
      {!available && (
        <p className="banner">The vulnerability scanner (trivy) isn't available in this image, so scanning is disabled.</p>
      )}

      <div className="cards">
        {Object.keys(SHORT).map((k) => (
          <div key={k} className={`card sev-card ${k === 'critical' ? 'high' : k}`}>
            <span className="label">{k}</span>
            <span className="value">{totals[k]}</span>
            <span className="hint">across {scanned} scanned {scanned === 1 ? 'image' : 'images'}</span>
          </div>
        ))}
      </div>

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
          <button disabled={!available || scanning} onClick={async () => {
            const r = await scan({ all: true });
            if (r) setNotice(r.queued ? `Queued ${r.queued} ${r.queued === 1 ? 'image' : 'images'} to scan.` : 'Every image in use is already scanned.');
          }}>
            {scanning ? 'Scanning…' : 'Scan all'}
          </button>
        </div>
        {sort === 'priority' && (
          <p className="muted small sort-note">Fixable critical and high findings first, weighted by how reachable each image's containers are.</p>
        )}
        {notice && <p className="muted small">{notice}</p>}

        {[...(images || [])].sort(SORTS[sort][1]).map((i) => (
          <div key={i.imageId} className="img">
            <div className="img-row">
              <button className="ghost icon" aria-label="Open image" onClick={() => onOpen(i.imageId)}>
                <Chevron open={false} />
              </button>
              <div className="img-name">
                <button className="link img-link" title={i.imageId} onClick={() => onOpen(i.imageId)}>{imageName(i)}</button>
                {i.tags.length > 1 && <span className="tag">+{i.tags.length - 1}</span>}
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
              </div>
              <button className="ghost" disabled={!available || busy(i)} onClick={() => scan({ imageId: i.imageId })}>
                {i.status === 'done' ? 'Rescan' : 'Scan'}
              </button>
            </div>
          </div>
        ))}
      </section>
      {rebuildModal}
    </>
  );
}
