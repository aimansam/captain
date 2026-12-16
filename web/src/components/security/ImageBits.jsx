const SHORT = { critical: 'C', high: 'H', medium: 'M', low: 'L' };

export function SevDot({ severity }) {
  const s = severity.toLowerCase();
  return <span className={`sev ${s === 'critical' ? 'high' : s}`}>{s}</span>;
}

export function Counts({ counts }) {
  if (!counts) return <span className="muted">–</span>;
  return (
    <span className="counts">
      {Object.keys(SHORT).map((k) => (
        <span key={k} className={`cve-chip ${k} ${counts[k] ? '' : 'zero'}`} title={`${counts[k]} ${k}`}>
          {SHORT[k]} {counts[k]}
        </span>
      ))}
    </span>
  );
}

const EXPO = {
  public: ['network', 'Published on your network: other machines can reach it'],
  host: ['host network', 'Uses the host network: any port it opens is reachable'],
  local: ['this host only', 'Published only on 127.0.0.1: reachable from the Docker host, not the network'],
};

/** How reachable an image's containers are, as a small chip. Internal-only shows nothing. */
export function Exposure({ e }) {
  if (!e || e.level === 'internal') return null;
  const [label, title] = EXPO[e.level];
  return (
    <span className={`expo ${e.level}`} title={`${title}${e.ports.length ? ` (ports ${e.ports.join(', ')})` : ''}`}>
      {label}{e.level === 'public' && e.ports.length > 0 && ` :${e.ports.slice(0, 2).join(', :')}${e.ports.length > 2 ? '…' : ''}`}
    </span>
  );
}

export const imageName = (i) => i.tags[0] || `${i.imageId.slice(7, 19)} (untagged)`;
