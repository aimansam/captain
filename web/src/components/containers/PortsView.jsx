import { useMemo, useState } from 'react';
import { External, Lock, Search } from '../layout/Icons.jsx';
import { bindLabel, clash, hostLabel, insideLabel, internalLabel, internalTitle, portMatches, portTitle, portUrl } from '../../ports.js';

const FILTERS = [['all', 'All'], ['network', 'All networks'], ['local', 'This machine only']];

export default function PortsView({ containers, onShow }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');

  // One entry per published port, with any other container that wants the same host port.
  const entries = useMemo(() => {
    const list = containers.flatMap((c) => c.ports.map((p) => ({ c, p, running: c.state === 'running' })));
    for (const e of list) {
      e.clashes = list.filter((o) => o.c.id !== e.c.id && clash(e.p, o.p)).map((o) => o.c);
    }
    return list.sort((a, b) => a.p.host - b.p.host || a.p.proto.localeCompare(b.p.proto) || a.c.name.localeCompare(b.c.name));
  }, [containers]);

  const q = query.trim().toLowerCase();
  const number = /^:?(\d{1,5})(?:\/(tcp|udp|sctp))?$/.exec(q);
  const visible = entries.filter(({ c, p }) =>
    (filter === 'all' || (filter === 'network' ? p.bind !== 'local' : p.bind === 'local'))
    && (!q || portMatches([p], q) || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q)
      || (c.project || '').toLowerCase().includes(q)));

  // Ports a container listens on that aren't open on the host: reachable only from other containers.
  const internalOnly = useMemo(() => containers
    .flatMap((c) => (c.internal || []).filter((i) => !i.published).map((i) => ({ c, i, running: c.state === 'running' })))
    .sort((a, b) => a.i.port - b.i.port || a.c.name.localeCompare(b.c.name)), [containers]);
  const visibleInternal = filter !== 'all' ? [] : internalOnly.filter(({ c, i }) =>
    !q || portMatches([], q, [i]) || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q)
      || (c.project || '').toLowerCase().includes(q));

  const hostTaken = number && entries.some(({ p }) =>
    (!number[2] || p.proto === number[2]) && Number(number[1]) >= p.host && Number(number[1]) <= p.hostEnd);
  const hostNetwork = containers.filter((c) => c.hostNetwork);
  const users = new Set(entries.map((e) => e.c.id)).size;
  const open = entries.filter((e) => e.p.bind !== 'local').length;
  const clashing = new Set(entries.filter((e) => e.clashes.length).map((e) => `${e.p.proto}|${e.p.host}`)).size;

  return (
    <div className="ports-view">
      <div className="toolbar">
        <label className="search">
          <Search />
          <input placeholder="Port number, container, image or project" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="seg plain">
          {FILTERS.map(([key, label]) => (
            <button key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{label}</button>
          ))}
        </div>
      </div>

      <p className="muted small ports-summary">
        {entries.length} open {entries.length === 1 ? 'port' : 'ports'} across {users} {users === 1 ? 'container' : 'containers'}
        {' · '}{open} reachable from all networks
        {' · '}{internalOnly.length} internal only
        {clashing > 0 && <span className="warn-text"> · {clashing} {clashing === 1 ? 'port is' : 'ports are'} wanted by more than one container</span>}
      </p>

      {number && !hostTaken && (
        <p className="free-port">
          Port <b>{number[1]}</b>{number[2] ? `/${number[2]}` : ''} isn&apos;t published by any container.
          {hostNetwork.length > 0 && ' A host-network container (below) or another program on the host could still be using it.'}
        </p>
      )}

      <div className="panel flush">
        <table className="tbl ports-tbl">
          <thead>
            <tr>
              <th>Open port</th><th>Container</th><th>Internal port</th><th>Protocol</th><th>Reachable from</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ c, p, running, clashes }) => {
              const url = running ? portUrl(p) : null;
              return (
                <tr key={`${c.id}|${p.bind}|${p.proto}|${p.host}`} className={running ? '' : 'idle'}>
                  <td className="num">
                    {url
                      ? <a className="host-port" href={url} target="_blank" rel="noreferrer" title={`${portTitle(p)} Click to open.`}>{hostLabel(p)} <External /></a>
                      : <span className="host-port" title={portTitle(p, running)}>{hostLabel(p)}</span>}
                  </td>
                  <td>
                    <span className={`dot ${c.state}`} title={c.state} />
                    <button className="link" onClick={() => onShow(c.name)} title="Show in Containers">{c.name}</button>
                    {c.project && !c.name.startsWith(c.project) && <span className="muted small project" title={c.project}>· {c.project}</span>}
                    {!running && <span className="muted small"> (stopped)</span>}
                    {clashes.length > 0 && (
                      <div className="warn-text small clash" title="Two containers can't publish the same host port at once: whichever starts second fails.">
                        Also wanted by {clashes.map((x) => x.name).join(', ')}
                      </div>
                    )}
                  </td>
                  <td className="num muted">{insideLabel(p)}</td>
                  <td>{p.proto === 'tcp' ? <span className="muted">tcp</span> : <span className="proto">{p.proto}</span>}</td>
                  <td>{p.bind === 'local' ? <span className="inline"><Lock /> {bindLabel(p)}</span> : bindLabel(p)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && <p className="empty">No open ports match.</p>}
      </div>

      {visibleInternal.length > 0 && (
        <>
          <h2 className="ports-section">Internal only</h2>
          <p className="muted small ports-summary">
            Ports containers listen on but don&apos;t open on the host. Only other containers on the same Docker network can reach them.
          </p>
          <div className="panel flush">
            <table className="tbl ports-tbl">
              <thead><tr><th>Internal port</th><th>Container</th><th>Protocol</th></tr></thead>
              <tbody>
                {visibleInternal.map(({ c, i, running }) => (
                  <tr key={`${c.id}|${i.proto}|${i.port}`} className={running ? '' : 'idle'}>
                    <td className="num"><span className="host-port internal-port" title={internalTitle(i)}>{internalLabel(i)}</span></td>
                    <td>
                      <span className={`dot ${c.state}`} title={c.state} />
                      <button className="link" onClick={() => onShow(c.name)} title="Show in Containers">{c.name}</button>
                      {c.project && !c.name.startsWith(c.project) && <span className="muted small project" title={c.project}>· {c.project}</span>}
                      {!running && <span className="muted small"> (stopped)</span>}
                    </td>
                    <td>{i.proto === 'tcp' ? <span className="muted">tcp</span> : <span className="proto">{i.proto}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {hostNetwork.length > 0 && (
        <p className="muted small">
          Using the host network, so their ports aren&apos;t listed:{' '}
          {hostNetwork.map((c, i) => (
            <span key={c.id}>{i > 0 && ', '}<button className="link" onClick={() => onShow(c.name)}>{c.name}</button></span>
          ))}
          . They listen on host ports directly.
        </p>
      )}
    </div>
  );
}
