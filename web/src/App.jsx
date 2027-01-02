import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, UnauthorizedError } from './api.js';
import ProjectGroup from './components/containers/ProjectGroup.jsx';
import ContainerDrawer from './components/containers/ContainerDrawer.jsx';
import CleanupModal from './components/cleanup/CleanupModal.jsx';
import RebuildModal from './components/containers/RebuildModal.jsx';
import SecurityView from './components/security/SecurityView.jsx';
import PortsView from './components/containers/PortsView.jsx';
import ComposeEditor from './components/compose/ComposeEditor.jsx';
import ComposeProjects from './components/compose/ComposeProjects.jsx';
import PatchPage from './components/patch/PatchPage.jsx';
import SystemPage from './components/system/SystemPage.jsx';
import DashboardPage from './components/dashboard/DashboardPage.jsx';
import SettingsPage from './components/settings/SettingsPage.jsx';
import Onboarding from './components/settings/Onboarding.jsx';
import ConfirmBanner from './components/settings/ConfirmBanner.jsx';
import { accessOf } from './access.js';
import { AccessContext } from './hooks/useAccess.js';
import { usePolling } from './hooks/usePolling.js';
import { pushSample } from './dashboard.js';
import { portMatches } from './ports.js';
import { isActive } from './containerState.js';
import Rail from './components/layout/Rail.jsx';
import TopBar, { DashboardTabs, SecurityTabs, SettingsTabs, SystemTabs } from './components/layout/TopBar.jsx';
import Login from './components/layout/Login.jsx';
import SearchPalette, { useSearchShortcut } from './components/layout/SearchPalette.jsx';
import { Broom, Search } from './components/layout/Icons.jsx';
import { useSecurityCounts } from './hooks/useSecurityCounts.js';
import { useRowNav } from './hooks/useRowNav.js';
import { useUpdateStatus } from './hooks/useUpdateStatus.js';
import { go, href, pageOf, useRoute } from './router.js';

const POLL_MS = 3000;

function pageTitle(page) {
  if (page.section === 'dashboard') return 'Dashboard';
  if (page.section === 'security') return 'Security';
  if (page.section === 'ports') return 'Ports';
  if (page.section === 'patch') return 'Patch';
  if (page.section === 'system') return 'System';
  if (page.section === 'settings') return 'Settings';
  if (page.section === 'compose') {
    return page.project || page.create
      ? <><a className="crumb" href={href('compose')}>Compose</a><span className="muted"> / </span>{page.project || 'New project'}</>
      : 'Compose';
  }
  return 'Containers';
}

// For admins: a container settings change waiting to be confirmed, and the first setup. Asked
// often only while a change waits.
function useSettingsWatch(admin, onLogout) {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    if (!admin) return;
    try { setData(await api.settings()); } catch (e) { if (e instanceof UnauthorizedError) onLogout(); }
  }, [admin, onLogout]);
  usePolling(load, data?.container?.confirm ? 3000 : 60_000);
  return [data, load];
}

// Compose files and settings, for someone whose role can't open them.
function AdminOnly({ what }) {
  return (
    <section className="panel">
      <div className="panel-head"><h2>Only an admin can open {what}</h2></div>
      <p className="muted small">Ask an admin to change something here, or to give you another role.</p>
    </section>
  );
}

function Shell({ onLogout, access, demo, user, account }) {
  // For most pages it's the same whether Captain is read-only or this person may only look.
  const { admin } = access;
  const readOnly = !access.act;
  const [containers, setContainers] = useState([]);
  const [stats, setStats] = useState({});
  const [system, setSystem] = useState(null);
  // CPU and memory totals over the last 10 minutes, for the Dashboard's trend lines.
  const [series, setSeries] = useState({ cpu: [], mem: [] });
  const [error, setError] = useState('');
  const [pending, setPending] = useState(new Set());
  const route = useRoute();
  const page = pageOf(route);
  const view = page.section;
  const counts = useSecurityCounts(`${page.section}/${page.page || ''}`);
  const update = useUpdateStatus();
  useRowNav();
  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => setSearching(true), []);
  useSearchShortcut(openSearch);
  const [focus, setFocus] = useState('');
  const [showCleanup, setShowCleanup] = useState(false);
  const [rebuildProject, setRebuildProject] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('running');
  // The Settings tabs with unsaved changes, for their dots in the header.
  const [settingsDirty, setSettingsDirty] = useState(() => new Set());
  const [settings, reloadSettings] = useSettingsWatch(admin, onLogout);
  const [setup, setSetup] = useState(false);
  const [setupClosed, setSetupClosed] = useState(false);
  const showSetup = setup || (settings?.onboarding?.show && !setupClosed);

  const refresh = useCallback(async () => {
    try {
      const o = await api.overview();
      setContainers(o.containers);
      setStats(o.stats);
      setSystem(o.system);
      const vals = Object.values(o.stats || {});
      setSeries((s) => ({
        cpu: pushSample(s.cpu, vals.reduce((n, x) => n + x.cpu, 0) / (o.system?.cpus || 1)),
        mem: pushSample(s.mem, vals.reduce((n, x) => n + x.memUsed, 0)),
      }));
      setError('');
    } catch (e) {
      if (e instanceof UnauthorizedError) onLogout();
      else setError(e.message);
    }
  }, [onLogout]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // A risk badge's container filter lasts while in Security.
  useEffect(() => { if (view !== 'security') setFocus(''); }, [view]);

  const logout = async () => { await api.logout(); onLogout(); };

  const run = async (key, fn, confirmMsg) => {
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    setPending((p) => new Set(p).add(key));
    try {
      await fn();
    } catch (e) {
      if (e instanceof UnauthorizedError) return onLogout();
      setError(e.message);
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(key);
        return n;
      });
      refresh();
    }
  };

  const groups = useMemo(() => {
    const map = new Map();
    const q = query.trim().toLowerCase();
    const visible = containers.filter((c) =>
      // Running, as in `docker ps`, includes restarting and paused containers: they aren't stopped.
      (filter === 'all' || (filter === 'running') === isActive(c)) &&
      (!q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) ||
        (c.project || '').toLowerCase().includes(q) || portMatches(c.ports, q, c.internal || [])));
    for (const c of visible) {
      const key = c.project || 'standalone';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === 'standalone' ? 1 : b === 'standalone' ? -1 : a.localeCompare(b));
  }, [containers, query, filter]);

  const running = containers.filter(isActive).length;
  const filterCount = { running, stopped: containers.length - running, all: containers.length };

  const handlers = {
    onRisk: (c) => { setFocus(c.name); go('security', 'config'); },
    onAction: (c, action) =>
      run(c.id, () => api.containerAction(c.id, action), action === 'stop' ? `Stop ${c.name}?` : null),
    onAutoStart: (c, enabled) => run(c.id, () => api.setAutoStart(c.id, enabled)),
  };
  const open = page.container ? containers.find((c) => c.name === page.container) : null;


  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Rail page={page} counts={counts} system={system} update={update} admin={admin} />
      <main className="main" id="main-content" tabIndex={-1}>
      <TopBar
        title={pageTitle(page)}
        tabs={(view === 'security' && <SecurityTabs page={page.page} counts={counts} />)
          || (view === 'settings' && admin && <SettingsTabs tab={page.tab} dirty={settingsDirty} />)
          || (view === 'dashboard' && <DashboardTabs tab={page.tab} />)
          || (view === 'system' && <SystemTabs tab={page.tab} update={update} />)}
        readOnly={access.readOnly}
        demo={demo}
        user={user}
        role={access.role}
        account={account}
        onLogout={logout}
        onSearch={openSearch}
      />
      <div className="content">

      {error && <p className="banner" role="alert">{error}</p>}
      {settings?.container?.confirm && <ConfirmBanner confirm={settings.container.confirm} onDone={() => reloadSettings()} />}

      {view === 'security' && (
        <SecurityView key={focus} demo={demo} readOnly={readOnly} page={page.page} imageId={page.imageId}
          check={page.check} container={page.container} initialFilter={focus} />
      )}

      {view === 'compose' && !admin && <AdminOnly what="compose files" />}
      {view === 'settings' && !admin && <AdminOnly what="settings" />}

      {view === 'compose' && admin && page.project && (
        <ComposeEditor key={page.project} project={page.project} fix={page.fix} image={page.image} onUnauthorized={onLogout} />
      )}
      {view === 'compose' && admin && !page.project && (
        <ComposeProjects create={page.create} template={page.template} readOnly={readOnly} onUnauthorized={onLogout} />
      )}

      {view === 'dashboard' && (
        <DashboardPage tab={page.tab} containers={containers} stats={stats} system={system} counts={counts} update={update}
          series={series} onUnauthorized={onLogout} />
      )}

      {view === 'patch' && <PatchPage readOnly={readOnly} imageId={page.imageId} view={page.view} />}

      {view === 'settings' && admin && (
        <SettingsPage key={settings?.container?.confirm ? 'confirm' : 'none'} tab={page.tab} readOnly={readOnly} demo={demo} onUnauthorized={onLogout}
          onSetup={() => setSetup(true)} onChanged={reloadSettings} onDirty={setSettingsDirty} />
      )}

      {view === 'system' && <SystemPage readOnly={readOnly} onUnauthorized={onLogout} tab={page.tab} focus={page.focus} group={page.group} />}

      {view === 'ports' && (
        <PortsView containers={containers} filter={page.filter} onShow={(name) => go('containers', name)} />
      )}

      {view === 'containers' && (
      <div className="toolbar">
        <label className="search">
          <Search />
          <input placeholder="Filter by name, image, project or port" aria-label="Filter containers" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="seg" role="group" aria-label="Show">
          {['running', 'stopped', 'all'].map((f) => (
            <button key={f} className={filter === f ? 'active' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f}<span className="tab-count">{filterCount[f]}</span>
            </button>
          ))}
        </div>
        {!readOnly && <button className="ghost" onClick={() => setShowCleanup(true)}><Broom /> Cleanup</button>}
      </div>
      )}

      {view === 'containers' && groups.length > 0 && (
        <div className="ctable" role="group" aria-label="Containers">
          <div className="crow crow-head" aria-hidden="true">
            <span /><span>Name</span><span>Published ports</span><span>Status</span><span className="r">CPU</span><span className="r">Memory</span><span />
          </div>
          {groups.map(([name, items]) => (
            <ProjectGroup
              key={name}
              name={name}
              isProject={name !== 'standalone'}
              searching={Boolean(query.trim())}
              readOnly={readOnly}
              containers={items}
              stats={stats}
              pending={pending}
              onRebuild={setRebuildProject}
              onProject={(action) =>
                run(`p:${name}`, () => api.projectAction(name, action),
                  action === 'down' ? `Stop all running containers in "${name}"?` : null)}
              onOpen={(c) => go('containers', c.name)}
              onLogs={(c) => go('containers', c.name, 'logs')}
              {...handlers}
            />
          ))}
        </div>
      )}

      {view === 'containers' && groups.length === 0 && containers.length > 0 && <p className="empty">No containers match.</p>}
      </div>

      {view === 'containers' && page.container && (
        <ContainerDrawer
          key={page.container}
          name={page.container}
          c={open}
          stat={open && stats[open.id]}
          tab={page.tab}
          busy={open && pending.has(open.id)}
          readOnly={readOnly}
          onTab={(t) => go('containers', page.container, t === 'overview' ? '' : t)}
          onClose={() => go('containers')}
          {...handlers}
        />
      )}

      {rebuildProject && (
        <RebuildModal project={rebuildProject} onClose={() => { setRebuildProject(null); refresh(); }} />
      )}

      {searching && <SearchPalette containers={containers} onClose={() => setSearching(false)} />}
      {showCleanup && <CleanupModal onClose={() => { setShowCleanup(false); refresh(); }} />}
      {showSetup && settings && (
        <Onboarding data={settings} onClose={() => { setSetup(false); setSetupClosed(true); reloadSettings(); }} />
      )}
      </main>
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState(null);

  // Who is signed in, their role, and what the sign-in page asks for. Resolves to whether anyone is.
  const load = useCallback(async () => {
    const r = await api.me().catch(() => ({ authed: false }));
    setMe(r);
    return r.authed;
  }, []);
  useEffect(() => { load(); }, [load]);

  // Ask again, for what the sign-in page shows.
  const onLogout = useCallback(() => { setMe((m) => ({ ...m, authed: false })); load(); }, [load]);
  const access = useMemo(() => accessOf(me || {}), [me]);

  if (!me) return null;
  if (!me.authed) return <Login onDone={load} demo={Boolean(me.demo)} setup={me.setup || null} />;
  return (
    <AccessContext value={access}>
      <Shell onLogout={onLogout} access={access} demo={Boolean(me.demo)} user={me.user} account={Boolean(me.account)} />
    </AccessContext>
  );
}
