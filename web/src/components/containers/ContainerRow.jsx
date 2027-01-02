import { fmtBytes } from '../../api.js';
import { composeHref } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import { isActive } from '../../containerState.js';
import { statusWords } from '../../dashboard.js';
import { Logs, Play, Restart, Shield } from '../layout/Icons.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import PortChip from './PortChip.jsx';

const SHOWN = 2;
// Ports you can open in a browser (tcp) first, so the web UI port isn't hidden behind "+N".
const tcpFirst = (a, b) => (a.proto === 'tcp' ? 0 : 1) - (b.proto === 'tcp' ? 0 : 1) || a.host - b.host;

/** The published ports, two at most; the rest, and the internal ones, are in the drawer. */
export function OpenPorts({ c }) {
  const running = c.state === 'running';
  if (c.hostNetwork) {
    return <span className="port idle" title="Uses the host network: it listens on host ports directly, so Docker can't list them.">host network</span>;
  }
  const open = [...c.ports].sort(tcpFirst);
  if (!open.length) {
    return <span className="port-none" title="Nothing is published on the host">{c.internal?.length ? 'internal only' : '—'}</span>;
  }
  const rest = open.slice(SHOWN);
  return (
    <div className="ports">
      {open.slice(0, SHOWN).map((p) => <PortChip key={`${p.bind}|${p.proto}|${p.host}`} p={p} running={running} />)}
      {rest.length > 0 && (
        <span className="port more" title={rest.map((p) => `${p.host}${p.proto === 'tcp' ? '' : `/${p.proto}`}`).join(', ')}>
          +{rest.length}
        </span>
      )}
    </div>
  );
}

/** Plain words while all is well; a colour only for what needs a person. */
function Status({ state, title }) {
  const tone = { bad: 'text-bad', warn: 'text-warn' }[state.tone];
  return (
    <span className="block leading-snug" title={title}>
      <span className={tone ? `font-semibold ${tone}` : 'text-quiet'}>{state.text}</span>
      {state.detail && <span className="block truncate text-sm text-quiet">{state.detail}</span>}
    </span>
  );
}

export function Meter({ label, value, pct, className = '' }) {
  return (
    <div className={`cell meter ${className}`} data-label={label}>
      <span className="num">{value}</span>
      <div className={`bar ${pct >= 95 ? 'bad' : pct >= 80 ? 'warn' : ''}`}><div style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/** What can be done to a container, for its ⋯ menu (and the drawer's). */
export function containerMenu(c, { readOnly, admin, onOpen, onLogs, onAction, onAutoStart, onRisk }) {
  // Restarting and paused containers get Stop too: a crash loop goes on until it is stopped.
  const running = isActive(c);
  const autoStart = c.restart !== 'no';
  return [
    onOpen && { label: 'Details', onSelect: () => onOpen(c) },
    { label: 'Logs', onSelect: () => onLogs(c) },
    !readOnly && running && { label: 'Restart', disabled: c.self, title: c.self ? 'Captain can’t restart itself' : undefined, onSelect: () => onAction(c, 'restart') },
    !readOnly && running && { label: 'Stop', danger: true, disabled: c.self, title: c.self ? 'Captain can’t stop itself' : undefined, onSelect: () => onAction(c, 'stop') },
    !readOnly && !running && { label: 'Start', onSelect: () => onAction(c, 'start') },
    !readOnly && { label: autoStart ? 'Don’t start on boot' : 'Start on boot', onSelect: () => onAutoStart(c, !autoStart) },
    c.risk && { label: 'Security findings', onSelect: () => onRisk(c) },
    admin && c.project && { label: 'Compose file', href: composeHref(c.project) },
  ];
}

export default function ContainerRow({ c, stat, busy, readOnly, ...handlers }) {
  const { onOpen, onAction, onLogs, onRisk } = handlers;
  const { admin } = useAccess();
  const running = isActive(c);
  const live = c.state === 'running' && stat;
  const memPct = live && stat.memLimit ? Math.min((stat.memUsed / stat.memLimit) * 100, 100) : 0;
  const cpuPct = live ? Math.min(stat.cpu, 100) : 0;
  // A click anywhere on the row opens the drawer, except on its own links and buttons.
  const state = statusWords(c);
  const open = (e) => { if (!e.target.closest('a, button')) onOpen(c); };

  return (
    <div className={`crow ${busy ? 'busy' : ''}`} onClick={open}>
      <span className={`dot ${state.tone || c.state}`} title={c.state} />
      <div className="cell name">
        <div className="title">
          <button className="link name-btn" onClick={() => onOpen(c)}>{c.name}</button>
          {c.self && <span className="tag">this app</span>}
          {c.risk && (
            <button className={`risk ${c.risk}`} title={`${c.risk} security findings. Click to review.`} onClick={() => onRisk(c)}>
              <Shield /> {c.risk}
            </button>
          )}
        </div>
        <div className="sub" title={c.image}>{c.image}</div>
      </div>
      <div className="cell ports-cell"><OpenPorts c={c} /></div>
      <div className="cell status"><Status state={state} title={c.status} /></div>
      <Meter className="cpu" label="CPU" value={live ? `${stat.cpu.toFixed(1)}%` : '—'} pct={cpuPct} />
      <Meter className="mem" label="Memory" value={live ? fmtBytes(stat.memUsed) : '—'} pct={memPct} />
      <div className="cell actions">
        <span className="quick">
          {!readOnly && running && (
            <button className="btn btn-icon" title="Restart" aria-label={`Restart ${c.name}`} disabled={busy || c.self} onClick={() => onAction(c, 'restart')}><Restart /></button>
          )}
          {!readOnly && !running && (
            <button className="btn btn-icon ok" title="Start" aria-label={`Start ${c.name}`} disabled={busy} onClick={() => onAction(c, 'start')}><Play /></button>
          )}
          <button className="btn btn-icon" title="Logs" aria-label={`Logs for ${c.name}`} onClick={() => onLogs(c)}><Logs /></button>
        </span>
        <RowMenu label={`More actions for ${c.name}`} items={containerMenu(c, { readOnly, admin, ...handlers })} />
      </div>
    </div>
  );
}
