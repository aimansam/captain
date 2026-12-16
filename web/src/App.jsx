import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, fmtBytes, UnauthorizedError } from './api.js';
import ProjectGroup from './components/containers/ProjectGroup.jsx';
import LogsDrawer from './components/containers/LogsDrawer.jsx';
import CleanupModal from './components/cleanup/CleanupModal.jsx';
import RebuildModal from './components/containers/RebuildModal.jsx';
import SecurityView from './components/security/SecurityView.jsx';
import PortsView from './components/containers/PortsView.jsx';
import { portMatches } from './ports.js';
import Sidebar from './components/layout/Sidebar.jsx';
import { ScoreCard } from './components/security/SecurityOverview.jsx';
import ThemeToggle from './components/layout/ThemeToggle.jsx';
import { Anchor, Broom, Menu, Search } from './components/layout/Icons.jsx';
import { go, pageOf, useRoute } from './router.js';

const TITLES = {
  containers: 'Containers', ports: 'Ports',
  overview: 'Overview', config: 'Config checks', vulns: 'Vulnerabilities', updates: 'Updates', changes: 'Changes',
};

const POLL_MS = 3000;

function Login({ onDone, demo }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await api.login(password);
      onDone();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <>
    <div className="corner"><ThemeToggle /></div>
    <form className="login" onSubmit={submit}>
      <div className="logo"><Anchor /></div>
      <h1>Captain</h1>
      <p className="muted">Sign in to secure and manage your containers</p>
      {demo && <p className="demo-hint">Demo mode with fake data. Password: <b>demo</b></p>}
      <input
        type="password"
        placeholder="Password"
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button type="submit">Sign in</button>
      {error && <p className="error">{error}</p>}
    </form>
    </>
  );
}

function Dashboard({ onLogout, readOnly, demo }) {
  const [containers, setContainers] = useState([]);
  const [stats, setStats] = useState({});
  const [system, setSystem] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(new Set());
  const [logTarget, setLogTarget] = useState(null);
  const route = useRoute();
  const page = pageOf(route);
  const view = page.section;
  const [navOpen, setNavOpen] = useState(false);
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

  // Close the phone menu after navigating; a risk badge's container filter lasts while in Security.
  const path = route.join('/');
  useEffect(() => { setNavOpen(false); }, [path]);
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

  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Sidebar page={page} system={system} readOnly={readOnly} demo={demo} onLogout={logout} />
      {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} />}
      <main className="main" id="main-content" tabIndex={-1}>
      <header className="mobile-bar">
        <button className="ghost icon" aria-label="Menu" onClick={() => setNavOpen(true)}><Menu /></button>
        <span className="brand"><Anchor /><b>Captain</b></span>
      </header>
      <h1 className="page-title">
        {page.section === 'security' && <span className="muted">Security / </span>}
        {TITLES[page.page || view]}
      </h1>

      {error && <p className="banner" role="alert">{error}</p>}

      {view === 'security' && (
        <SecurityView key={focus} demo={demo} readOnly={readOnly} page={page.page} imageId={page.imageId} initialFilter={focus} />
      )}

      {view === 'ports' && (
        <PortsView
          containers={containers}
          onShow={(name) => { setQuery(name); setFilter('all'); go('containers'); }}
        />
      )}

      {view === 'containers' && system && (
        <div className="cards">
          <div className="card">
            <span className="label">Containers</span>
            <span className="value">{system.running}<small> / {system.containers}</small></span>
            <span className="hint">running</span>
          </div>
          <div className="card">
            <span className="label">CPU</span>
            <span className="value">{(totals.cpu / system.cpus).toFixed(1)}<small>%</small></span>
            <span className="hint">{system.cpus} cores</span>
          </div>
          <div className="card">
            <span className="label">Memory</span>
            <span className="value">{fmtBytes(totals.mem)}</span>
            <span className="hint">of {fmtBytes(system.memTotal)}</span>
          </div>
          <ScoreCard />
          {system.disk && (
            <div className="card">
              <span className="label">Disk</span>
              <span className="value">{fmtBytes(system.disk.images + system.disk.volumes)}</span>
              <span className="hint">images {fmtBytes(system.disk.images)} · volumes {fmtBytes(system.disk.volumes)}</span>
            </div>
          )}
        </div>
      )}

      {view === 'containers' && (
      <div className="toolbar">
        <label className="search">
          <Search />
          <input placeholder="Search name, image, project or port" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="seg">
          {['running', 'stopped', 'all'].map((f) => (
            <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>{f}</button>
          ))}
        </div>
        {!readOnly && <button className="ghost" onClick={() => setShowCleanup(true)}><Broom /> Cleanup</button>}
      </div>
      )}

      {view === 'containers' && groups.map(([name, items]) => (
        <ProjectGroup
          key={name}
          name={name}
          isProject={name !== 'standalone'}
          readOnly={readOnly}
          containers={items}
          stats={stats}
          pending={pending}
          onRebuild={setRebuildProject}
          onRisk={(c) => { setFocus(c.name); go('security', 'config'); }}
          onProject={(action) =>
            run(`p:${name}`, () => api.projectAction(name, action),
              action === 'down' ? `Stop all running containers in "${name}"?` : null)}
          onAction={(c, action) =>
            run(c.id, () => api.containerAction(c.id, action),
              action === 'stop' ? `Stop ${c.name}?` : null)}
          onLogs={setLogTarget}
          onAutoStart={(c, enabled) =>
            run(c.id, () => api.setAutoStart(c.id, enabled))}
        />
      ))}

      {view === 'containers' && groups.length === 0 && containers.length > 0 && <p className="empty">No containers match.</p>}

      {rebuildProject && (
        <RebuildModal project={rebuildProject} onClose={() => { setRebuildProject(null); refresh(); }} />
      )}

      {showCleanup && <CleanupModal onClose={() => { setShowCleanup(false); refresh(); }} />}

      {logTarget && <LogsDrawer container={logTarget} onClose={() => setLogTarget(null)} />}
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
