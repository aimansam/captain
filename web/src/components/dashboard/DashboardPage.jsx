import { useCallback, useMemo, useState } from 'react';
import { ago, api, fmtBytes, UnauthorizedError } from '../../api.js';
import { attentionItems, projectStates, sparkPoints, topBy } from '../../dashboard.js';
import { useAccess } from '../../hooks/useAccess.js';
import { usePolling } from '../../hooks/usePolling.js';
import { href } from '../../router.js';
import { StatStrip } from '../layout/TopBar.jsx';
import { Trend } from '../security/SecurityOverview.jsx';

const TONE = { A: 'ok', B: 'ok', C: 'warn', D: 'bad', F: 'bad' };
const WORD = { A: 'strong', B: 'good', C: 'fair', D: 'weak', F: 'poor' };
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const STATE_WORD = { up: 'all running', partial: 'partly running', down: 'stopped' };

function Spark({ values, label }) {
  const pts = sparkPoints(values, 96, 20);
  if (!pts) return null;
  return (
    <svg className="spark" width="96" height="22" viewBox="0 -1 96 22" role="img" aria-label={label}>
      <polyline points={pts} />
    </svg>
  );
}

function Attention({ items, loading }) {
  return (
    <section className="panel dash-attention">
      <div className="panel-head">
        <h2>Needs attention</h2>
        {items.length > 0 && <span className="tab-count warn">{items.length}</span>}
      </div>
      {items.length === 0 ? (
        <p className="dash-clear">{loading ? <span className="muted">Checking…</span> : <><b className="ok-text">All clear.</b> <span className="muted">Nothing needs you right now.</span></>}</p>
      ) : (
        <ul className="attn-list">
          {items.map((i) => (
            <li key={i.key}>
              <span className={`attn-tone ${i.tone}`} aria-label={i.tone === 'bad' ? 'problem' : i.tone === 'warn' ? 'warning' : 'note'} />
              <span className="attn-what">
                <a className="attn-title" href={i.to}>{i.text}</a>
                {i.links ? (
                  <span className="small attn-links">
                    {i.links.map((l) => <a key={l.to} href={l.to} title={`Logs of ${l.label}`}>{l.label}</a>)}
                  </span>
                ) : <span className="muted small attn-detail">{i.detail}</span>}
              </span>
              <a className="attn-go" href={i.to}>{i.action} →</a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Busiest({ containers, stats }) {
  const cpu = topBy(containers, stats, 'cpu');
  const mem = topBy(containers, stats, 'memUsed');
  const list = (rows, fmt) => (
    <ol className="busy-list">
      {rows.map(({ c, value }) => (
        <li key={c.id}><a href={href('containers', c.name)}>{c.name}</a><span className="num">{fmt(value)}</span></li>
      ))}
    </ol>
  );
  return (
    <section className="panel">
      <div className="panel-head"><h2>Busiest containers</h2><span className="muted small">right now</span></div>
      {!cpu.length ? <p className="muted small">No running containers.</p> : (
        <div className="busy-cols">
          <div><h3 className="busy-h">CPU</h3>{list(cpu, (v) => `${v.toFixed(1)}%`)}</div>
          <div><h3 className="busy-h">Memory</h3>{list(mem, fmtBytes)}</div>
        </div>
      )}
    </section>
  );
}

function Score({ counts }) {
  if (!counts.grade) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Security score</h2>
        <a className="ghost small-btn" href={href('security', 'overview')}>Details</a>
      </div>
      <div className="dash-score">
        <span className={`grade big g-${counts.grade}`}>{counts.grade}</span>
        <span className="dash-score-num"><b className={`${TONE[counts.grade]}-text`}>{counts.score}</b><span className="muted"> / 100, {WORD[counts.grade]}</span></span>
        {counts.gradeLimit && <span className="muted small">held at {counts.gradeLimit.grade} by a critical vulnerability reachable from the network</span>}
        {counts.delta !== 0 && counts.since && (
          <span className="small"><b className={counts.delta > 0 ? 'ok-text' : 'bad-text'}>{counts.delta > 0 ? '+' : ''}{counts.delta}</b><span className="muted"> since {fmtDay(counts.since)}</span></span>
        )}
      </div>
      <Trend history={counts.history} />
    </section>
  );
}

function Projects({ containers }) {
  const { admin } = useAccess();
  const projects = projectStates(containers);
  if (!projects.length) return null;
  return (
    <section className="panel">
      <div className="panel-head"><h2>Compose projects</h2>{admin && <a className="ghost small-btn" href={href('compose')}>All projects</a>}</div>
      <div className="proj-chips">
        {projects.map((p) => (
          <a key={p.name} className={`proj-chip ${p.state}`} href={href(admin ? 'compose' : 'containers')} title={`${p.name}: ${STATE_WORD[p.state]}`}>
            <span className={`proj-dot ${p.state}`} aria-hidden="true" />
            {p.name}<span className="muted small num">{p.running}/{p.total}</span>
          </a>
        ))}
      </div>
    </section>
  );
}

function Recent({ actions }) {
  return (
    <section className="panel">
      <div className="panel-head"><h2>Recent activity</h2><a className="ghost small-btn" href={href('system')}>All activity</a></div>
      {!actions ? <p className="muted small">Loading…</p> : !actions.length ? <p className="muted small">Nothing done yet.</p> : (
        <ul className="recent-list">
          {actions.slice(0, 6).map((a) => (
            <li key={a.id}>
              <span className={`recent-dot ${a.status === 'done' ? 'ok' : ['running', 'queued'].includes(a.status) ? 'run' : 'bad'}`} aria-label={a.status} />
              <span className="tag">{a.kind}</span>
              <span className="recent-what">{a.target}{a.status !== 'done' && <span className="muted small"> · {a.status}</span>}</span>
              <span className="muted small">{ago(a.endedAt || a.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The landing page: the host's figures with short trends, one ranked list of what needs a person,
 * the busiest containers, the security score, compose projects and recent activity. It reuses what
 * the shell already polls; only disk space and activity are fetched here.
 */
export default function DashboardPage({ containers, stats, system, counts, update, series, onUnauthorized }) {
  const [info, setInfo] = useState(null);
  const [actions, setActions] = useState(null);
  const fail = useCallback((e) => { if (e instanceof UnauthorizedError) onUnauthorized?.(); }, [onUnauthorized]);
  const loadInfo = useCallback(() => api.systemInfo().then(setInfo, fail), [fail]);
  const loadActions = useCallback(() => api.securityActions().then((r) => setActions(r.items || []), fail), [fail]);
  usePolling(loadInfo, 60_000);
  usePolling(loadActions, 20_000);

  const disk = info?.disk || null;
  const items = useMemo(
    () => attentionItems({ containers, counts, disk, actions: actions || [], update }),
    [containers, counts, disk, actions, update],
  );
  const totals = useMemo(() => Object.values(stats).reduce((t, s) => ({ cpu: t.cpu + s.cpu, mem: t.mem + s.memUsed }), { cpu: 0, mem: 0 }), [stats]);

  return (
    <>
      {system && (
        <section className="panel strip-panel dash-strip">
          <StatStrip items={[
            { label: 'Running', to: href('containers'), value: <>{system.running}<small> / {system.containers}</small></>, hint: 'containers' },
            { label: 'CPU', value: `${(totals.cpu / system.cpus).toFixed(1)}%`, hint: series.cpu.length > 1 ? <Spark values={series.cpu} label="CPU over the last minutes" /> : `${system.cpus} cores` },
            { label: 'Memory', value: fmtBytes(totals.mem), hint: series.mem.length > 1 ? <Spark values={series.mem} label="Memory over the last minutes" /> : `of ${fmtBytes(system.memTotal)}` },
            disk && {
              label: 'Disk free', to: href('system'), tone: disk.low ? 'bad' : undefined,
              value: disk.free != null ? fmtBytes(disk.free) : '—',
              hint: `Docker uses ${fmtBytes(disk.used)}`,
            },
            counts.grade && {
              label: 'Security', to: href('security', 'overview'), tone: TONE[counts.grade],
              value: <>{counts.score}<small> / 100</small> <span className={`grade g-${counts.grade}`}>{counts.grade}</span></>,
              hint: counts.delta && counts.since ? `${counts.delta > 0 ? '+' : ''}${counts.delta} since ${fmtDay(counts.since)}` : WORD[counts.grade],
            },
            counts.updates != null && {
              label: 'Updates', to: href('security', 'updates'), tone: counts.updates ? 'warn' : undefined,
              value: counts.updates, hint: update?.newVersion ? `+ Captain ${update.newVersion}` : 'images',
            },
          ]} />
        </section>
      )}
      <div className="dash-grid">
        <div className="sys-col">
          <Attention items={items} loading={!actions || !info} />
        </div>
        <div className="sys-col">
          <Busiest containers={containers} stats={stats} />
          <Projects containers={containers} />
          <Score counts={counts} />
          <Recent actions={actions} />
        </div>
      </div>
    </>
  );
}
