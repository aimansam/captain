import { useState } from 'react';
import ContainerRow from './ContainerRow.jsx';
import { Chevron, Layers } from '../layout/Icons.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import { composeHref } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import { isActive } from '../../containerState.js';

/**
 * A compose project (or the standalone containers) as a band of rows in the containers table.
 * Projects start collapsed, standalone containers open; a search opens them all, until toggled.
 */
export default function ProjectGroup({ name, isProject, readOnly, containers, stats, pending, onProject, onRebuild, searching = false, ...handlers }) {
  const { admin } = useAccess();
  const [toggled, setToggled] = useState(null);
  const open = toggled ?? (searching || !isProject);
  const setOpen = setToggled;
  const running = containers.filter((c) => c.state === 'running').length;
  // Restarting and paused containers aren't running, but Stop all has to stop them.
  const active = containers.filter(isActive).length;
  const busy = pending.has(`p:${name}`);
  const canRebuild = containers.some((c) => c.rebuildable) && !containers.some((c) => c.self);

  return (
    <section className="cgroup" aria-label={isProject ? `Project ${name}` : 'Standalone containers'}>
      <div className="cgroup-head">
        <button className="link cgroup-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Chevron open={open} />
          <h2>{isProject ? name : 'Standalone'}</h2>
        </button>
        <span className={`text-sm ${running && running < containers.length ? 'font-medium text-warn' : 'text-quiet'}`}>
          {running === containers.length ? `${running} running` : running ? `${running} of ${containers.length} running` : 'stopped'}
        </span>
        {isProject && (
          <div className="actions">
            {admin && <a className="btn-link ghost small-btn" href={composeHref(name)} title="View and edit this project's compose files">Compose</a>}
            {!readOnly && canRebuild && (
              <button className="ghost small-btn" disabled={busy} onClick={() => onRebuild(name)} title="Run docker compose up -d --build for this project">
                <Layers /> Rebuild
              </button>
            )}
            {!readOnly && (
              <RowMenu label={`More actions for ${name}`} items={[
                active < containers.length && { label: 'Start all (up)', disabled: busy, onSelect: () => onProject('up') },
                active > 0 && { label: 'Stop all (down)', danger: true, disabled: busy, onSelect: () => onProject('down') },
              ]} />
            )}
          </div>
        )}
      </div>
      {open && containers.map((c) => (
        <ContainerRow key={c.id} c={c} stat={stats[c.id]} busy={busy || pending.has(c.id)} readOnly={readOnly} {...handlers} />
      ))}
    </section>
  );
}
