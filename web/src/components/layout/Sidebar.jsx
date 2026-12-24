import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { href } from '../../router.js';
import { Anchor, Box, FileStack, LogOut, Plug, ShieldNav } from './Icons.jsx';
import ThemeToggle from './ThemeToggle.jsx';

const SECURITY = [
  ['overview', 'Overview'],
  ['config', 'Config checks'],
  ['vulns', 'Vulnerabilities'],
  ['updates', 'Updates'],
  ['changes', 'Changes'],
];

// Small counts on Updates and Changes, so there is a reason to look.
async function securityCounts() {
  const [checks, images, score] = await Promise.all([api.securityChecks(), api.securityImages(), api.securityScore()]);
  const updates = images.filter((i) => {
    const u = i.update;
    return u?.status === 'done' && (u.newerBuild || u.candidates?.patch || u.candidates?.minor);
  }).length;
  const review = checks.changes ? checks.changes.added.length + checks.changes.fixed.length : 0;
  const scans = images.filter((i) => i.changes && (i.changes.fixed.total || i.changes.added.total)).length;
  const issues = checks.summary.high + checks.summary.medium;
  return { updates, changes: review + scans, config: issues, grade: score.grade, score: score.score };
}

function Item({ to, active, icon, label, count, tone }) {
  return (
    <a href={to} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined}>
      {icon}<span>{label}</span>
      {count > 0 && <span className={`nav-count ${tone || ''}`}>{count}</span>}
    </a>
  );
}

export default function Sidebar({ page, system, readOnly, demo, onLogout }) {
  const [counts, setCounts] = useState({});
  const refresh = useCallback(() => { securityCounts().then(setCounts, () => {}); }, []);
  // Refresh on every navigation, and now and then while the page stays open.
  useEffect(refresh, [refresh, page.section, page.page]);
  useEffect(() => {
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const inSecurity = page.section === 'security';
  return (
    <aside className="sidebar">
      <a className="brand" href={href('containers')}><Anchor /><span className="brand-name">Captain</span></a>
      <nav className="nav" aria-label="Main">
        <Item to={href('containers')} active={page.section === 'containers'} icon={<Box />} label="Containers" />
        <Item to={href('compose')} active={page.section === 'compose'} icon={<FileStack />} label="Compose" />
        <Item to={href('ports')} active={page.section === 'ports'} icon={<Plug />} label="Ports" />
        <a href={href('security')} className={`nav-parent ${inSecurity ? 'within' : ''}`}><ShieldNav /><span>Security</span></a>
        <div className="nav-sub">
          {SECURITY.map(([k, label]) => (k === 'overview' ? (
            <a key={k} href={href('security', k)} className={inSecurity && page.page === k ? 'active' : ''}
              aria-current={inSecurity && page.page === k ? 'page' : undefined}>
              <span>{label}</span>
              {counts.grade && <span className={`nav-grade g-${counts.grade}`} title={`Security score ${counts.score}`}>{counts.grade}</span>}
            </a>
          ) : (
            <Item key={k} to={href('security', k)} active={inSecurity && page.page === k} label={label}
              count={k === 'config' ? counts.config : counts[k]} tone={k === 'config' ? 'warn' : 'on'} />
          )))}
        </div>
      </nav>
      <div className="side-foot">
        <div className="side-meta">
          {system && <span className="muted small">Docker {system.dockerVersion}</span>}
          {readOnly && <span className="pill">read-only</span>}
          {demo && <span className="pill warn">demo</span>}
        </div>
        <div className="side-actions">
          <ThemeToggle />
          <button className="ghost" onClick={onLogout}><LogOut /> Log out</button>
        </div>
      </div>
    </aside>
  );
}
