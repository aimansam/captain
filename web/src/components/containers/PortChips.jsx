import { useState } from 'react';
import PortChip from './PortChip.jsx';
import { internalLabel, internalTitle } from '../../ports.js';

const SHOWN = 4;

// Two labelled groups: Open (published on the host, clickable) and Internal (what the container
// listens on inside Docker; the ones that aren't open are reachable only from other containers).
export default function PortChips({ ports, internal = [], running }) {
  const [all, setAll] = useState(false);
  if (!ports.length && !internal.length) return null;
  // Ports you can open in a browser (tcp) first, so the web UI port isn't hidden behind "+N more".
  const tcpFirst = (a, b) => (a.proto === 'tcp' ? 0 : 1) - (b.proto === 'tcp' ? 0 : 1);
  const open = [...ports].sort((a, b) => tcpFirst(a, b) || a.host - b.host);
  const inside = [...internal].sort((a, b) => tcpFirst(a, b) || a.port - b.port);
  const cut = (list) => (all ? list : list.slice(0, SHOWN));
  const hidden = Math.max(open.length - SHOWN, 0) + Math.max(internal.length - SHOWN, 0);

  return (
    <div className="port-groups">
      <div className="port-line">
        <span className="port-kind" title="Published on the host: reachable from outside Docker">Open</span>
        <div className="ports">
          {open.length
            ? cut(open).map((p) => <PortChip key={`${p.bind}|${p.proto}|${p.host}`} p={p} running={running} />)
            : <span className="port-none">none</span>}
        </div>
      </div>
      {internal.length > 0 && (
        <div className="port-line">
          <span className="port-kind" title="What the container listens on inside Docker">Internal</span>
          <div className="ports">
            {cut(inside).map((i) => (
              <span key={`${i.proto}|${i.port}`} className={`port internal${i.published ? '' : ' only'}`} title={internalTitle(i, ports)}>
                {internalLabel(i)}
                {i.proto !== 'tcp' && <span className="proto">{i.proto}</span>}
              </span>
            ))}
          </div>
        </div>
      )}
      {hidden > 0 && (
        <button className="port more indent" onClick={() => setAll(!all)}>{all ? 'show less' : `+${hidden} more`}</button>
      )}
    </div>
  );
}
