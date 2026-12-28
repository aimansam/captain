import { fmtBytes } from '../../api.js';
import { composeHref } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';
import { isActive } from '../../containerState.js';
import Drawer from '../layout/Drawer.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import { Restart, Play, Stop } from '../layout/Icons.jsx';
import { containerMenu } from './ContainerRow.jsx';
import LogView from './LogView.jsx';
import PortChips from './PortChips.jsx';

const BOOT = {
  always: 'always restarts, also after a reboot',
  'unless-stopped': 'restarts after a reboot unless you stopped it',
  'on-failure': 'restarts when it fails',
  no: 'stays stopped after a reboot',
};

function Usage({ c, stat }) {
  const live = c.state === 'running' && stat;
  if (!live) return <p className="muted small">Not running, so there is no CPU, memory or network use to show.</p>;
  const memPct = stat.memLimit ? Math.min((stat.memUsed / stat.memLimit) * 100, 100) : 0;
  return (
    <div className="usage">
      <div><span className="stat-label">CPU</span><b className="num">{stat.cpu.toFixed(1)}%</b>
        <div className="bar"><div style={{ width: `${Math.min(stat.cpu, 100)}%` }} /></div></div>
      <div><span className="stat-label">Memory</span><b className="num">{fmtBytes(stat.memUsed)}</b>
        {stat.memLimit ? <span className="muted small"> of {fmtBytes(stat.memLimit)}</span> : null}
        <div className="bar"><div style={{ width: `${memPct}%` }} /></div></div>
      <div><span className="stat-label">Network</span>
        <span className="num small">↓ {fmtBytes(stat.netRx)} · ↑ {fmtBytes(stat.netTx)}</span></div>
    </div>
  );
}

/** One container's details, over the containers list (#/containers/<name>[/logs]). */
export default function ContainerDrawer({ name, c, stat, tab, busy, readOnly, onTab, onClose, ...handlers }) {
  const { admin } = useAccess();
  if (!c) {
    return (
      <Drawer title={name} onClose={onClose}>
        <p className="muted">There is no container called {name} on this host any more.</p>
      </Drawer>
    );
  }
  const { onAction, onAutoStart, onRisk } = handlers;
  const running = isActive(c);
  const autoStart = c.restart !== 'no';
  const actions = !readOnly && (running ? (
    <>
      <button className="ghost small-btn" disabled={busy || c.self} onClick={() => onAction(c, 'restart')}><Restart /> Restart</button>
      <button className="ghost small-btn danger-text" disabled={busy || c.self} onClick={() => onAction(c, 'stop')}><Stop /> Stop</button>
    </>
  ) : (
    <button className="small-btn" disabled={busy} onClick={() => onAction(c, 'start')}><Play /> Start</button>
  ));

  return (
    <Drawer
      title={c.name}
      subtitle={c.image}
      head={<span className={`dot ${c.state}`} title={c.state} />}
      tabs={[['overview', 'Overview'], ['logs', 'Logs']]}
      tab={tab}
      onTab={onTab}
      onClose={onClose}
      actions={(
        <>
          {actions}
          <RowMenu label={`More actions for ${c.name}`} items={containerMenu(c, { readOnly, admin, ...handlers, onLogs: () => onTab('logs') })} />
        </>
      )}
    >
      {tab === 'logs' ? <LogView container={c} /> : (
        <>
          <dl className="facts">
            <dt>Status</dt>
            <dd><span className={`badge ${c.state}`}>{c.status}</span>{c.self && <span className="tag">this app</span>}</dd>
            <dt>Image</dt>
            <dd><code className="wrap-code">{c.image}</code></dd>
            <dt>Project</dt>
            <dd>
              {c.project
                ? <>{c.project}{admin && <> · <a href={composeHref(c.project)}>compose file</a></>}</>
                : <span className="muted">Standalone container (not part of a compose project)</span>}
            </dd>
            <dt>Start on boot</dt>
            <dd className="boot">
              <button
                role="switch"
                aria-checked={autoStart}
                aria-label={`Start ${c.name} on boot`}
                className={`switch ${autoStart ? 'on' : ''}`}
                disabled={busy || readOnly}
                onClick={() => onAutoStart(c, !autoStart)}
              />
              <span className="muted small">{c.restart}: {BOOT[c.restart] || 'custom restart policy'}</span>
            </dd>
            {c.risk && (
              <>
                <dt>Security</dt>
                <dd>
                  <span className={`risk ${c.risk}`}>{c.risk}</span> config findings ·{' '}
                  <button className="link small" onClick={() => onRisk(c)}>Review them</button>
                </dd>
              </>
            )}
          </dl>

          <h3 className="sd-h">Usage</h3>
          <Usage c={c} stat={stat} />

          <h3 className="sd-h">Ports</h3>
          {c.hostNetwork
            ? <p className="muted small">Uses the host network: it listens on host ports directly, so Docker can’t list them.</p>
            : (c.ports.length || c.internal?.length)
              ? <PortChips ports={c.ports} internal={c.internal || []} running={running} />
              : <p className="muted small">No ports.</p>}
        </>
      )}
    </Drawer>
  );
}
