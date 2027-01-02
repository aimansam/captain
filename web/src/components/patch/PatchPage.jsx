import { useEffect, useRef, useState } from 'react';
import { ago, api } from '../../api.js';
import { appPatchedRef } from '../../patchedRef.js';
import {
  appPatchable, hasUpdate, osPatchable, patchBlocked, patchFixes, patchGroups, patchSource, patchStage, staleUpstream,
} from '../../patching.js';
import { useAccess } from '../../hooks/useAccess.js';
import { useSecurity } from '../../hooks/useSecurity.js';
import { go, href } from '../../router.js';
import RebuildModal from '../containers/RebuildModal.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import { Counts, Exposure, imageName } from '../security/ImageBits.jsx';
import PatchDrawer from './PatchDrawer.jsx';

const HISTORY_KINDS = new Set(['patch', 'apply', 'revert']);

function Name({ i, onOpen }) {
  return (
    <div className="cell img-name">
      <div className="title">
        <button className="link name-btn" title={i.imageId} onClick={() => onOpen(i)}>{imageName(i)}</button>
        <Exposure e={i.exposure} />
      </div>
      <div className="sub">{i.containers.slice(0, 3).join(', ')}{i.containers.length > 3 && ` +${i.containers.length - 3}`}</div>
    </div>
  );
}

function Section({ title, hint, children, actions }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        {hint && <span className="muted small">{hint}</span>}
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Everything about patching images: what needs attention, can be patched, is running, is in use. */
export default function PatchPage({ readOnly, imageId, view: linkedView }) {
  const { scan: mayScan, readOnly: captainReadOnly } = useAccess();
  const { images, status, error, setError, load, mergeProgress, scanning, patching } = useSecurity();
  const [view, setView] = useState(linkedView || 'all');
  // A link such as #/patch/attention opens one section.
  useEffect(() => { if (linkedView) setView(linkedView); }, [linkedView]);
  const [picked, setPicked] = useState(() => new Set());
  const [autoSwitch, setAutoSwitch] = useState(true);
  const [working, setWorking] = useState(() => new Set());
  const [notice, setNotice] = useState('');
  const [log, setLog] = useState(null); // { jobId, title }
  const [history, setHistory] = useState(null);

  const loadHistory = () => api.securityActions()
    .then((a) => setHistory((a.items || []).filter((x) => HISTORY_KINDS.has(x.kind)).slice(0, 12)), () => setHistory([]));
  useEffect(() => { loadHistory(); }, []);

  // While jobs run, merge the light progress poll; reload everything once they finish.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (!scanning && !patching) {
      if (wasBusy.current) { wasBusy.current = false; load(); loadHistory(); }
      return undefined;
    }
    wasBusy.current = true;
    const t = setInterval(mergeProgress, 1500);
    return () => clearInterval(t);
  }, [scanning, patching, mergeProgress, load]);

  if (!images && !error) return <p className="muted">Loading…</p>;

  const g = patchGroups(images || []);
  const open = (i) => go('patch', i.imageId);
  const drawerImage = imageId && (images || []).find((i) => i.imageId === imageId);

  // Run one action for one image, with a busy mark on its row and the error in the banner.
  const run = async (i, fn, done) => {
    setWorking((s) => new Set(s).add(i.imageId));
    setNotice('');
    try {
      const r = await fn();
      if (done) setNotice(done(r));
      if (r?.jobId) setLog({ jobId: r.jobId, title: `${imageName(i)}` });
    } catch (e) {
      setError(e.message);
    }
    setWorking((s) => { const n = new Set(s); n.delete(i.imageId); return n; });
    await load();
    loadHistory();
  };
  const patchOne = (i, apply = autoSwitch) => run(i, () => api.securityPatch(i.imageId, apply), () => `Queued ${imageName(i)} to patch${apply ? ' and switch' : ''}.`);
  const switchOne = (i) => run(i, () => api.securityApply(i.imageId, patchSource(i)), (r) => `Switched ${r.tagged?.join(', ') || imageName(i)} to the patched copy.`);
  const revertOne = (i) => {
    if (!window.confirm(`Put the original ${imageName(i)} back and recreate its containers?`)) return;
    run(i, () => api.securityRevert(i.imageId), () => `Reverted ${imageName(i)} to the original image.`);
  };
  const patchPicked = async () => {
    const list = g.patchable.filter((i) => picked.has(i.imageId));
    setNotice('');
    let queued = 0;
    for (const i of list) {
      try { await api.securityPatch(i.imageId, autoSwitch); queued += 1; } catch (e) { setError(`${imageName(i)}: ${e.message}`); }
    }
    setPicked(new Set());
    setNotice(`Queued ${queued} ${queued === 1 ? 'image' : 'images'} to patch${autoSwitch ? ' and switch' : ''}. They run one at a time.`);
    await load();
  };
  const scanAll = () => api.securityScan({ all: true }).then(load, (e) => setError(e.message));

  const show = (k) => (view === 'all' ? g[k].length > 0 : view === k);
  const fixable = g.patchable.reduce((n, i) => n + patchFixes(i), 0);
  const busyRow = (i) => working.has(i.imageId);
  // Images with a newer upstream build are left out of Select all: updating is the fix for them.
  const pickable = g.patchable.filter((i) => !hasUpdate(i));
  const allPicked = pickable.length > 0 && pickable.every((i) => picked.has(i.imageId));
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const logLink = (jobId, title) => jobId && <button className="link small" onClick={() => setLog({ jobId, title })}>log</button>;

  return (
    <>
      {error && <p className="banner" role="alert">{error}</p>}
      {status?.available === false && <p className="banner">The scanner isn't available, so nothing can be planned for patching.</p>}
      {readOnly && <p className="muted small">{captainReadOnly ? 'Read-only mode' : 'Your role is viewer'}: you can see every patch here, but not start, switch or revert one.</p>}

      <div className="patch-top">
        <FilterChips
          label="Show"
          value={view}
          onChange={setView}
          items={[
            ['all', 'All'],
            ['attention', 'Needs attention', g.attention.length, g.attention.length ? 'warn' : ''],
            ['patchable', 'Patchable', g.patchable.length, 'on'],
            ['progress', 'In progress', g.progress.length],
            ['patched', 'Patched', g.patched.length, 'ok'],
            ['blocked', 'Can’t patch', g.blocked.length],
          ]}
        />
        <span className="muted small">
          {fixable} fixable {fixable === 1 ? 'finding' : 'findings'} across {g.patchable.length} patchable {g.patchable.length === 1 ? 'image' : 'images'}
        </span>
      </div>
      {notice && <p className="muted small" role="status">{notice}</p>}

      {show('attention') && (
        <Section title="Needs attention" hint="stale patches, failed jobs and unfinished switches">
          {g.attention.map(({ image: i, kind, text }) => (
            <div key={`${i.imageId}|${kind}`} className={`prow attn ${busyRow(i) ? 'busy' : ''}`}>
              <span className={`attn-dot ${kind}`} />
              <Name i={i} onOpen={open} />
              <span className="small attn-text">{text}</span>
              <div className="cell actions">
                {!readOnly && kind === 'stale' && hasUpdate(i) && <a className="btn btn-main btn-sm" href={href('security', 'vulns', i.imageId)}>Update</a>}
                {!readOnly && kind === 'stale' && <button className="btn btn-sm" onClick={() => patchOne(i, true)}>Re-patch</button>}
                {!readOnly && kind === 'stale' && <button className="btn btn-sm" onClick={() => revertOne(i)}>Revert</button>}
                {!readOnly && kind === 'recreate' && <button className="btn btn-main btn-sm" onClick={() => switchOne(i)}>Retry recreate</button>}
                {!readOnly && kind === 'failed' && <button className="btn btn-main btn-sm" onClick={() => patchOne(i)}>Patch again</button>}
                {!readOnly && ['switch', 'ready'].includes(kind) && <button className="btn btn-main btn-sm" onClick={() => switchOne(i)}>Switch to it</button>}
                {['failed', 'switch'].includes(kind) && logLink(i.patch?.result?.jobId, `Patch ${imageName(i)}`)}
                <button className="btn btn-sm" onClick={() => open(i)}>Details</button>
              </div>
            </div>
          ))}
        </Section>
      )}

      {show('patchable') && (
        <Section
          title="Patchable"
          hint="system packages with copa, app libraries with a build; the original image is kept"
          actions={!readOnly && (
            <>
              <label className="opt inline small" title="Retag each patched copy onto the image's tag and recreate its containers">
                <input type="checkbox" checked={autoSwitch} onChange={() => setAutoSwitch(!autoSwitch)} />
                Switch automatically
              </label>
              <button className="btn btn-main" disabled={!picked.size} onClick={patchPicked}>Patch selected{picked.size ? ` (${picked.size})` : ''}</button>
            </>
          )}
        >
          <div className="prow ptable-head" aria-hidden={readOnly ? 'true' : undefined}>
            {!readOnly
              ? <input type="checkbox" aria-label="Select every patchable image" checked={allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(pickable.map((i) => i.imageId)))} />
              : <span />}
            <span>Image</span><span>System</span><span>App</span><span>Findings</span><span>Note</span><span />
          </div>
          {g.patchable.map((i) => (
            <div key={i.imageId} className={`prow ptable ${busyRow(i) ? 'busy' : ''}`}>
              {!readOnly
                ? <input type="checkbox" aria-label={`Select ${imageName(i)}`} checked={picked.has(i.imageId)} onChange={() => toggle(i.imageId)} />
                : <span />}
              <Name i={i} onOpen={open} />
              <span className="num c-sys" data-label="System">{osPatchable(i) ? i.patch.plan.fixable : '—'}</span>
              <span className="num c-app" data-label="App">{appPatchable(i) ? i.patch.appPlan.fixable : '—'}</span>
              <Counts counts={i.counts} />
              <span className="small c-note">
                {hasUpdate(i)
                  ? <a href={href('security', 'vulns', i.imageId)} className="fix-link" title="A newer upstream image is the supported fix; patch only if you can't update yet">
                    <span className="fix-chip on">Update available</span></a>
                  : <span className="muted">no newer image</span>}
              </span>
              <div className="cell actions">
                {!readOnly && <button className="btn btn-sm" disabled={busyRow(i)} onClick={() => patchOne(i)}>Patch</button>}
                <RowMenu label={`More for ${imageName(i)}`} items={[
                  { label: 'Details', onSelect: () => open(i) },
                  { label: 'Image page', href: href('security', 'vulns', i.imageId) },
                  !readOnly && { label: 'Patch without switching', onSelect: () => patchOne(i, false) },
                ]} />
              </div>
            </div>
          ))}
        </Section>
      )}

      {show('progress') && (
        <Section title="In progress" hint="one image at a time">
          {g.progress.map((i) => (
            <div key={i.imageId} className="prow attn">
              <span className="spinner" />
              <Name i={i} onOpen={open} />
              <span className="small attn-text">{patchStage(i)}{i.patch?.result?.output && <> into <code>{i.patch.result.output}</code></>}</span>
              <div className="cell actions">{logLink(i.patch?.result?.jobId, `Patch ${imageName(i)}`)}</div>
            </div>
          ))}
        </Section>
      )}

      {show('patched') && (
        <Section title="Patched copies in use" hint="the original is kept, so each can be reverted">
          <div className="prow ptable-head patched" aria-hidden="true">
            <span>Image</span><span>Patched copy</span><span>Source</span><span>Age</span><span>Status</span><span />
          </div>
          {g.patched.map((i) => {
            const s = i.patchState;
            const newer = staleUpstream(i);
            const stale = s.expired || newer;
            return (
              <div key={i.imageId} className={`prow ptable patched ${busyRow(i) ? 'busy' : ''}`}>
                <Name i={i} onOpen={open} />
                <code className="small trunc c-copy" title={i.patch?.result?.output || appPatchedRef(i.ref || i.tags[0])}>
                  {i.patch?.result?.output || appPatchedRef(i.ref || i.tags[0])}
                </code>
                <span className="small c-src">{s.source === 'app' ? 'app build' : 'copa'}</span>
                <span className="small num c-age">{s.ageDays != null ? `${s.ageDays} d` : '—'}</span>
                <span className="c-status">
                  <span className={`fix-chip ${stale ? 'warn' : 'ok'}`}>
                    {newer ? 'newer upstream' : s.expired ? `over ${s.maxAgeDays} d` : 'current'}
                  </span>
                </span>
                <div className="cell actions">
                  <RowMenu label={`More for ${imageName(i)}`} items={[
                    { label: 'Details', onSelect: () => open(i) },
                    !readOnly && { label: 'Re-patch', onSelect: () => patchOne(i, true) },
                    !readOnly && { label: 'Revert to the original', danger: true, onSelect: () => revertOne(i) },
                  ]} />
                </div>
              </div>
            );
          })}
        </Section>
      )}

      {show('blocked') && (
        <Section title="Can’t patch" hint="fixable findings that a patch here can't reach">
          {g.blocked.map((i) => (
            <div key={i.imageId} className="prow attn">
              <span className="attn-dot" />
              <Name i={i} onOpen={open} />
              <span className="small attn-text muted">{patchBlocked(i)}</span>
              <div className="cell actions">
                {hasUpdate(i) && <a className="btn btn-main btn-sm" href={href('security', 'vulns', i.imageId)}>Update</a>}
                <button className="btn btn-sm" onClick={() => open(i)}>Details</button>
              </div>
            </div>
          ))}
        </Section>
      )}

      {view === 'all' && (g.unscanned.length > 0 || g.clean.length > 0) && (
        <p className="muted small patch-foot">
          {g.clean.length > 0 && `${g.clean.length} ${g.clean.length === 1 ? 'image has' : 'images have'} nothing to fix. `}
          {g.unscanned.length > 0 && (
            <>
              {g.unscanned.length} {g.unscanned.length === 1 ? 'image isn’t' : 'images aren’t'} scanned yet, so they can’t be planned.{' '}
              {mayScan && <button className="link small" disabled={scanning || status?.available === false} onClick={scanAll}>{scanning ? 'Scanning…' : 'Scan them'}</button>}
            </>
          )}
        </p>
      )}

      {view === 'all' && history?.length > 0 && (
        <Section title="History" hint="patches, switches and reverts">
          <div className="action-list">
            {history.map((a) => (
              <div key={a.id} className="action-row">
                <span className="tag">{a.kind}</span>
                <span className="small"><b>{a.target}</b>{a.detail ? ` · ${a.detail}` : ''}</span>
                <span className={`small ${a.status === 'done' ? 'ok-text' : ['running', 'queued'].includes(a.status) ? 'muted' : 'err-text'}`}>{a.status}</span>
                <span className="muted small">{ago(a.at)}{a.by && ` · by ${a.by}`}</span>
                {logLink(a.jobId, `${a.kind} ${a.target}`)}
              </div>
            ))}
          </div>
        </Section>
      )}

      {drawerImage && (
        <PatchDrawer
          key={drawerImage.imageId}
          image={drawerImage}
          readOnly={readOnly}
          onClose={() => go('patch')}
          onLog={(jobId, title) => setLog({ jobId, title })}
          onScan={(id) => api.securityScan({ imageId: id }).then(load, (e) => setError(e.message))}
          onChanged={load}
        />
      )}
      {log && <RebuildModal existingJob={log.jobId} title={log.title} onClose={() => { setLog(null); load(); }} />}
    </>
  );
}
