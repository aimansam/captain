import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, fmtBytes, UnauthorizedError } from './api.js';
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
import { portMatches } from './ports.js';
import Rail from './components/layout/Rail.jsx';
import TopBar, { SecurityTabs, StatStrip } from './components/layout/TopBar.jsx';
import Login from './components/layout/Login.jsx';
import SearchPalette, { useSearchShortcut } from './components/layout/SearchPalette.jsx';
import { Broom, Search } from './components/layout/Icons.jsx';
import { useSecurityCounts } from './hooks/useSecurityCounts.js';
import { useRowNav } from './hooks/useRowNav.js';
import { useUpdateStatus } from './hooks/useUpdateStatus.js';
import { go, href, pageOf, useRoute } from './router.js';

const POLL_MS = 3000;
const TONE = { A: 'ok', B: 'ok', C: 'warn', D: 'bad', F: 'bad' };
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const WORD = { A: 'strong', B: 'good', C: 'fair', D: 'weak', F: 'poor' };

function pageTitle(page) {
  if (page.section === 'security') return 'Security';
  if (page.section === 'ports') return 'Ports';
  if (page.section === 'patch') return 'Patch';
  if (page.section === 'system') return 'System';
  if (page.section === 'compose') {
    return page.project || page.create
      ? <><a className="crumb" href={href('compose')}>Compose</a><span className="muted"> / </span>{page.project || 'New project'}</>
      : 'Compose';
  }
  return 'Containers';
}

function Dashboard({ onLogout, readOnly, demo }) {
  const [containers, setContainers] = useState([]);
  const [stats, setStats] = useState({});
  const [system, setSystem] = useState(null);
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

  const refresh = useCallback(async () => {
    try {
      const o = await api.overview();
      setContainers(o.containers);
      setStats(o.stats);
      setSystem(o.system);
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
      (filter === 'all' || (filter === 'running') === (c.state === 'running')) &&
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

  const totals = useMemo(() => {
    const vals = Object.values(stats);
    return {
      cpu: vals.reduce((n, s) => n + s.cpu, 0),
      mem: vals.reduce((n, s) => n + s.memUsed, 0),
    };
  }, [stats]);
  const running = containers.filter((c) => c.state === 'running').length;
  const filterCount = { running, stopped: containers.length - running, all: containers.length };

  const handlers = {
    onRisk: (c) => { setFocus(c.name); go('security', 'config'); },
    onAction: (c, action) =>
      run(c.id, () => api.containerAction(c.id, action), action === 'stop' ? `Stop ${c.name}?` : null),
    onAutoStart: (c, enabled) => run(c.id, () => api.setAutoStart(c.id, enabled)),
  };
  const open = page.container ? containers.find((c) => c.name === page.container) : null;

  const strip = view === 'containers' && system && (
    <StatStrip items={[
      { label: 'Running', value: <>{system.running}<small> / {system.containers}</small></> },
      { label: 'CPU', value: `${(totals.cpu / system.cpus).toFixed(1)}%`, hint: `${system.cpus} cores` },
      { label: 'Memory', value: fmtBytes(totals.mem), hint: `of ${fmtBytes(system.memTotal)}` },
      system.disk && {
        label: 'Disk', to: href('system'), value: fmtBytes(system.disk.images + system.disk.volumes),
        hint: `images ${fmtBytes(system.disk.images)} · volumes ${fmtBytes(system.disk.volumes)}`,
      },
      counts.grade && {
        label: 'Security', to: href('security', 'overview'), tone: TONE[counts.grade],
        hint: counts.delta && counts.since
          ? `${counts.delta > 0 ? '+' : ''}${counts.delta} since ${fmtDay(counts.since)}`
          : WORD[counts.grade],
        value: <>{counts.score}<small> / 100</small> <span className={`grade g-${counts.grade}`}>{counts.grade}</span></>,
      },
    ]} />
  );

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Rail page={page} counts={counts} system={system} update={update} />
      <main className="main" id="main-content" tabIndex={-1}>
      <TopBar
        title={pageTitle(page)}
        strip={strip}
        tabs={view === 'security' && <SecurityTabs page={page.page} counts={counts} />}
        readOnly={readOnly}
        demo={demo}
        onLogout={logout}
        onSearch={openSearch}
      />
      <div className="content">

      {error && <p className="banner" role="alert">{error}</p>}

      {view === 'security' && (
        <SecurityView key={focus} demo={demo} readOnly={readOnly} page={page.page} imageId={page.imageId}
          check={page.check} container={page.container} initialFilter={focus} />
      )}

      {view === 'compose' && page.project && (
        <ComposeEditor key={page.project} project={page.project} fix={page.fix} image={page.image} onUnauthorized={onLogout} />
      )}
      {view === 'compose' && !page.project && (
        <ComposeProjects create={page.create} readOnly={readOnly} onUnauthorized={onLogout} />
      )}

      {view === 'patch' && <PatchPage readOnly={readOnly} imageId={page.imageId} />}

      {view === 'system' && <SystemPage readOnly={readOnly} onUnauthorized={onLogout} />}

      {view === 'ports' && (
        <PortsView containers={containers} onShow={(name) => go('containers', name)} />
      )}

      {view === 'containers' && (
      <div className="toolbar">
        <label className="search">
          <Search />
          <input placeholder="Search name, image, project or port" aria-label="Search containers" value={query} onChange={(e) => setQuery(e.target.value)} />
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
        <div className="ctable" role="table" aria-label="Containers">
          <div className="crow crow-head" role="row" aria-hidden="true">
            <span /><span>Name</span><span>Published ports</span><span>Status</span><span>CPU</span><span>Memory</span><span />
          </div>
          {groups.map(([name, items]) => (
            <ProjectGroup
              key={name}
              name={name}
              isProject={name !== 'standalone'}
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
      </main>
    </div>
  );
}

export default function App() {
  const [authed, setAuthed] = useState(null);
  const [meta, setMeta] = useState({ demo: false, readOnly: false });

  useEffect(() => {
    api.me()
      .then((r) => { setAuthed(r.authed); setMeta({ demo: !!r.demo, readOnly: !!r.readOnly }); })
      .catch(() => setAuthed(false));
  }, []);

  const onLogout = useCallback(() => setAuthed(false), []);

  if (authed === null) return null;
  return authed
    ? <Dashboard onLogout={onLogout} readOnly={meta.readOnly} demo={meta.demo} />
    : <Login onDone={() => setAuthed(true)} demo={meta.demo} />;
}
