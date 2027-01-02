import { useState } from 'react';
import { href } from '../../router.js';
import { Anchor, Bandage, Box, FileStack, Gauge, Gear, PanelLeft, Plug, Server, ShieldNav } from './Icons.jsx';

const KEY = 'captain-nav';

// Wide, with labels, unless it was narrowed.
function readWide() {
  try { return localStorage.getItem(KEY) !== 'narrow'; } catch { return true; }
}

function Item({ to, active, icon, label, badge }) {
  return (
    <a href={to} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} data-tip={label}>
      <span className="rail-icon">{icon}</span>
      <span className="rail-label">{label}</span>
      {badge}
      {badge && <span className="sr-only">, {badge.props.title}</span>}
    </a>
  );
}

/** A heading over the links that belong together; a line when the menu is narrow. */
const Group = ({ label }) => <div className="rail-group" aria-hidden="true"><span>{label}</span></div>;

/**
 * The main navigation: a column of icons with their labels, which can be narrowed to the icons
 * alone (labels on hover); the choice is remembered. On phones it becomes a bar along the bottom.
 */
export default function Rail({ page, counts, system, update, admin = true }) {
  const [wide, setWide] = useState(readWide);
  const toggle = () => {
    const next = !wide;
    setWide(next);
    try { localStorage.setItem(KEY, next ? 'wide' : 'narrow'); } catch { /* not kept */ }
  };
  const grade = counts.grade && (
    <span className={`rail-badge g-${counts.grade}`} title={`Security score ${counts.score}`}>{counts.grade}</span>
  );

  // Something needing a person outranks how much could be patched.
  const patchBadge = counts.patchAttention > 0
    ? <span className="rail-badge warn" title={`${counts.patchAttention} need attention`}>{counts.patchAttention}</span>
    : counts.patchable > 0 && <span className="rail-badge on" title={`${counts.patchable} images can be patched`}>{counts.patchable}</span>;

  const updateBadge = update?.newVersion && (
    <span className="rail-badge on" title={`Captain ${update.newVersion} is out`}>new</span>
  );

  return (
    <aside className={`rail ink ${wide ? 'wide' : ''}`}>
      <a className="rail-brand" href={href('dashboard')} title={system ? `Captain · Docker ${system.dockerVersion}` : 'Captain'}>
        <span className="rail-mark"><Anchor /></span><span className="rail-label">Captain</span>
      </a>
      <nav className="rail-nav" aria-label="Main">
        <Item to={href('dashboard')} active={page.section === 'dashboard'} icon={<Gauge />} label="Dashboard" />
        <Group label="Run" />
        <Item to={href('containers')} active={page.section === 'containers'} icon={<Box />} label="Containers" />
        {admin && <Item to={href('compose')} active={page.section === 'compose'} icon={<FileStack />} label="Compose" />}
        <Item to={href('ports')} active={page.section === 'ports'} icon={<Plug />} label="Ports" />
        <Group label="Secure" />
        <Item to={href('security')} active={page.section === 'security'} icon={<ShieldNav />} label="Security" badge={grade} />
        <Item to={href('patch')} active={page.section === 'patch'} icon={<Bandage />} label="Patch" badge={patchBadge} />
        <Group label="Manage" />
        <Item to={href('system')} active={page.section === 'system'} icon={<Server />} label="System" badge={updateBadge} />
        {admin && <Item to={href('settings')} active={page.section === 'settings'} icon={<Gear />} label="Settings" />}
      </nav>
      <button className="rail-toggle" onClick={toggle} aria-pressed={wide}
        aria-label={wide ? 'Collapse navigation' : 'Expand navigation'} data-tip={wide ? 'Collapse' : 'Expand'}>
        <PanelLeft /><span className="rail-label">Collapse</span>
      </button>
    </aside>
  );
}
