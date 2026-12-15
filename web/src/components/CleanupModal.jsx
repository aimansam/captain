import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ago, api, fmtBytes } from '../api.js';
import { useFocusTrap } from '../useFocusTrap.js';

const ageLabel = (d) => (d === null ? 'never ran' : d < 1 ? 'stopped today' : `stopped ${Math.floor(d)} d ago`);
const sum = (list) => list.reduce((n, x) => n + (x.size || 0), 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Groups items by key, biggest group first; the catch-all group (key null) goes last.
function groupBy(items, keyOf) {
  const map = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  }
  return [...map.entries()]
    .map(([key, list]) => ({ key, list, size: sum(list) }))
    .sort((a, b) => (a.key === null) - (b.key === null) || b.size - a.size);
}

function GroupCheck({ ids, selected, onChange, label }) {
  const ref = useRef(null);
  const count = ids.filter((id) => selected.has(id)).length;
  useEffect(() => { if (ref.current) ref.current.indeterminate = count > 0 && count < ids.length; }, [count, ids.length]);
  return (
    <input ref={ref} type="checkbox" aria-label={label} checked={ids.length > 0 && count === ids.length}
      onChange={() => onChange(ids, count !== ids.length)} />
  );
}

function Section({ title, hint, size, empty, actions, children, danger }) {
  return (
    <section className="cl-section">
      <div className="cl-title">
        <b>{title}</b>
        {size > 0 && <span className="pill">{fmtBytes(size)}</span>}
        {!empty && actions && <span className="cl-actions">{actions}</span>}
      </div>
      {hint && <p className={`small ${danger ? 'cl-danger' : 'muted'}`}>{hint}</p>}
      {empty ? <p className="muted small">Nothing to clean.</p> : children}
    </section>
  );
}

const SelectButtons = ({ onAll, onNone, extra }) => (
  <>
    {extra}
    <button className="link small" onClick={onAll}>Select all</button>
    <button className="link small" onClick={onNone}>None</button>
  </>
);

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
        images: d.images.count > 0,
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
    return {
      containers, images, volumes,
      withData: containers.filter((c) => c.hasData),
      size: sum(containers) + sum(images) + sum(volumes)
        + (sel.images ? data.images.size : 0) + (sel.buildCache ? data.buildCache.size : 0),
      count: containers.length + images.length + volumes.length + sel.networks.size
        + (sel.images ? 1 : 0) + (sel.buildCache ? 1 : 0),
    };
  }, [data, sel]);

  const run = async () => {
    const lines = [];
    if (picked.containers.length) lines.push(`${plural(picked.containers.length, 'stopped container')} (${fmtBytes(sum(picked.containers))})`);
    if (picked.withData.length) lines.push(`  of which ${plural(picked.withData.length, 'holds', 'hold')} data that is NOT in a volume and will be lost: ${picked.withData.map((c) => c.name).join(', ')}`);
    if (picked.images.length) lines.push(`${plural(picked.images.length, 'unused image')} (${fmtBytes(sum(picked.images))})`);
    if (sel.images) lines.push('dangling images');
    if (sel.networks.size) lines.push(plural(sel.networks.size, 'network'));
    if (sel.buildCache) lines.push('build cache');
    if (picked.volumes.length) lines.push(`${plural(picked.volumes.length, 'volume')} (${fmtBytes(sum(picked.volumes))}), PERMANENTLY deleting their data`);
    if (!window.confirm(`Remove:\n• ${lines.join('\n• ')}\n\nThis cannot be undone.`)) return;

    setBusy(true);
    try {
      setResult(await api.cleanup({
        containers: [...sel.containers],
        unusedImages: [...sel.unusedImages],
        images: sel.images,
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

  const nothing = data && !data.containers.length && !data.unusedImages.length && !data.images.count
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
          {result && (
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
          )}
          {!data && !error && (
            <p className="status-line muted"><span className="spinner" /> Scanning containers, images and volumes… this can take a few seconds.</p>
          )}
          {nothing && <p className="empty">Everything is clean.</p>}

          {data && (
            <>
              <Section
                title="Stopped containers"
                size={sum(data.containers)}
                empty={!data.containers.length}
                hint={`Pre-selected: stopped ${data.staleDays}+ days, part of a compose project (so compose can recreate them) and holding no data of their own. Their volumes are kept.`}
                actions={<SelectButtons onAll={() => setMany('containers', data.containers.map((c) => c.id), true)} onNone={() => setSel((s) => ({ ...s, containers: new Set() }))} />}
              >
                {containerGroups.map((g) => (
                  <div key={g.key ?? '__none'} className="cl-group">
                    <label className="cl-group-head">
                      <GroupCheck ids={g.list.map((c) => c.id)} selected={sel.containers} label={`All of ${g.key || 'containers not from compose'}`}
                        onChange={(ids, on) => setMany('containers', ids, on)} />
                      <b>{g.key || 'Not from compose'}</b>
                      <span className="muted small">{plural(g.list.length, 'container')}{g.size > 0 && ` · ${fmtBytes(g.size)}`}</span>
                      {!g.key && <span className="muted small">· started by hand: compose can&apos;t bring these back</span>}
                      {g.key && g.list.some((c) => c.volumes) && (
                        <span className="muted small">· their {plural(g.list.reduce((n, c) => n + c.volumes, 0), 'volume')} will show as unused once they&apos;re gone</span>
                      )}
                    </label>
                    {g.list.map((c) => (
                      <label key={c.id} className="cl-item">
                        <input type="checkbox" checked={sel.containers.has(c.id)} onChange={() => toggle('containers', c.id)} />
                        <span className="cl-name" title={c.image}>{c.name} <span className="muted small">{c.image}</span></span>
                        {c.hasData && (
                          <span className="chip bad" title="Files written inside the container, not in a volume. Removing it deletes them.">
                            {fmtBytes(c.size)} not in a volume
                          </span>
                        )}
                        <span className="muted small cl-meta">{ageLabel(c.ageDays)}</span>
                        <span className="muted small cl-size">{c.size > 0 && !c.hasData ? fmtBytes(c.size) : ''}</span>
                      </label>
                    ))}
                  </div>
                ))}
              </Section>

              <Section
                title="Unused images"
                size={sum(data.unusedImages)}
                empty={!data.unusedImages.length}
                hint="Not used by any container, not even a stopped one. None are pre-selected. Images from a registry can be pulled again; ones built here need their source to rebuild. Sizes include layers shared with other images, so the space freed may be less."
                actions={<SelectButtons onAll={() => setMany('unusedImages', data.unusedImages.map((i) => i.id), true)} onNone={() => setSel((s) => ({ ...s, unusedImages: new Set() }))} />}
              >
                {data.unusedImages.map((i) => (
                  <label key={i.id} className="cl-item">
                    <input type="checkbox" checked={sel.unusedImages.has(i.id)} onChange={() => toggle('unusedImages', i.id)} />
                    <span className="cl-name" title={i.tags.join(', ') || i.id}>
                      {i.tags[0] || i.id.slice(7, 19)}
                      {i.tags.length > 1 && <span className="muted small"> +{i.tags.length - 1} {i.tags.length === 2 ? 'tag' : 'tags'}</span>}
                      {i.local && <span className="tag" title="Built on this host: it can't be pulled again, only rebuilt">built here</span>}
                    </span>
                    <span className="muted small cl-meta">{i.created ? `created ${ago(i.created)}` : ''}</span>
                    <span className="muted small cl-size">{fmtBytes(i.size)}</span>
                  </label>
                ))}
              </Section>

              <Section title="Dangling images" size={data.images.size}
                hint="Untagged layers left behind by rebuilds." empty={!data.images.count}>
                <label className="cl-item">
                  <input type="checkbox" checked={sel.images} onChange={() => setSel((s) => ({ ...s, images: !s.images }))} />
                  <span className="cl-name">{plural(data.images.count, 'image')}</span>
                </label>
              </Section>

              <Section title="Build cache" size={data.buildCache.size}
                hint="Safe to remove; the next image build will just be slower." empty={!data.buildCache.size}>
                <label className="cl-item">
                  <input type="checkbox" checked={sel.buildCache} onChange={() => setSel((s) => ({ ...s, buildCache: !s.buildCache }))} />
                  <span className="cl-name">{data.buildCache.count} cache entries</span>
                </label>
              </Section>

              <Section title="Unused networks" hint="Not attached to any container." empty={!data.networks.length}>
                {data.networks.map((n) => (
                  <label key={n} className="cl-item">
                    <input type="checkbox" checked={sel.networks.has(n)} onChange={() => toggle('networks', n)} />
                    <span className="cl-name">{n}</span>
                  </label>
                ))}
              </Section>

              <Section
                title="Unused volumes"
                size={sum(data.volumes)}
                empty={!data.volumes.length}
                danger
                hint="Not used by any container. Deleting a volume destroys its data for good, so none are pre-selected. Biggest first."
                actions={<SelectButtons
                  extra={anonymous.length > 0 && (
                    <button className="link small" onClick={() => setMany('volumes', anonymous, true)}>Select all anonymous ({anonymous.length})</button>
                  )}
                  onAll={() => setMany('volumes', data.volumes.map((v) => v.name), true)}
                  onNone={() => setSel((s) => ({ ...s, volumes: new Set() }))} />}
              >
                {volumeGroups.map((g) => (
                  <div key={g.key ?? '__other'} className="cl-group">
                    <label className="cl-group-head">
                      <GroupCheck ids={g.list.map((v) => v.name)} selected={sel.volumes} label={`All volumes of ${g.key || 'other'}`}
                        onChange={(ids, on) => setMany('volumes', ids, on)} />
                      <b>{g.key === '__anonymous' ? 'Anonymous volumes' : g.key || 'Other named volumes'}</b>
                      <span className="muted small">{plural(g.list.length, 'volume')} · {fmtBytes(g.size)}</span>
                      {g.key === '__anonymous' && <span className="muted small">· created for a container without a name, usually leftovers</span>}
                    </label>
                    {g.list.map((v) => (
                      <label key={v.name} className="cl-item">
                        <input type="checkbox" checked={sel.volumes.has(v.name)} onChange={() => toggle('volumes', v.name)} />
                        <span className="cl-name" title={v.name}>{v.anonymous ? `${v.name.slice(0, 12)}…` : v.name}</span>
                        <span className="muted small cl-meta">{v.createdAt ? `created ${ago(Date.parse(v.createdAt))}` : ''}</span>
                        <span className={`small cl-size ${v.size >= 1024 ** 3 ? 'cl-big' : 'muted'}`}>{fmtBytes(v.size)}</span>
                      </label>
                    ))}
                  </div>
                ))}
              </Section>
            </>
          )}
        </div>

        <div className="modal-foot">
          <span className="muted">
            {picked?.count ? `${picked.count} selected · about ${fmtBytes(picked.size)}` : 'Nothing selected'}
            {picked?.withData.length > 0 && <span className="cl-danger"> · {plural(picked.withData.length, 'container')} with data selected</span>}
          </span>
          <button className="danger-btn" disabled={busy || !picked?.count} onClick={run}>
            {busy ? 'Cleaning…' : 'Clean up'}
          </button>
        </div>
      </div>
    </div>
  );
}
