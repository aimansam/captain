import { ago, fmtBytes } from '../../api.js';
import { GroupCheck, SelectButtons, Section, ageLabel, plural, sum } from './CleanupBits.jsx';

// Why a dangling image that a container uses stays, or that it goes along.
const HELD = {
  running: 'Still running, so it stays.',
  stopped: 'To remove it, tick what uses it under Stopped containers.',
  goes: 'Ticked above, so the image can go too.',
};

/** The selectable cleanup sections (containers, images, cache, networks, volumes). */
export function CleanupRows({ data, sel, dangling, toggle, setMany, setSel, containerGroups, volumeGroups, anonymous }) {
  return (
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

      <Section title="Dangling images" size={dangling.size}
        hint="Untagged images left behind by rebuilds and pulls. Docker can’t delete one while a container uses it, even a stopped one." empty={!dangling.count && !dangling.held.length}>
        {dangling.count > 0 && (
          <label className="cl-item">
            <input type="checkbox" checked={sel.images} onChange={() => setSel((s) => ({ ...s, images: !s.images }))} />
            <span className="cl-name">{plural(dangling.count, 'image')}</span>
          </label>
        )}
        {dangling.held.map((i) => (
          <div key={i.id} className="cl-held small">
            <span>
              <code>{i.id.slice(7, 19)}</code> is used by <b>{i.containers.map((c) => c.name).join(', ')}</b>.{' '}
              <span className="muted">{HELD[i.state]}</span>
            </span>
            <span className="muted cl-size">{fmtBytes(i.size)}</span>
          </div>
        ))}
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
  );
}
