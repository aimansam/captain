import { fmtBytes } from '../../api.js';
import { Logs, Play, Restart, Shield, Stop } from '../layout/Icons.jsx';
import PortChips from './PortChips.jsx';

export default function ContainerRow({ c, stat, busy, onAction, onLogs, onAutoStart, onRisk, readOnly }) {
  const autoStart = c.restart !== 'no';
  const running = c.state === 'running';
  const live = running && stat;
  const memPct = live && stat.memLimit ? Math.min((stat.memUsed / stat.memLimit) * 100, 100) : 0;
  const cpuPct = live ? Math.min(stat.cpu, 100) : 0;

  return (
    <div className={`row ${busy ? 'busy' : ''}`}>
      <div className="cell name">
        <span className={`dot ${c.state}`} title={c.state} />
        <div className="name-text">
          <div className="title">
            {c.name}
            {c.self && <span className="tag">this app</span>}
            {c.risk && (
              <button className={`risk ${c.risk}`} title={`${c.risk} security findings. Click to review.`} onClick={() => onRisk(c)}>
                <Shield /> {c.risk}
              </button>
            )}
          </div>
          <div className="sub" title={c.image}>{c.image}</div>
          <PortChips ports={c.ports} internal={c.internal || []} running={running} />
          {c.hostNetwork && <div className="port-groups"><span className="port idle" title="Uses the host network: it listens on host ports directly, so Docker can't list them.">host network</span></div>}
        </div>
      </div>

      <div className="cell status"><span className={`badge ${c.state}`}>{c.status}</span></div>

      <div className="cell meter" data-label="CPU">
        <span className="num">{live ? `${stat.cpu.toFixed(1)}%` : '—'}</span>
        <div className="bar"><div style={{ width: `${cpuPct}%` }} /></div>
      </div>

      <div className="cell meter" data-label="Memory">
        <span className="num">{live ? fmtBytes(stat.memUsed) : '—'}</span>
        <div className="bar"><div style={{ width: `${memPct}%` }} /></div>
      </div>

      <div className="cell net" data-label="Network">
        {live ? (
          <>
            <span>↓ {fmtBytes(stat.netRx)}</span>
            <span>↑ {fmtBytes(stat.netTx)}</span>
          </>
        ) : '—'}
      </div>

      <div className="cell auto" data-label="Auto-start">
        <button
          role="switch"
          aria-checked={autoStart}
          aria-label={`Auto-start ${c.name}`}
          className={`switch ${autoStart ? 'on' : ''}`}
          title={autoStart
            ? `Starts automatically after reboot (${c.restart}). Click to turn off.`
            : 'Will stay stopped after reboot. Click to start automatically.'}
          disabled={busy || readOnly}
          onClick={() => onAutoStart(c, !autoStart)}
        />
      </div>

      <div className="cell actions">
        {readOnly ? null : running ? (
          <>
            <button className="icon" title="Restart" aria-label={`Restart ${c.name}`} disabled={busy || c.self} onClick={() => onAction(c, 'restart')}><Restart /></button>
            <button className="icon danger" title="Stop" aria-label={`Stop ${c.name}`} disabled={busy || c.self} onClick={() => onAction(c, 'stop')}><Stop /></button>
          </>
        ) : (
          <button className="icon ok" title="Start" aria-label={`Start ${c.name}`} disabled={busy} onClick={() => onAction(c, 'start')}><Play /></button>
        )}
        <button className="icon" title="Logs" aria-label={`Logs for ${c.name}`} onClick={() => onLogs(c)}><Logs /></button>
      </div>
    </div>
  );
}
