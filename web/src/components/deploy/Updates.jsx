import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api } from '../../api.js';
import { go } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import Drawer from '../layout/Drawer.jsx';
import { UpdateSection, useImageDetail } from '../security/ImageFix.jsx';
import { StarterTemplates } from './UpdateHistory.jsx';
import { Counts, imageName } from '../security/Vulnerabilities.jsx';

// Which group an image falls in, from its update check.
function groupOf(i) {
  const u = i.update;
  if (!i.ref) return 'local';
  if (!u || u.status === 'never') return 'unchecked';
  if (u.status === 'checking') return 'checking';
  if (u.status === 'error') return 'error';
  if (u.inRegistry === false) return 'local';
  if (u.newerBuild) return 'build';
  const c = u.candidates || {};
  if (c.patch || c.minor || c.latest) return 'version';
  if (c.major) return 'major';
  return 'current';
}

const GROUPS = [
  ['build', 'Newer build', 'Same tag, rebuilt upstream: usually just security and bug fixes. Safe to update.'],
  ['version', 'Newer version', 'A newer patch/minor release of the same tag line, or the latest tag. Change the image line to switch.'],
  ['major', 'New major version only', 'Read the release notes before switching: major versions can need migrations.'],
  ['checking', 'Checking', null],
  ['error', "Couldn't check", null],
];
const QUIET = [
  ['current', 'Up to date'],
  ['local', 'Not in a public registry (built here or private)'],
  ['unchecked', 'Not checked yet'],
];

function whatsNew(u) {
  if (!u || u.status !== 'done') return null;
  const c = u.candidates || {};
  const parts = [];
  if (u.newerBuild) parts.push(`newer build of ${u.tag}`);
  for (const k of ['patch', 'minor', 'major', 'latest']) {
    if (c[k]) parts.push(k === 'latest' ? 'latest tag' : `${c[k]} (${k})`);
  }
  return parts.join(' · ');
}

function UpdateDetail({ image, available, onCheck }) {
  const { detail, error, compare } = useImageDetail(image.imageId, `${image.status}|${image.update?.checkedAt}`);
  if (error) return <p className="banner">{error}</p>;
  if (!detail) return <p className="muted small">Loading…</p>;
  return (
    <div className="upd-detail">
      {!detail.scanned && (
        <p className="muted small">Scan the image in use first (Vulnerabilities tab) to see what each update would fix.</p>
      )}
      <UpdateSection image={image} detail={detail} available={available}
        onCheck={onCheck} onCompare={compare} />
    </div>
  );
}

/** One row of an update group; the detail and its commands open in the drawer. */
function UpdateRow({ image, onOpen, onOpenImage }) {
  const u = image.update;
  const open = (e) => { if (!e.target.closest('a, button')) onOpen(image.imageId); };
  return (
    <div className="irow urow" onClick={open}>
      <div className="cell img-name">
        <div className="title">
          <button className="link img-link name-btn" title={image.imageId} onClick={() => onOpen(image.imageId)}>{imageName(image)}</button>
        </div>
        <div className="sub">used by {image.containers.slice(0, 3).join(', ')}{image.containers.length > 3 && ` +${image.containers.length - 3}`}</div>
      </div>
      <div className="cell" data-label="New">
        {u?.status === 'checking' && <span className="status-line small"><span className="spinner" />Asking the registry…</span>}
        {u?.status === 'error' && <span className="err-text small" title={u.error}>{u.error}</span>}
        {whatsNew(u) && <span className="small upd-new">{whatsNew(u)}</span>}
      </div>
      <div className="cell" data-label="Findings">
        {image.status === 'done'
          ? <button className="link small" onClick={() => onOpenImage(image.imageId)} title="Open its findings"><Counts counts={image.counts} /></button>
          : <span className="muted small">not scanned</span>}
      </div>
      <div className="cell actions">
        <button className="ghost small-btn" onClick={() => onOpen(image.imageId)}>Details</button>
      </div>
    </div>
  );
}

export default function Updates({ onOpenImage, openId = null }) {
  const [images, setImages] = useState(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState('');
  const [templates, setTemplates] = useState([]);

  const { scan } = useAccess();
  const load = useCallback(async () => {
    const [iR, sR, tplR] = await Promise.allSettled([
      api.securityImages(), api.securityStatus(), api.templates(),
    ]);
    if (iR.status === 'fulfilled') setImages(iR.value);
    if (sR.status === 'fulfilled') setAvailable(sR.value.available !== false);
    if (tplR.status === 'fulfilled') setTemplates(tplR.value.templates || []);
    const errors = [iR, sR, tplR].filter((r) => r.status === 'rejected').map((r) => r.reason?.message || 'request failed');
    setError(errors[0] || '');
  }, []);

  useEffect(() => { load(); }, [load]);

  const mergeProgress = useCallback(async () => {
    try {
      const p = await api.securityProgress();
      setImages((prev) => prev && prev.map((i) => {
        const x = p.images[i.imageId];
        return x ? { ...i, ...x, update: x.update ?? i.update } : i;
      }));
    } catch { /* keep the last view */ }
  }, []);

  const checking = images?.some((i) => i.update?.status === 'checking');
  const wasBusy = useRef(false);
  useEffect(() => {
    if (!checking) {
      if (wasBusy.current) { wasBusy.current = false; load(); }
      return undefined;
    }
    wasBusy.current = true;
    const t = setInterval(mergeProgress, 1500);
    return () => clearInterval(t);
  }, [checking, mergeProgress, load]);

  const check = async (body) => {
    try {
      await api.securityUpdates(body);
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  if (!images && !error) return <p className="muted">Loading…</p>;

  const all = images || [];
  const drawerImage = openId ? all.find((i) => i.imageId === openId) : null;
  const by = (g) => all.filter((i) => groupOf(i) === g);
  const checked = all.filter((i) => i.update?.status === 'done');
  const lastChecked = Math.max(0, ...checked.map((i) => i.update.checkedAt || 0));
  const builds = by('build').length;
  const versions = by('version').length;
  const waiting = builds + versions;

  return (
    <>
      {error && <p className="banner">{error}</p>}
      <section className="panel">
        <div className="panel-head">
          <h2>Image updates</h2>
          <span className="muted small">{checking ? 'asking the registries…' : checked.length ? `checked ${ago(lastChecked)}` : 'not checked yet'}</span>
          {scan && (
            <button className="ghost" disabled={checking} onClick={() => check({ all: true })}>
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
          )}
        </div>
        <p className="small upd-lead">
          {checked.length === 0 && checking
            ? <span className="muted">Asking each image's registry for newer builds and versions…</span>
            : checked.length === 0
            ? <span className="muted">Captain asks each image's registry whether its tag has a newer build or a newer version. It reads public information only, anonymously, and pulls nothing.</span>
            : waiting === 0
              ? <span className="ok-text">Every image is on its newest build and version line.</span>
              : (
                <>
                  <b>{waiting}</b> {waiting === 1 ? 'image has' : 'images have'} an available update:{' '}
                  {builds} newer build{builds === 1 ? '' : 's'}
                  {versions > 0 ? ` and ${versions} newer version${versions === 1 ? '' : 's'}` : ''}.
                  {' '}Updates are advisory here: apply image changes through your CI/CD pipeline or compose, or use Patch when no newer image exists.
                </>
              )}
        </p>
      </section>

      <StarterTemplates templates={templates} />

      {GROUPS.map(([g, title, hint]) => {
        const items = by(g);
        if (!items.length) return null;
        return (
          <section key={g} className="panel">
            <div className="panel-head">
              <h2>{title}</h2>
              <span className="muted small">{items.length}</span>
            </div>
            {hint && <p className="muted small upd-hint">{hint}</p>}
            <div className="irow irow-head urow" aria-hidden="true"><span>Image</span><span>What’s new</span><span>Findings</span><span /></div>
            {items.map((i) => (
              <UpdateRow key={i.imageId} image={i} onOpen={(id) => go('security', 'updates', id)} onOpenImage={onOpenImage} />
            ))}
          </section>
        );
      })}

      {QUIET.some(([g]) => by(g).length > 0) && (
        <section className="panel">
          {QUIET.map(([g, title]) => {
            const items = by(g);
            if (!items.length) return null;
            return (
              <div key={g} className="quiet-group">
                <h3>{title} <span className="muted small">{items.length}</span></h3>
                <div className="chips">
                  {items.map((i) => <span key={i.imageId} className="chip" title={`used by ${i.containers.join(', ')}`}>{imageName(i)}</span>)}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {drawerImage && (
        <Drawer
          key={drawerImage.imageId}
          title={imageName(drawerImage)}
          subtitle={`used by ${drawerImage.containers.join(', ')}`}
          onClose={() => go('security', 'updates')}
          actions={<button className="ghost small-btn" onClick={() => onOpenImage(drawerImage.imageId)}>Findings</button>}
        >
          {whatsNew(drawerImage.update) && <p className="small"><b>New upstream:</b> {whatsNew(drawerImage.update)}</p>}
          <UpdateDetail image={drawerImage} available={available} onCheck={() => check({ imageId: drawerImage.imageId })} />
        </Drawer>
      )}
    </>
  );
}
