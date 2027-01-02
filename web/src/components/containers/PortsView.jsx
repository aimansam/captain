import { useEffect, useMemo, useState } from 'react';
import { External, Lock, Search } from '../layout/Icons.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import Section from '../layout/Section.jsx';
import {
  bindLabel, clashCount, hostLabel, insideLabel, internalLabel, internalTitle, portEntries, portMatches, portTitle,
  portUrl, withProto,
} from '../../ports.js';

const CLASH_TIP = 'Two containers can’t publish the same host port at once: whichever starts second fails.';

const matches = (c, q) =>
  c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || (c.project || '').toLowerCase().includes(q);

// Keeps the dot with the word after it when the line wraps.
const NBSP = '\u00a0';

/** The container cell: state, name (a button that opens its drawer) and project; then `children`. */
function Who({ c, running, onShow, children }) {
  return (
    <div className="who">
      <span className={`dot ${['running', 'paused', 'restarting'].includes(c.state) ? c.state : ''}`} title={c.state} />
      <div>
        <button className="link pt-name" onClick={() => onShow(c.name)}>{c.name}</button>
        {c.project && !c.name.startsWith(c.project) && <span className="muted small"> ·{NBSP}{c.project}</span>}
        {!running && <span className="muted small"> ·{NBSP}stopped</span>}
        {children}
      </div>
    </div>
  );
}

// Clicking anywhere on a row opens the container's drawer, as its name button does for the
// keyboard; links inside it (the open port) keep their own behaviour.
const rowClick = (name, onShow) => (e) => { if (!e.target.closest('a, button')) onShow(name); };

export default function PortsView({ containers, onShow, filter: linkedFilter }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(linkedFilter || 'all');
  // A link such as #/ports/conflicts opens one filter.
  useEffect(() => { if (linkedFilter) setFilter(linkedFilter); }, [linkedFilter]);

  const entries = useMemo(() => portEntries(containers), [containers]);

  // Ports a container listens on that aren't open on the host: reachable only from other containers.
  const internalOnly = useMemo(() => containers
    .flatMap((c) => (c.internal || []).filter((i) => !i.published).map((i) => ({ c, i, running: c.state === 'running' })))
    .sort((a, b) => a.i.port - b.i.port || a.c.name.localeCompare(b.c.name)), [containers]);

  const q = query.trim().toLowerCase();
  const number = /^:?(\d{1,5})(?:\/(tcp|udp|sctp))?$/.exec(q);
  const inFilter = (e) => filter === 'all'
    || (filter === 'network' && e.p.bind !== 'local')
    || (filter === 'local' && e.p.bind === 'local')
    || (filter === 'conflicts' && e.clashes.length > 0);
  const visible = entries.filter((e) => inFilter(e) && (!q || portMatches([e.p], q) || matches(e.c, q)));
  const visibleInternal = filter !== 'all' ? [] : internalOnly.filter(({ c, i }) => !q || portMatches([], q, [i]) || matches(c, q));

  const hostTaken = number && entries.some(({ p }) =>
    (!number[2] || p.proto === number[2]) && Number(number[1]) >= p.host && Number(number[1]) <= p.hostEnd);
  const hostNetwork = containers.filter((c) => c.hostNetwork);
  const users = new Set(entries.map((e) => e.c.id)).size;
  const open = entries.filter((e) => e.p.bind !== 'local').length;
  const clashing = clashCount(entries);
  const n = {
    all: entries.length, network: open, local: entries.length - open, conflicts: entries.filter((e) => e.clashes.length).length,
  };

  return (
    <div className="ports-view">
      {clashing > 0 && filter !== 'conflicts' && (
        <p className="banner warn-banner">
          {clashing} {clashing === 1 ? 'port is' : 'ports are'} wanted by more than one container. Only one of them can run with it at a time.{' '}
          <button className="link" onClick={() => setFilter('conflicts')}>Show them</button>
        </p>
      )}

      <div className="toolbar">
        <label className="search">
          <Search />
          <input placeholder="Port number, container, image or project" aria-label="Search ports" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <FilterChips label="Reachable from" value={filter} onChange={setFilter}
          items={[
            ['all', 'All', n.all],
            ['network', 'All networks', n.network],
            ['local', 'This machine only', n.local],
            ...(n.conflicts ? [['conflicts', 'Conflicts', n.conflicts, 'warn']] : []),
          ]} />
      </div>

      {number && !hostTaken && (
        <p className="free-port">
          Port <b>{number[1]}</b>{number[2] ? `/${number[2]}` : ''} isn&apos;t published by any container.
          {hostNetwork.length > 0 && ' A host-network container (below) or another program on the host could still be using it.'}
        </p>
      )}

      <Section
        title="Open ports" count={visible.length}
        hint={`Published on the host by ${users} ${users === 1 ? 'container' : 'containers'}. Other machines can reach those open to all networks.`}
      >
        <table className="tbl ports-tbl">
          <thead>
            <tr><th>Open port</th><th>Container</th><th>Internal port</th><th>Reachable from</th></tr>
          </thead>
          <tbody>
            {visible.map(({ c, p, running, clashes }) => {
              const url = running ? portUrl(p) : null;
              const label = withProto(hostLabel(p), p.proto);
              return (
                <tr key={`${c.id}|${p.bind}|${p.proto}|${p.host}`} onClick={rowClick(c.name, onShow)} className={`pt-row ${running ? '' : 'idle'}`}>
                  <td className="num">
                    {url
                      ? <a className="host-port" href={url} target="_blank" rel="noreferrer" title={`${portTitle(p)} Click to open.`}>{label} <External /></a>
                      : <span className="host-port" title={portTitle(p, running)}>{label}</span>}
                  </td>
                  <td>
                    <Who c={c} running={running} onShow={onShow}>
                      {clashes.length > 0 && (
                        <span className="tag warn-tag" title={`${CLASH_TIP} Also wanted by ${clashes.map((x) => x.name).join(', ')}.`}>
                          also {clashes.map((x) => x.name).join(', ')}
                        </span>
                      )}
                      <span className="pt-more">{bindLabel(p)}{withProto(insideLabel(p), p.proto) !== label && `, ${withProto(insideLabel(p), p.proto)} inside`}</span>
                    </Who>
                  </td>
                  <td className="num muted">{withProto(insideLabel(p), p.proto)}</td>
                  <td>{p.bind === 'local' ? <span className="inline"><Lock /> {bindLabel(p)}</span> : bindLabel(p)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && <p className="empty">No open ports match.</p>}
      </Section>

      {visibleInternal.length > 0 && (
        <Section
          title="Internal only" count={visibleInternal.length}
          hint="Ports containers listen on but don’t open on the host. Only other containers on the same Docker network can reach them."
        >
          <table className="tbl ports-tbl">
            <thead><tr><th>Internal port</th><th>Container</th></tr></thead>
            <tbody>
              {visibleInternal.map(({ c, i, running }) => (
                <tr key={`${c.id}|${i.proto}|${i.port}`} onClick={rowClick(c.name, onShow)} className={`pt-row ${running ? '' : 'idle'}`}>
                  <td className="num"><span className="host-port internal-port" title={internalTitle(i)}>{withProto(internalLabel(i), i.proto)}</span></td>
                  <td><Who c={c} running={running} onShow={onShow} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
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
