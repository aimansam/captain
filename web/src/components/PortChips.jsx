import { useState } from 'react';
import PortChip from './PortChip.jsx';

const SHOWN = 4;

export default function PortChips({ ports, running }) {
  const [all, setAll] = useState(false);
  if (!ports.length) return null;
  // Ports you can open in a browser (tcp) first, so the web UI port isn't hidden behind "+N more".
  const ordered = [...ports].sort((a, b) => (a.proto === 'tcp' ? 0 : 1) - (b.proto === 'tcp' ? 0 : 1) || a.host - b.host);
  const shown = all ? ordered : ordered.slice(0, SHOWN);
  return (
    <div className="ports">
      {shown.map((p) => <PortChip key={`${p.bind}|${p.proto}|${p.host}`} p={p} running={running} />)}
      {ports.length > SHOWN && (
        <button className="port more" onClick={() => setAll(!all)}>
          {all ? 'less' : `+${ports.length - SHOWN} more`}
        </button>
      )}
    </div>
  );
}
