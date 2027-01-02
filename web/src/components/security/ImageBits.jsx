const SHORT = { critical: 'C', high: 'H', medium: 'M', low: 'L' };

/** How serious a finding is, as a pill. */
export function SevDot({ severity }) {
  const s = severity.toLowerCase();
  return <span className={`sev ${s}`}>{s}</span>;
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

// ":80-81, :443", or the first and how many more when two would be long.
function portsOf(ports) {
  const two = ports.slice(0, 2).map((p) => `:${p}`).join(', ');
  const shown = two.length > 14 ? 1 : 2;
  return `${shown === 1 ? `:${ports[0]}` : two}${ports.length > shown ? ` +${ports.length - shown}` : ''}`;
}

/** How reachable an image's containers are. Internal-only shows nothing. */
export function Exposure({ e }) {
  if (!e || e.level === 'internal') return null;
  const [label, title] = EXPO[e.level];
  return (
    <span className={`expo ${e.level}`} title={`${title}${e.ports.length ? ` (ports ${e.ports.join(', ')})` : ''}`}>
      {label}{e.level === 'public' && e.ports.length > 0 && ` ${portsOf(e.ports)}`}
    </span>
  );
}

/**
 * An image in a list: its name has the first line to itself; under it the containers that use it
 * (what gets cut off when there is no room) and who can reach it.
 */
export function ImageName({ image: i, onOpen, size }) {
  return (
    <div className="cell img-name">
      <div className="title">
        <button className="link img-link name-btn" title={i.tags.length ? `${imageName(i)}\n${i.imageId}` : i.imageId} onClick={() => onOpen(i)}>{imageName(i)}</button>
        {i.tags.length > 1 && <span className="tag" title={i.tags.slice(1).join(', ')}>+{i.tags.length - 1}</span>}
      </div>
      <div className="sub">
        <span className="used" title={i.containers.join(', ')}>
          {i.containers.slice(0, 3).join(', ')}{i.containers.length > 3 && ` +${i.containers.length - 3}`}
        </span>
        {size && <span>{size}</span>}
        <Exposure e={i.exposure} />
      </div>
    </div>
  );
}

export const imageName = (i) => i.tags[0] || `${i.imageId.slice(7, 19)} (untagged)`;
