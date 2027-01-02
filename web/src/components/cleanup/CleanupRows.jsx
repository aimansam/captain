import { ago, fmtBytes } from '../../api.js';
import { GroupCheck, Item, SelectButtons, Section, ageLabel, plural, sum } from './CleanupBits.jsx';

// Why a dangling image that a container uses stays, or that it goes along.
const HELD = {
  running: 'Still running, so it stays.',
  stopped: 'To remove it, tick what uses it under Stopped containers.',
  goes: 'Ticked above, so the image can go too.',
};

/** The selectable cleanup sections (containers, images, cache, networks, volumes). */
export function CleanupRows({ data, sel, dangling, toggle, setMany, setSel, containerGroups, volumeGroups, anonymous }) {
  const clean = [
    [!data.containers.length, 'stopped containers'],
    [!data.unusedImages.length, 'unused images'],
    [!dangling.count && !dangling.held.length, 'dangling images'],
    [!data.buildCache.size, 'build cache'],
    [!data.networks.length, 'unused networks'],
    [!data.volumes.length, 'unused volumes'],
  ].filter(([none]) => none).map(([, name]) => name);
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
              <span className="muted">
                {plural(g.list.length, 'container')}{g.size > 0 && `, ${fmtBytes(g.size)}`}
                {!g.key && '. Started by hand: compose can’t bring these back.'}
                {g.key && g.list.some((c) => c.volumes)
                  && `. Their ${plural(g.list.reduce((n, c) => n + c.volumes, 0), 'volume')} will show as unused once they’re gone.`}
              </span>
            </label>
            {g.list.map((c) => (
              <Item key={c.id} checked={sel.containers.has(c.id)} onChange={() => toggle('containers', c.id)}
                name={c.name} title={c.image} when={ageLabel(c.ageDays)} size={c.size}
                note={<>{c.image}{c.hasData && (
                  <span className="bad-text" title="Files written inside the container, not in a volume. Removing it deletes them."> · holds {fmtBytes(c.size)} that is not in a volume</span>
                )}</>} />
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
          <Item key={i.id} checked={sel.unusedImages.has(i.id)} onChange={() => toggle('unusedImages', i.id)}
            name={i.tags[0] || i.id.slice(7, 19)} title={i.tags.join(', ') || i.id} when={i.created ? `created ${ago(i.created)}` : ''} size={i.size}
            note={[
              i.tags.length > 1 && `+${i.tags.length - 1} ${i.tags.length === 2 ? 'tag' : 'tags'}`,
              i.local && 'built here: can’t be pulled again, only rebuilt',
            ].filter(Boolean).join(' · ')} />
        ))}
      </Section>

      <Section title="Dangling images" size={dangling.size}
        hint="Untagged images left behind by rebuilds and pulls. Docker can’t delete one while a container uses it, even a stopped one." empty={!dangling.count && !dangling.held.length}>
        {dangling.count > 0 && (
          <Item checked={sel.images} onChange={() => setSel((s) => ({ ...s, images: !s.images }))} name={plural(dangling.count, 'image')} size={dangling.size} />
        )}
        {dangling.held.map((i) => (
          <div key={i.id} className="cl-held">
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
        <Item checked={sel.buildCache} onChange={() => setSel((s) => ({ ...s, buildCache: !s.buildCache }))} name={`${data.buildCache.count} cache entries`} size={data.buildCache.size} />
      </Section>

      <Section title="Unused networks" hint="Not attached to any container." empty={!data.networks.length}>
        {data.networks.map((n) => (
          <Item key={n} checked={sel.networks.has(n)} onChange={() => toggle('networks', n)} name={n} />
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
              <span className="muted">
                {plural(g.list.length, 'volume')}, {fmtBytes(g.size)}
                {g.key === '__anonymous' && '. Created for a container without a name, usually leftovers.'}
              </span>
            </label>
            {g.list.map((v) => (
              <Item key={v.name} checked={sel.volumes.has(v.name)} onChange={() => toggle('volumes', v.name)}
                name={v.anonymous ? `${v.name.slice(0, 12)}…` : v.name} title={v.name}
                when={v.createdAt ? `created ${ago(Date.parse(v.createdAt))}` : ''} size={v.size} big={v.size >= 1024 ** 3} />
            ))}
          </div>
        ))}
      </Section>

      {clean.length > 0 && clean.length < 6 && <p className="muted cl-none">Nothing to clean in {clean.join(', ')}.</p>}
    </>
  );
}
