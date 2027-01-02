import { useCallback, useMemo, useState } from 'react';
import { ago, api, fmtBytes, UnauthorizedError } from '../../api.js';
import { attentionItems, projectStates, sparkPoints, topBy } from '../../dashboard.js';
import { useAccess } from '../../hooks/useAccess.js';
import { usePolling } from '../../hooks/usePolling.js';
import { href } from '../../router.js';
import { Trend } from '../security/SecurityOverview.jsx';

const RING = { A: 'text-ok-fill', B: 'text-ok-fill', C: 'text-warn-fill', D: 'text-bad-fill', F: 'text-bad-fill' };
const WORD = { A: 'Strong', B: 'Good', C: 'Fair', D: 'Weak', F: 'Poor' };
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const STATE_WORD = { up: 'all running', partial: 'partly running', down: 'stopped' };
const CARD = 'rounded-box bg-card shadow-card';

/** The last 10 minutes as a filled line, as wide as its tile. Starts at 0, with room over the top. */
function Area({ values, label }) {
  const pts = sparkPoints(values, 300, 54, 0, 1.7);
  if (!pts) return <div className="area" />;
  return (
    <svg className="area" viewBox="0 -2 300 58" preserveAspectRatio="none" role="img" aria-label={label}>
      <polygon points={`0,56 ${pts} 300,56`} />
      <polyline points={pts} />
    </svg>
  );
}

/** One figure of the host: its name, the number, and at most a line or a chart under it. */
function Tile({ label, value, of, hint, to, tone = '', className = '', children }) {
  const Tag = to ? 'a' : 'div';
  return (
    <Tag href={to} className={`tile flex min-w-0 flex-col overflow-hidden text-body no-underline ${CARD} ${to ? 'transition-colors hover:bg-raised' : ''} ${className}`}>
      <span className="px-4 pt-3.5 text-sm text-quiet">{label}</span>
      <span className={`px-4 text-2xl leading-tight font-semibold tracking-tight tabular-nums ${tone}`}>
        {value}{of && <span className="text-base font-normal tracking-normal whitespace-nowrap text-quiet max-sm:text-sm"> {of}</span>}
      </span>
      {hint && <span className="px-4 pt-1 pb-3.5 text-sm text-pretty text-quiet">{hint}</span>}
      {children}
    </Tag>
  );
}

/** A circle filled as far as `value` of 100. */
function Ring({ value, className }) {
  return (
    <svg viewBox="0 0 100 100" className="size-34 -rotate-90" fill="none" strokeWidth="8" aria-hidden="true">
      <circle cx="50" cy="50" r="45" className="stroke-idle" />
      {value > 0 && <circle cx="50" cy="50" r="45" pathLength="100" strokeDasharray={`${value} 100`} strokeLinecap="round" className={className} stroke="currentColor" />}
    </svg>
  );
}

function Score({ counts, className }) {
  if (!counts.grade) return null;
  return (
    <a href={href('security', 'overview')} className={`score-tile flex items-center gap-5 p-5 text-body no-underline transition-colors hover:bg-raised ${CARD} ${className}`}>
      <span className="relative grid flex-none place-items-center" role="img" aria-label={`Security score ${counts.score} of 100, grade ${counts.grade}`}>
        <Ring value={counts.score} className={RING[counts.grade]} />
        <span className="absolute text-center">
          <b className="block text-[2.6rem] leading-none font-bold tracking-tight tabular-nums">{counts.score}</b>
          <span className="text-sm text-quiet">of 100</span>
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-quiet">Security score</span>
        <span className="block text-2xl leading-tight font-semibold tracking-tight">{WORD[counts.grade]}, grade {counts.grade}</span>
        {counts.delta !== 0 && counts.since && (
          <span className="block pt-0.5 text-sm text-quiet"><b className={`font-semibold ${counts.delta > 0 ? 'text-ok' : 'text-bad'}`}>{counts.delta > 0 ? '+' : ''}{counts.delta}</b> since {fmtDay(counts.since)}</span>
        )}
        <span className="mt-3 block max-w-60"><Trend history={counts.history} /></span>
      </span>
    </a>
  );
}

const URGENCY = [
  ['bad', 'Now', 'bg-bad-fill'],
  ['warn', 'Soon', 'bg-warn-fill'],
  ['info', 'When you have time', 'bg-quiet/40'],
];

/** What needs a person, in three groups by how urgent it is. */
function Attention({ items, loading }) {
  return (
    <section className={`dash-attention py-2 ${CARD}`}>
      <div className="flex items-baseline gap-2.5 px-5 pt-3 pb-1">
        <h2 className="text-lg">Needs attention</h2>
        {items.length > 0 && <span className="text-sm text-quiet tabular-nums">{items.length}</span>}
      </div>
      {items.length === 0 && (
        <p className="m-0 px-5 pt-1 pb-4">{loading ? <span className="muted">Checking…</span> : <><b className="ok-text">All clear.</b> <span className="muted">Nothing needs you right now.</span></>}</p>
      )}
      {URGENCY.map(([tone, title, dot]) => {
        const list = items.filter((i) => i.tone === tone);
        if (!list.length) return null;
        return (
          <div key={tone} className="pt-2 pb-1">
            <h3 className="m-0 px-5 pb-0.5 text-sm font-medium text-quiet">{title}</h3>
            <ul className="attn-list m-0 list-none px-2">
              {list.map((i) => (
                <li key={i.key} className="group flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-raised">
                  <span className={`size-2 flex-none rounded-full ${dot}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 leading-snug">
                    <a className="attn-title font-semibold text-body no-underline hover:text-accent hover:underline" href={i.to}>{i.text}</a>
                    {i.links ? (
                      <span className="flex flex-wrap gap-x-3 text-sm">
                        {i.links.map((l) => <a key={l.to} className="text-quiet no-underline hover:text-accent hover:underline" href={l.to} title={`Logs of ${l.label}`}>{l.label}</a>)}
                      </span>
                    ) : <span className="block truncate text-sm text-quiet">{i.detail}</span>}
                  </span>
                  <a className="attn-go flex-none rounded-md bg-idle px-2.5 py-1 text-sm font-medium whitespace-nowrap text-body no-underline group-hover:bg-primary group-hover:text-primary-content" href={i.to}>{i.action}</a>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

const BUSY = [['cpu', 'CPU', (v) => `${v.toFixed(1)}%`], ['memUsed', 'Memory', fmtBytes]];

/** The containers using the most of one thing, each with a bar against the busiest. */
function Busiest({ containers, stats, by, title, fmt }) {
  const rows = topBy(containers, stats, by, 10);
  const most = rows[0]?.value || 0;
  return (
    <section className={`p-5 ${CARD}`}>
      <h2 className="text-lg">{title}</h2>
      <p className="mt-0 mb-3 text-sm text-quiet">Busiest containers right now</p>
      {!rows.length ? <p className="muted small">No running containers.</p> : (
        <ol className="busy-list m-0 grid list-none gap-2.5 p-0">
          {rows.map(({ c, value }) => (
            <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_minmax(2.5rem,35%)_5.5rem] items-center gap-3">
              <a className="truncate text-body no-underline hover:text-accent" href={href('containers', c.name)}>{c.name}</a>
              <span className="h-1.5 overflow-hidden rounded-full bg-idle" aria-hidden="true"><i className="block h-full rounded-full bg-accent" style={{ width: `${most ? (value / most) * 100 : 0}%` }} /></span>
              <span className="text-right whitespace-nowrap tabular-nums">{fmt(value)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Projects({ containers }) {
  const { admin } = useAccess();
  const projects = projectStates(containers);
  if (!projects.length) return null;
  return (
    <section className={`p-5 ${CARD}`}>
      <div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-lg">Compose projects</h2>{admin && <a className="text-sm font-medium text-accent no-underline hover:underline" href={href('compose')}>All projects</a>}</div>
      <div className="proj-chips flex flex-wrap gap-2">
        {projects.map((p) => (
          <a key={p.name} className="inline-flex items-center gap-2 rounded-lg bg-idle px-3 py-1.5 text-body no-underline hover:bg-raised" href={href(admin ? 'compose' : 'containers')} title={`${p.name}: ${STATE_WORD[p.state]}`}>
            <span className={`size-2 rounded-full ${DOT[p.state]}`} aria-hidden="true" />
            {p.name}<span className="text-sm text-quiet tabular-nums">{p.running}/{p.total}</span>
          </a>
        ))}
      </div>
    </section>
  );
}

const DOT = { up: 'bg-ok-fill', partial: 'bg-warn-fill', down: 'bg-quiet/40' };

function Recent({ actions }) {
  return (
    <section className={`p-5 ${CARD}`}>
      <div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-lg">Recent activity</h2><a className="text-sm font-medium text-accent no-underline hover:underline" href={href('system', 'activity')}>All activity</a></div>
      {!actions ? <p className="muted small">Loading…</p> : !actions.length ? <p className="muted small">Nothing done yet.</p> : (
        <ul className="recent-list m-0 list-none p-0">
          {actions.slice(0, 6).map((a) => {
            const running = ['running', 'queued'].includes(a.status);
            return (
              <li key={a.id} className="flex items-baseline gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="inline-block text-quiet first-letter:uppercase">{a.kind.replaceAll('-', ' ')}</span> <span className="font-medium">{a.target}</span>
                  {a.status !== 'done' && <span className={`text-sm ${running ? 'text-accent' : 'text-bad'}`}> · {a.status}</span>}
                </span>
                <span className="text-sm whitespace-nowrap text-quiet">{ago(a.endedAt || a.at)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * The landing page: the security score and the host's figures over two tabs. Overview is what needs
 * a person, by urgency, and recent activity; Resources is the busiest
 * containers and the compose projects. It reuses what the shell already polls; only disk space and
 * activity are fetched here.
 */
export default function DashboardPage({ tab, containers, stats, system, counts, update, series, onUnauthorized }) {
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
        <div className="dash-strip mb-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)]">
          <Score counts={counts} />
          <div className={`grid grid-cols-2 gap-4 sm:grid-cols-6 ${counts.grade ? '' : 'xl:col-span-2'}`}>
            <Tile className="sm:col-span-3" label="CPU" value={`${(totals.cpu / system.cpus).toFixed(1)}%`} of={`of ${system.cpus} cores`}>
              <div className="mt-auto pt-2"><Area values={series.cpu} label="CPU over the last minutes" /></div>
            </Tile>
            <Tile className="sm:col-span-3" label="Memory" value={fmtBytes(totals.mem)} of={`of ${fmtBytes(system.memTotal)}`}>
              <div className="mt-auto pt-2"><Area values={series.mem} label="Memory over the last minutes" /></div>
            </Tile>
            <Tile className="sm:col-span-2" label="Running" to={href('containers')} value={system.running} of={`of ${system.containers}`} hint="containers" />
            <Tile className="sm:col-span-2" label="Disk free" to={href('system')} tone={disk?.low ? 'text-bad' : ''}
              value={disk?.free != null ? fmtBytes(disk.free) : '—'} hint={disk ? `Docker uses ${fmtBytes(disk.used)}` : 'checking…'} />
            {counts.updates != null && (
              <Tile className="max-sm:col-span-2 sm:col-span-2" label="Updates" to={href('security', 'updates')} value={counts.updates} of={counts.updates === 1 ? 'image' : 'images'}
                hint={counts.updateCoverage || 'none checked'} />
            )}
          </div>
        </div>
      )}
      {tab === 'resources' ? (
        <div className="dash-grid grid grid-cols-1 gap-4 lg:grid-cols-2">
          {BUSY.map(([by, title, fmt]) => <Busiest key={by} containers={containers} stats={stats} by={by} title={title} fmt={fmt} />)}
          <div className="lg:col-span-2"><Projects containers={containers} /></div>
        </div>
      ) : (
        <div className="dash-grid grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
          <Attention items={items} loading={!actions || !info} />
          <Recent actions={actions} />
        </div>
      )}
    </>
  );
}
