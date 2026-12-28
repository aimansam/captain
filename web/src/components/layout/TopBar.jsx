import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { href } from '../../router.js';
import { SETTINGS_TABS } from '../../settings.js';
import { PasswordForm } from '../settings/PasswordPanel.jsx';
import Dialog from './Dialog.jsx';
import { LogOut, Search } from './Icons.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import TextSize from './TextSize.jsx';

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

const SECURITY_TABS = [
  ['overview', 'Overview'],
  ['vulns', 'Vulnerabilities'],
  ['updates', 'Updates'],
  ['config', 'Config checks'],
  ['changes', 'Changes'],
];

/** The Security pages as tabs under the page title. */
export function SecurityTabs({ page, counts }) {
  const n = { config: counts.config, updates: counts.updates, changes: counts.changes };
  const nav = useRef(null);
  // On a phone the tabs scroll sideways: keep the current one in view.
  useEffect(() => { nav.current?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [page]);
  return (
    <nav className="page-tabs" aria-label="Security" ref={nav}>
      {SECURITY_TABS.map(([k, label]) => (
        <a key={k} href={href('security', k)} className={page === k ? 'active' : ''} aria-current={page === k ? 'page' : undefined}>
          {label}
          {k === 'overview' && counts.grade && <span className={`tab-grade g-${counts.grade}`}>{counts.grade}</span>}
          {n[k] > 0 && <span className={`tab-count ${k === 'config' ? 'warn' : 'on'}`}>{n[k]}</span>}
        </a>
      ))}
    </nav>
  );
}

/** The Settings tabs under the page title; a dot marks a tab with unsaved changes. */
export function SettingsTabs({ tab, dirty }) {
  const nav = useRef(null);
  useEffect(() => { nav.current?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [tab]);
  return (
    <nav className="page-tabs" aria-label="Settings" ref={nav}>
      {SETTINGS_TABS.map((t) => (
        <a key={t.key} href={t.key === 'general' ? href('settings') : href('settings', t.key)} className={tab === t.key ? 'active' : ''}
          aria-current={tab === t.key ? 'page' : undefined}>
          {t.label}
          {dirty?.has(t.key) && <span className="tab-dot" role="img" aria-label="unsaved changes" title="Unsaved changes" />}
        </a>
      ))}
    </nav>
  );
}

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/** Who is signed in and as what. An account's own opens a dialog to change its password. */
function Who({ user, role, canChange }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const body = <><span className="who-name">{user}</span><span className="who-role">{role}</span></>;
  if (!canChange) return <span className="who" title={`Signed in as ${user}, ${role}`}>{body}</span>;
  return (
    <>
      <button className="who" onClick={() => { setDone(false); setOpen(true); }} title={`Signed in as ${user}, ${role}. Change your password`}>{body}</button>
      {open && (
        <Dialog label="Change your password" onClose={() => setOpen(false)}>
          {done ? <p className="ok-text" role="status">Password changed. Your other browsers have to sign in again.</p> : (
            <>
              <p className="small">You’re signed in as <b>{user}</b>. Changing the password signs you out everywhere else.</p>
              <PasswordForm change={api.changeOwnPassword} onDone={() => setDone(true)} />
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

/** The sticky page header: title, the page's stat line, account controls, then optional tabs. */
export default function TopBar({ title, strip, tabs, readOnly, demo, user, role, account, onLogout, onSearch }) {
  return (
    <header className="topbar">
      <div className="topbar-row">
        <h1 className="page-title">{title}</h1>
        {strip}
        <div className="topbar-end">
          {onSearch && (
            <button className="ghost search-btn" onClick={onSearch} aria-label="Search" title={`Search (${MAC ? '⌘K' : 'Ctrl+K'} or /)`}>
              <Search /><span className="search-btn-label">Search</span><kbd>{MAC ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
          )}
          {readOnly && <span className="pill">read-only</span>}
          {demo && <span className="pill warn">demo</span>}
          {user && <Who user={user} role={role} canChange={account && !readOnly && !demo} />}
          <TextSize />
          <ThemeToggle />
          <button className="icon" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut /></button>
        </div>
      </div>
      {tabs}
    </header>
  );
}
