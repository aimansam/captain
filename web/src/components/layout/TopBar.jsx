import { useEffect, useRef } from 'react';
import { href } from '../../router.js';
import { SETTINGS_TABS } from '../../settings.js';
import AccountMenu from './AccountMenu.jsx';
import { Search } from './Icons.jsx';

/** One figure in the header's stat line; a link when it has somewhere to go. */
function Stat({ label, value, hint, to, tone }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className={`stat-value ${tone ? `${tone}-text` : ''}`}>{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </>
  );
  return to ? <a className="stat" href={to}>{body}</a> : <span className="stat">{body}</span>;
}

export function StatStrip({ items }) {
  const list = items.filter(Boolean);
  if (!list.length) return null;
  return <div className="strip">{list.map((s) => <Stat key={s.label} {...s} />)}</div>;
}

/**
 * A page's tabs under its title. Each of `tabs` is { key, label, to, badge }; the first one's link
 * can be the page's own.
 */
function PageTabs({ label, tabs, current }) {
  const nav = useRef(null);
  // On a phone the tabs scroll sideways: keep the current one in view.
  useEffect(() => { nav.current?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [current]);
  return (
    <nav className="page-tabs" aria-label={label} ref={nav}>
      {tabs.map((t) => (
        <a key={t.key} href={t.to} className={current === t.key ? 'active' : ''} aria-current={current === t.key ? 'page' : undefined}>
          {t.label}{t.badge}
        </a>
      ))}
    </nav>
  );
}

const count = (n, tone) => n > 0 && <span className={`tab-count ${tone}`}>{n}</span>;

/** The Security pages. */
export function SecurityTabs({ page, counts }) {
  return (
    <PageTabs label="Security" current={page} tabs={[
      { key: 'overview', label: 'Overview', badge: counts.grade && <span className={`tab-grade g-${counts.grade}`}>{counts.grade}</span> },
      { key: 'vulns', label: 'Vulnerabilities' },
      { key: 'updates', label: 'Updates', badge: count(counts.updates, 'on') },
      { key: 'config', label: 'Config checks', badge: count(counts.config, 'warn') },
      { key: 'changes', label: 'Changes', badge: count(counts.changes, 'on') },
    ].map((t) => ({ ...t, to: href('security', t.key) }))} />
  );
}

/** The Settings tabs; a dot marks a tab with unsaved changes. */
export function SettingsTabs({ tab, dirty }) {
  return (
    <PageTabs label="Settings" current={tab} tabs={SETTINGS_TABS.map((t) => ({
      key: t.key, label: t.label, to: t.key === 'general' ? href('settings') : href('settings', t.key),
      badge: dirty?.has(t.key) && <span className="tab-dot" role="img" aria-label="unsaved changes" title="Unsaved changes" />,
    }))} />
  );
}

export function DashboardTabs({ tab }) {
  return (
    <PageTabs label="Dashboard" current={tab} tabs={[
      { key: 'overview', label: 'Overview', to: href('dashboard') },
      { key: 'resources', label: 'Resources', to: href('dashboard', 'resources') },
    ]} />
  );
}

/** The System tabs; Captain's is marked when a new version is out. */
export function SystemTabs({ tab, update }) {
  return (
    <PageTabs label="System" current={tab} tabs={[
      { key: 'overview', label: 'Overview', to: href('system') },
      { key: 'captain', label: 'Captain', to: href('system', 'captain'),
        badge: update?.newVersion && <span className="tab-count on" title={`Captain ${update.newVersion} is out`}>new</span> },
      { key: 'activity', label: 'Activity', to: href('system', 'activity') },
    ]} />
  );
}

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
const KEYS = MAC ? '⌘K' : 'Ctrl K';

/** The sticky page header: title, search, the account menu, then optional tabs. */
export default function TopBar({ title, tabs, readOnly, demo, user, role, account, onLogout, onSearch }) {
  return (
    <header className={`topbar ${tabs ? 'has-tabs' : ''}`}>
      <div className="topbar-row">
        <h1 className="page-title">{title}</h1>
        <button className="search-btn" onClick={onSearch} aria-label={`Search containers, images, pages… ${KEYS}`} title={`Search (${MAC ? '⌘K' : 'Ctrl+K'} or /)`}>
          <Search /><span>Search containers, images, pages…</span><kbd>{KEYS}</kbd>
        </button>
        <div className="topbar-end">
          {readOnly && <span className="pill">read-only</span>}
          {demo && <span className="pill warn">demo</span>}
          <AccountMenu user={user} role={role} canChange={account && !readOnly && !demo} onLogout={onLogout} />
        </div>
      </div>
      {tabs}
    </header>
  );
}
